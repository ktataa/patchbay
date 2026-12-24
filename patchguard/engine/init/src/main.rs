// The first program inside the VM (PID 1). It reads the run settings the engine shares (pgconf/run.json), builds the
// agent's world, runs the command in it as the user (never root), and powers the VM off with the command's exit code.
//
// The world: the base image (read only, the VM's disk) under a layer in memory; the folders the engine shares, at their
// path on the Mac; empty mounts over what the profile hides, read-only mounts over what it locks, empty files over the
// programs it masks; a /dev with only the ordinary devices. The network: no device but loopback, and ports on localhost
// that lead to the engine (its proxy, the forwarded ports). The agent can't undo any of it: it isn't root, can't gain
// any privilege, and every mount belongs to root.

use pg_common::{RunConf, CONTROL_VSOCK, FORWARD_VSOCK, PROXY_PORT, PROXY_VSOCK};
use std::ffi::CString;
use std::fs;
use std::io::{BufRead, Write};
use std::net::TcpListener;
use std::os::fd::{AsRawFd, FromRawFd, RawFd};
use std::os::unix::fs::{chown, symlink, PermissionsExt};
use std::os::unix::process::CommandExt;
use std::path::{Path, PathBuf};

const ROOT: &str = "/newroot";
// Linux's kernel interface (stable values), for the agent's capabilities.
const PR_SET_KEEPCAPS: libc::c_int = 8;
const PR_CAPBSET_DROP: libc::c_int = 24;
const PR_SET_NO_NEW_PRIVS: libc::c_int = 38;
const PR_CAP_AMBIENT: libc::c_int = 47;
const PR_CAP_AMBIENT_RAISE: libc::c_ulong = 2;
const CAP_DAC_OVERRIDE: u32 = 1;
const CAP_FOWNER: u32 = 3;
#[repr(C)]
struct CapHeader { version: u32, pid: i32 }
#[repr(C)]
struct CapData { effective: u32, permitted: u32, inheritable: u32 }

fn c(s: &str) -> CString { CString::new(s).unwrap() }
fn mount(src: &str, dst: &str, fstype: &str, flags: libc::c_ulong, data: &str) -> Result<(), String> {
    // Every string lives until the call returns (a temporary inside an `if` would be freed before it).
    let (s, d, f, o) = (c(src), c(dst), c(fstype), c(data));
    let opts = if data.is_empty() { std::ptr::null() } else { o.as_ptr() as *const libc::c_void };
    if unsafe { libc::mount(s.as_ptr(), d.as_ptr(), f.as_ptr(), flags, opts) } == 0 { Ok(()) } else { Err(format!("mount {src} on {dst}: {}", std::io::Error::last_os_error())) }
}
/// `src` mounted at `dst` (itself: a mount of its own, which can't be renamed), never with set-user-id programs or
/// devices. A remount replaces the flags: nosuid and nodev are given again each time. `flags`: MS_RDONLY, read only.
fn rebind(src: &str, dst: &str, flags: libc::c_ulong) -> Result<(), String> {
    mount(src, dst, "", libc::MS_BIND | libc::MS_REC, "")?;
    mount("", dst, "", libc::MS_REMOUNT | libc::MS_BIND | libc::MS_NOSUID | libc::MS_NODEV | flags, "")
}
/// Bound over a path, then made read only: nothing in the VM can write through it, chmod it or unmount it.
fn bind_ro(src: &str, dst: &str) -> Result<(), String> { rebind(src, dst, libc::MS_RDONLY) }
fn inside(p: &str) -> String { format!("{ROOT}{p}") }
/// A fatal error: said on the console, then the VM goes off with code 125, like a command that couldn't start.
fn die(msg: &str) -> ! {
    eprintln!("patchguard (in the VM): {msg}");
    let _ = fs::write("/pgconf/exit", "125");
    unsafe { libc::sync(); libc::reboot(libc::RB_POWER_OFF); }
    loop { std::thread::park(); }
}
fn must(r: Result<(), String>) { if let Err(e) = r { die(&e) } }

/// Folders created in the layer in memory belong to the user, so the agent can write in its home.
fn mkdirs_for(path: &str, uid: u32, gid: u32) {
    let mut cur = PathBuf::from(ROOT);
    for part in Path::new(path).components().skip(1) {
        cur.push(part);
        if fs::symlink_metadata(&cur).is_err() && fs::create_dir(&cur).is_ok() { let _ = chown(&cur, Some(uid), Some(gid)); }
    }
}

fn lo_up() {
    unsafe {
        let fd = libc::socket(libc::AF_INET, libc::SOCK_DGRAM, 0);
        let mut req: libc::ifreq = std::mem::zeroed();
        for (i, b) in b"lo\0".iter().enumerate() { req.ifr_name[i] = *b as libc::c_char; }
        if libc::ioctl(fd, libc::SIOCGIFFLAGS as _, &mut req) == 0 {
            req.ifr_ifru.ifru_flags |= libc::IFF_UP as libc::c_short;
            libc::ioctl(fd, libc::SIOCSIFFLAGS as _, &req);
        }
        libc::close(fd);
    }
}

fn vsock_connect(port: u32) -> Option<fs::File> {
    let fd = unsafe { libc::socket(libc::AF_VSOCK, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0) };
    if fd < 0 { return None; }
    let mut addr: libc::sockaddr_vm = unsafe { std::mem::zeroed() };
    addr.svm_family = libc::AF_VSOCK as libc::sa_family_t;
    addr.svm_cid = libc::VMADDR_CID_HOST;
    addr.svm_port = port;
    if unsafe { libc::connect(fd, &addr as *const _ as *const libc::sockaddr, std::mem::size_of::<libc::sockaddr_vm>() as u32) } != 0 {
        eprintln!("patchguard (in the VM): can't reach the engine: {}", std::io::Error::last_os_error());
        unsafe { libc::close(fd) };
        return None;
    }
    Some(unsafe { fs::File::from_raw_fd(fd) })
}

/// localhost:port in the VM, each connection carried to the engine over vsock; `header`: what the engine reads first.
fn listen(port: u16, vsock_port: u32, header: Option<[u8; 2]>) {
    let Ok(listener) = TcpListener::bind(("127.0.0.1", port)) else { eprintln!("patchguard (in the VM): port {port} is taken"); return };
    std::thread::spawn(move || {
        for tcp in listener.incoming().flatten() {
            std::thread::spawn(move || {
                let Some(mut vs) = vsock_connect(vsock_port) else { return };
                if let Some(h) = header { if vs.write_all(&h).is_err() { return; } }
                pg_common::pipe(vs, tcp);
            });
        }
    });
}

/// The engine's messages to the VM: the terminal's new size, "cols rows" per line, applied to the console.
fn control(console: RawFd) {
    std::thread::spawn(move || unsafe {
        let fd = libc::socket(libc::AF_VSOCK, libc::SOCK_STREAM | libc::SOCK_CLOEXEC, 0);
        let mut addr: libc::sockaddr_vm = std::mem::zeroed();
        addr.svm_family = libc::AF_VSOCK as libc::sa_family_t;
        addr.svm_cid = libc::VMADDR_CID_ANY;
        addr.svm_port = CONTROL_VSOCK;
        if libc::bind(fd, &addr as *const _ as *const libc::sockaddr, std::mem::size_of::<libc::sockaddr_vm>() as u32) != 0 || libc::listen(fd, 1) != 0 { return; }
        loop {
            let c = libc::accept(fd, std::ptr::null_mut(), std::ptr::null_mut());
            if c < 0 { continue; }
            for line in std::io::BufReader::new(fs::File::from_raw_fd(c)).lines().map_while(Result::ok) {
                let n: Vec<u16> = line.split(' ').filter_map(|x| x.parse().ok()).collect();
                if let [cols, rows] = n[..] {
                    let ws = libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 };
                    libc::ioctl(console, libc::TIOCSWINSZ as _, &ws);
                }
            }
        }
    });
}

/// The file guard (kernel/guard.bpf.c), keyed by each file's and folder's device and inode: a hidden one can't be opened,
/// a read-only one can't be written, and neither can be renamed, deleted, linked or changed, whatever name reaches it
/// (the Mac's disk ignores letter case: .ENV is .env there); nothing changes in a locked folder; the secret files the
/// profile keeps out by name are refused anywhere on the shares. The mounts over each path are a first wall; this one
/// holds whatever way reaches the file.
#[repr(C)]
#[derive(Clone, Copy)]
struct GuardKey { dev: u64, ino: u64 }
unsafe impl aya::Pod for GuardKey {}
/// A secret file's name: `pre`, anything, then `suf`; or, `exact`, `pre` alone (guard.bpf.c's struct pattern).
#[repr(C)]
#[derive(Clone, Copy)]
struct Pattern { used: u8, exact: u8, plen: u8, slen: u8, pre: [u8; 16], suf: [u8; 16] }
unsafe impl aya::Pod for Pattern {}
fn pattern(p: &str) -> Option<Pattern> {
    let (pre, suf, exact) = match p.split_once('*') { Some((a, b)) => (a, b, 0), None => (p, "", 1) };
    if pre.len() > 16 || suf.len() > 16 || !p.is_ascii() { return None; }
    let mut x = Pattern { used: 1, exact, plen: pre.len() as u8, slen: suf.len() as u8, pre: [0; 16], suf: [0; 16] };
    x.pre[..pre.len()].copy_from_slice(&pre.to_ascii_lowercase().into_bytes());
    x.suf[..suf.len()].copy_from_slice(&suf.to_ascii_lowercase().into_bytes());
    Some(x)
}
const HIDDEN: u8 = 1;
const READ_ONLY: u8 = 2;
const LOCKED: u8 = 1;

/// What the file guard is told before it starts (see guard.bpf.c), by identity as the kernel sees it.
struct Guard {
    /// Files and folders hidden or read only (hidden wins).
    rules: std::collections::BTreeMap<(u64, u64), u8>,
    /// Folders whose content can't change (LOCKED).
    dirs: std::collections::BTreeMap<(u64, u64), u8>,
    /// Secret files kept out by name on the shares, and the shares' device (the guard looks only there).
    patterns: Vec<Pattern>,
    shares_dev: u64,
    /// Other shares' folders, never walked into: Claude Code's private folder is shared on its own, inside Patchguard's
    /// hidden one.
    skip: Vec<(u64, u64)>,
    /// Entries still to look at in the folders walked: a big folder is guarded by its mount beyond that.
    budget: usize,
}
fn kernel_id(m: &fs::Metadata) -> (u64, u64) {
    use std::os::unix::fs::MetadataExt;
    let d = m.dev();
    (((libc::major(d) as u64) << 20) | libc::minor(d) as u64, m.ino())
}
impl Guard {
    fn rule(&mut self, id: (u64, u64), rule: u8) { let v = self.rules.entry(id).or_insert(rule); *v = (*v).min(rule); }
    /// A hidden or read-only path; a folder with what it holds when `walk` (a read-only one's folders: LOCKED).
    fn add(&mut self, path: Option<String>, rule: u8, walk: bool) {
        let Some(path) = path else { return };
        let Ok(m) = fs::symlink_metadata(&path) else { return };
        if m.file_type().is_symlink() { return; }
        self.rule(kernel_id(&m), rule);
        if !m.is_dir() { return; }
        if rule == READ_ONLY { *self.dirs.entry(kernel_id(&m)).or_insert(0) |= LOCKED; }
        let mut stack = if walk { vec![PathBuf::from(path)] } else { vec![] };
        while let Some(d) = stack.pop() {
            for e in fs::read_dir(&d).into_iter().flatten().flatten() {
                if self.budget == 0 { return; }
                self.budget -= 1;
                let Ok(m) = e.path().symlink_metadata() else { continue };
                let id = kernel_id(&m);
                if m.file_type().is_symlink() || self.skip.contains(&id) { continue; }
                self.rule(id, rule);
                if m.is_dir() {
                    if rule == READ_ONLY { *self.dirs.entry(id).or_insert(0) |= LOCKED; }
                    stack.push(e.path());
                }
            }
        }
    }
    fn is_empty(&self) -> bool { self.rules.is_empty() && self.dirs.is_empty() && self.patterns.is_empty() }
}

/// The share a path of the VM is in (the deepest one holding it).
fn mount_of<'a>(rc: &'a RunConf, p: &str) -> Option<&'a pg_common::Mount> {
    rc.mounts.iter().filter(|m| Path::new(p).starts_with(&m.guest)).max_by_key(|m| m.guest.len())
}
/// Where a path of the VM is on the shares (/shares/<name>/…). There, its identity is the Mac file's, whatever covers
/// its name in the VM: a mask, a file the engine copied in, the home folder's layer.
fn on_share(rc: &RunConf, p: &str) -> Option<String> {
    let m = mount_of(rc, p)?;
    let rel = Path::new(p).strip_prefix(&m.guest).ok()?;
    Some(Path::new("/shares").join(&m.name).join(rel).to_string_lossy().into_owned())
}

fn start_guard(g: &Guard) -> Result<aya::Ebpf, String> {
    let bytes = fs::read("/guard.bpf.o").map_err(|e| format!("no guard program: {e}"))?;
    let mut bpf = aya::Ebpf::load(&bytes).map_err(|e| format!("can't load it: {e}"))?;
    let btf = aya::Btf::from_sys_fs().map_err(|e| format!("no kernel type information: {e}"))?;
    // Each program is named after the hook it guards (guard.bpf.c).
    for (hook, p) in bpf.programs_mut() {
        let p: &mut aya::programs::Lsm = p.try_into().map_err(|e| format!("{hook}: {e}"))?;
        p.load(hook, &btf).map_err(|e| format!("{hook}: {e}"))?;
        p.attach().map_err(|e| format!("{hook}: {e}"))?;
    }
    fill(&mut bpf, "guarded", g.rules.iter().map(|(&(dev, ino), &v)| (GuardKey { dev, ino }, v)))?;
    fill(&mut bpf, "dirs", g.dirs.iter().map(|(&(dev, ino), &v)| (GuardKey { dev, ino }, v)))?;
    if g.patterns.len() > 16 { return Err("more than 16 secret patterns".into()); }
    let mut pats: aya::maps::Array<_, Pattern> = aya::maps::Array::try_from(bpf.map_mut("patterns").ok_or("its table patterns is missing")?).map_err(|e| e.to_string())?;
    for (i, p) in g.patterns.iter().enumerate() { pats.set(i as u32, p, 0).map_err(|e| e.to_string())?; }
    let mut dev: aya::maps::Array<_, u64> = aya::maps::Array::try_from(bpf.map_mut("shares_dev").ok_or("its table shares_dev is missing")?).map_err(|e| e.to_string())?;
    dev.set(0, g.shares_dev, 0).map_err(|e| e.to_string())?;
    Ok(bpf)
}
fn fill<K: aya::Pod>(bpf: &mut aya::Ebpf, table: &str, items: impl Iterator<Item = (K, u8)>) -> Result<(), String> {
    let mut map: aya::maps::HashMap<_, K, u8> = aya::maps::HashMap::try_from(bpf.map_mut(table).ok_or(format!("its table {table} is missing"))?).map_err(|e| e.to_string())?;
    for (k, v) in items { map.insert(k, v, 0).map_err(|e| e.to_string())?; }
    Ok(())
}

/// Programs masked by name, any version suffix (python3, python3.11…).
fn masked_name(file: &str, name: &str) -> bool {
    file == name || file.strip_prefix(name).map(|r| { let r = r.trim_start_matches(['.', '-']); !r.is_empty() && r.chars().all(|c| c.is_ascii_digit() || c == '.') }).unwrap_or(false)
}

/// A /dev with only the ordinary devices: no disk, no memory, nothing to read the base image or the kernel through.
fn make_dev(uid: u32) {
    let dev = inside("/dev");
    let _ = fs::create_dir_all(&dev);
    must(mount("tmpfs", &dev, "tmpfs", libc::MS_NOSUID | libc::MS_NOEXEC, "mode=0755,size=64k"));
    for (name, major, minor, mode) in [("null", 1, 3, 0o666), ("zero", 1, 5, 0o666), ("full", 1, 7, 0o666), ("random", 1, 8, 0o666), ("urandom", 1, 9, 0o666), ("tty", 5, 0, 0o666)] {
        let p = c(&format!("{dev}/{name}"));
        unsafe { libc::mknod(p.as_ptr(), libc::S_IFCHR | mode, libc::makedev(major, minor)); libc::chmod(p.as_ptr(), mode); }
    }
    // The console itself, bound rather than made anew: the terminal a program holds is then the one /dev names (tty,
    // ssh and gpg look it up by name).
    let console = format!("{dev}/hvc0");
    let _ = fs::write(&console, "");
    let _ = chown("/dev/hvc0", Some(uid), None);
    must(mount("/dev/hvc0", &console, "", libc::MS_BIND, ""));
    for d in ["pts", "shm"] { let _ = fs::create_dir(format!("{dev}/{d}")); }
    must(mount("devpts", &format!("{dev}/pts"), "devpts", libc::MS_NOSUID | libc::MS_NOEXEC, "newinstance,ptmxmode=0666,mode=0620"));
    must(mount("tmpfs", &format!("{dev}/shm"), "tmpfs", libc::MS_NOSUID | libc::MS_NODEV, "mode=1777"));
    for (link, to) in [("ptmx", "pts/ptmx"), ("fd", "/proc/self/fd"), ("stdin", "/proc/self/fd/0"), ("stdout", "/proc/self/fd/1"), ("stderr", "/proc/self/fd/2")] { let _ = symlink(to, format!("{dev}/{link}")); }
}

/// In the child, as root still: the agent's privileges, then the user. `caps`: what it keeps (nothing, or the right to
/// bypass file permissions when the home folder's layer needs it); every other capability leaves its bounding set.
unsafe fn become_user(uid: u32, gid: u32, caps: u32) -> std::io::Result<()> {
    for cap in 0..64u32 { if cap >= 32 || caps & (1 << cap) == 0 { libc::prctl(PR_CAPBSET_DROP, cap as libc::c_ulong, 0, 0, 0); } }
    libc::prctl(PR_SET_KEEPCAPS, 1, 0, 0, 0);
    let groups = [gid];
    if libc::setgroups(1, groups.as_ptr()) != 0 || libc::setgid(gid) != 0 || libc::setuid(uid) != 0 { return Err(std::io::Error::last_os_error()); }
    let hdr = CapHeader { version: 0x2008_0522, pid: 0 };
    let data = [CapData { effective: caps, permitted: caps, inheritable: caps }, CapData { effective: 0, permitted: 0, inheritable: 0 }];
    if libc::syscall(libc::SYS_capset, &hdr, data.as_ptr()) != 0 { return Err(std::io::Error::last_os_error()); }
    for cap in [CAP_DAC_OVERRIDE, CAP_FOWNER] { if caps & (1 << cap) != 0 { libc::prctl(PR_CAP_AMBIENT, PR_CAP_AMBIENT_RAISE, cap as libc::c_ulong, 0, 0); } }
    if libc::prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0 { return Err(std::io::Error::last_os_error()); }
    Ok(())
}

/// System calls the agent has no use for and Linux exploits often go through, refused (EPERM, as when a feature is
/// missing, so programs fall back): io_uring, perf events, BPF, userfaultfd, the kernel's keyrings and log, NUMA memory
/// placement, handles to files by number, mounts and namespaces, modules, kexec, swap, reboot. Close to what Docker's
/// default filter refuses.
const REFUSED: [libc::c_long; 41] = [
    libc::SYS_io_uring_setup, libc::SYS_io_uring_enter, libc::SYS_io_uring_register, libc::SYS_perf_event_open, libc::SYS_bpf,
    libc::SYS_userfaultfd, libc::SYS_add_key, libc::SYS_request_key, libc::SYS_keyctl, libc::SYS_syslog, libc::SYS_kcmp,
    libc::SYS_lookup_dcookie, libc::SYS_name_to_handle_at, libc::SYS_open_by_handle_at, libc::SYS_mbind, libc::SYS_set_mempolicy,
    libc::SYS_get_mempolicy, libc::SYS_migrate_pages, libc::SYS_move_pages, libc::SYS_unshare, libc::SYS_setns, libc::SYS_mount,
    libc::SYS_umount2, libc::SYS_pivot_root, libc::SYS_fsopen, libc::SYS_fsconfig, libc::SYS_fsmount, libc::SYS_fspick,
    libc::SYS_open_tree, libc::SYS_move_mount, libc::SYS_mount_setattr, libc::SYS_init_module, libc::SYS_finit_module,
    libc::SYS_delete_module, libc::SYS_kexec_load, 294 /* kexec_file_load: not in the libc crate for this target */, libc::SYS_swapon, libc::SYS_swapoff, libc::SYS_reboot,
    libc::SYS_acct, libc::SYS_quotactl,
];
#[repr(C)]
struct SockFilter { code: u16, jt: u8, jf: u8, k: u32 }
#[repr(C)]
struct SockFprog { len: u16, filter: *const SockFilter }
/// The seccomp program (classic BPF): another architecture's calls kill the process; a refused call returns EPERM;
/// anything else runs.
fn syscall_filter() -> Vec<SockFilter> {
    const LOAD: u16 = 0x20; // BPF_LD | BPF_W | BPF_ABS, from struct seccomp_data: nr at 0, arch at 4
    const JEQ: u16 = 0x15; // BPF_JMP | BPF_JEQ | BPF_K
    const RET: u16 = 0x06; // BPF_RET | BPF_K
    const AUDIT_ARCH_AARCH64: u32 = 0xc000_00b7;
    const ALLOW: u32 = 0x7fff_0000;
    const ERRNO: u32 = 0x0005_0000;
    const KILL: u32 = 0x8000_0000;
    let op = |code, k| SockFilter { code, jt: 0, jf: 0, k };
    let mut f = vec![op(LOAD, 4), SockFilter { code: JEQ, jt: 1, jf: 0, k: AUDIT_ARCH_AARCH64 }, op(RET, KILL), op(LOAD, 0)];
    for nr in REFUSED { f.push(SockFilter { code: JEQ, jt: 0, jf: 1, k: nr as u32 }); f.push(op(RET, ERRNO | libc::EPERM as u32)); }
    f.push(op(RET, ALLOW));
    f
}

fn main() {
    for (s, t, f) in [("proc", "/proc", "proc"), ("sysfs", "/sys", "sysfs"), ("devtmpfs", "/dev", "devtmpfs")] {
        let _ = fs::create_dir_all(t);
        if let Err(e) = mount(s, t, f, 0, "") { eprintln!("patchguard (in the VM): {e}"); }
    }
    let _ = fs::create_dir_all("/pgconf");
    must(mount("pgconf", "/pgconf", "virtiofs", 0, ""));
    let rc: RunConf = serde_json::from_str(&fs::read_to_string("/pgconf/run.json").unwrap_or_else(|e| die(&format!("no run settings: {e}")))).unwrap_or_else(|e| die(&format!("bad run settings: {e}")));
    if rc.uid == 0 { die("the agent never runs as root"); }

    // The Mac's time: certificates are checked against it.
    let ts = libc::timespec { tv_sec: (rc.time_ms / 1000) as _, tv_nsec: ((rc.time_ms % 1000) * 1_000_000) as _ };
    unsafe { libc::clock_settime(libc::CLOCK_REALTIME, &ts); }

    // The base image, read only, under a layer in memory.
    for _ in 0..200 { if Path::new("/dev/vda").exists() { break; } std::thread::sleep(std::time::Duration::from_millis(10)); }
    for d in ["/lower", "/upper", ROOT, "/shares"] { let _ = fs::create_dir_all(d); }
    must(mount("/dev/vda", "/lower", "squashfs", libc::MS_RDONLY, ""));
    must(mount("tmpfs", "/upper", "tmpfs", 0, "mode=0755"));
    for d in ["/upper/root", "/upper/rootw", "/upper/home", "/upper/homew"] { let _ = fs::create_dir_all(d); }
    // nosuid, nodev on every mount of the agent's world: no setuid bit counts, no device file opens.
    must(mount("overlay", ROOT, "overlay", libc::MS_NOSUID | libc::MS_NODEV, "lowerdir=/lower,upperdir=/upper/root,workdir=/upper/rootw"));
    must(mount("pgshares", "/shares", "virtiofs", 0, ""));

    // The user: same name, ids and home as on the Mac.
    if let Ok(mut f) = fs::OpenOptions::new().append(true).open(inside("/etc/passwd")) { let _ = writeln!(f, "{}:x:{}:{}::{}:/bin/bash", rc.user, rc.uid, rc.gid, rc.home); }
    mkdirs_for(&rc.home, rc.uid, rc.gid);
    // Shared files show up as root's in the VM (Apple's file sharing): git would refuse every project as someone else's.
    // What that check guards against (a repository's settings running commands) only reaches the VM here, and those
    // settings are locked anyway.
    if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(inside("/etc/gitconfig")) { let _ = write!(f, "[safe]\n\tdirectory = *\n"); }

    // The shared folders, parents first, at their path on the Mac. "All folders": the home folder, read only, gets a
    // layer in memory, so what the agent writes outside the project stays in the VM.
    let mut mounts: Vec<&pg_common::Mount> = rc.mounts.iter().collect();
    mounts.sort_by_key(|m| Path::new(&m.guest).components().count());
    for m in mounts {
        let (src, dst) = (format!("/shares/{}", m.name), inside(&m.guest));
        if fs::symlink_metadata(&dst).is_err() { mkdirs_for(&m.guest, rc.uid, rc.gid); }
        if rc.home_layer && m.guest == rc.home {
            // The layer belongs to the user before the mount: overlay takes the folder's owner from it then.
            let _ = chown("/upper/home", Some(rc.uid), Some(rc.gid));
            must(mount("overlay", &dst, "overlay", libc::MS_NOSUID | libc::MS_NODEV, &format!("lowerdir={src},upperdir=/upper/home,workdir=/upper/homew")));
            continue;
        }
        must(rebind(&src, &dst, if m.write { 0 } else { libc::MS_RDONLY }));
    }

    // Where a ticked tool writes: a folder in memory, the user's (parents first). The Mac's copy arrives with the files.
    let mut layers: Vec<&String> = rc.layers.iter().collect();
    layers.sort_by_key(|l| Path::new(l).components().count());
    for l in layers {
        let dst = inside(l);
        if fs::symlink_metadata(&dst).is_err() { mkdirs_for(l, rc.uid, rc.gid); }
        if fs::symlink_metadata(&dst).map(|m| m.is_dir()).unwrap_or(false) {
            must(mount("tmpfs", &dst, "tmpfs", libc::MS_NOSUID | libc::MS_NODEV, &format!("mode=0700,uid={},gid={}", rc.uid, rc.gid)));
        }
    }

    // Files the engine prepared (a filtered ~/.claude.json, a tool's settings file), owned by the user. Some land in a
    // folder an earlier run could write in: the path is replaced, created exclusively, never followed if it's a link.
    for f in &rc.files {
        let dst = inside(&f.guest);
        if let Some(parent) = Path::new(&f.guest).parent() { mkdirs_for(&parent.to_string_lossy(), rc.uid, rc.gid); }
        let Ok(bytes) = fs::read(format!("/pgconf/files/{}", f.from)) else { continue };
        let _ = fs::remove_file(&dst);
        use std::os::unix::fs::OpenOptionsExt;
        if let Ok(mut out) = fs::OpenOptions::new().write(true).create_new(true).mode(f.mode).open(&dst) {
            let _ = out.write_all(&bytes);
            unsafe { libc::fchown(out.as_raw_fd(), rc.uid, rc.gid); libc::fchmod(out.as_raw_fd(), f.mode); }
        }
    }

    // The real files' identities, before any mask covers their name: what the guard will refuse, under any name. Each
    // as the VM sees it and as it is on the share (under the home folder's layer, they differ). Hidden wins over read only.
    let skip = rc.mounts.iter().filter_map(|m| fs::symlink_metadata(format!("/shares/{}", m.name)).ok()).map(|m| kernel_id(&m)).collect();
    let patterns = rc.patterns.iter().map(|p| pattern(p).unwrap_or_else(|| die(&format!("the secret pattern \"{p}\" can't be guarded, so nothing runs")))).collect();
    let shares_dev = fs::symlink_metadata("/shares").map(|m| kernel_id(&m).0).unwrap_or_else(|e| die(&format!("no shares: {e}")));
    let mut guard = Guard { rules: Default::default(), dirs: Default::default(), patterns, shares_dev, skip, budget: 40_000 };
    // A folder's content is guarded where the VM could write it: elsewhere its mount is enough.
    let writable = |p: &str| mount_of(&rc, p).is_some_and(|m| m.write);
    for h in &rc.hidden { guard.add(Some(inside(h)), HIDDEN, true); guard.add(on_share(&rc, h), HIDDEN, true); }
    for l in &rc.locked { guard.add(Some(inside(l)), READ_ONLY, writable(l)); guard.add(on_share(&rc, l), READ_ONLY, writable(l)); }
    // The Mac's own file under one the engine copied in (the real ~/.claude.json, under its filtered copy): hidden.
    for f in &rc.files { guard.add(on_share(&rc, &f.guest), HIDDEN, false); }

    // Pinned first: each folder on the way to something locked becomes a mount of its own, which can't be renamed (a
    // renamed .git, replaced by an unlocked copy, would otherwise leave its locks behind). Still writable.
    let mut pins: Vec<&String> = rc.pinned.iter().collect();
    pins.sort_by_key(|p| Path::new(p).components().count());
    for p in pins {
        let dst = inside(p);
        if fs::symlink_metadata(&dst).map(|m| m.is_dir()).unwrap_or(false) {
            must(rebind(&dst, &dst, 0));
        }
    }
    // Hidden: an empty folder (or file) over each. Locked: read only. Masked programs: an empty, unrunnable file.
    let _ = fs::write("/empty", "");
    let _ = fs::set_permissions("/empty", fs::Permissions::from_mode(0o000));
    for h in &rc.hidden {
        let dst = inside(h);
        match fs::symlink_metadata(&dst) {
            Ok(m) if m.is_dir() => must(mount("tmpfs", &dst, "tmpfs", libc::MS_RDONLY | libc::MS_NOSUID | libc::MS_NODEV | libc::MS_NOEXEC, "size=4k,mode=0555")),
            Ok(m) if m.is_file() => must(bind_ro("/empty", &dst)),
            _ => {}
        }
    }
    for l in &rc.locked {
        let dst = inside(l);
        if fs::symlink_metadata(&dst).map(|m| !m.file_type().is_symlink()).unwrap_or(false) {
            must(bind_ro(&dst, &dst));
        }
    }
    if !rc.masked.is_empty() {
        for d in ["/usr/bin", "/usr/local/bin", "/bin", "/usr/sbin", "/sbin", "/usr/lib/git-core"] {
            let Ok(entries) = fs::read_dir(inside(d)) else { continue };
            for e in entries.flatten() {
                let n = e.file_name().to_string_lossy().into_owned();
                if !rc.masked.iter().any(|m| masked_name(&n, m)) { continue; }
                // The file a link points to, and the link's own path: neither runs.
                if let Ok(target) = fs::canonicalize(e.path()) { if target.starts_with(ROOT) { let _ = bind_ro("/empty", &target.to_string_lossy()); } }
                let _ = bind_ro("/empty", &e.path().to_string_lossy());
            }
        }
    }

    // The usual system folders, and a /dev of ordinary devices only. The kernel's controls stay out of reach, as Docker
    // does it: /sys read only; in /proc, the settings and triggers read only, what shows the kernel's memory hidden.
    for (s, t, f, flags, d) in [("proc", "/proc", "proc", 0, "hidepid=2"), ("sysfs", "/sys", "sysfs", libc::MS_RDONLY | libc::MS_NOEXEC, ""),
                                ("tmpfs", "/tmp", "tmpfs", 0, "mode=1777"), ("tmpfs", "/run", "tmpfs", 0, "mode=0755")] {
        let _ = fs::create_dir_all(inside(t));
        must(mount(s, &inside(t), f, flags | libc::MS_NOSUID | libc::MS_NODEV, d));
    }
    for p in ["/proc/sys", "/proc/sysrq-trigger", "/proc/irq", "/proc/bus", "/proc/fs"] {
        let dst = inside(p);
        if fs::symlink_metadata(&dst).is_ok() { must(bind_ro(&dst, &dst)); }
    }
    for p in ["/proc/kcore", "/proc/kallsyms", "/proc/keys", "/proc/timer_list", "/proc/sched_debug", "/proc/kmsg", "/proc/config.gz"] {
        let dst = inside(p);
        if fs::symlink_metadata(&dst).map(|m| m.is_file()).unwrap_or(false) { must(bind_ro("/empty", &dst)); }
    }
    make_dev(rc.uid);
    let _ = fs::write(inside("/etc/hostname"), "patchguard\n");
    unsafe { libc::sethostname(c("patchguard").as_ptr(), 10); }

    // The network: loopback, the proxy's door, and the forwarded ports of this computer.
    lo_up();
    listen(PROXY_PORT, PROXY_VSOCK, None);
    for p in &rc.forwards { listen(*p, FORWARD_VSOCK, Some(p.to_be_bytes())); }

    // The file guard, before anything of the agent's runs; without it, files to guard would be guarded by name only: so
    // nothing runs.
    let _guard = if guard.is_empty() { None } else { Some(start_guard(&guard).unwrap_or_else(|e| die(&format!("the file guard couldn't start ({e}), so nothing runs")))) };

    // The command, on the console, as the user, in the agent's world.
    let console = fs::OpenOptions::new().read(true).write(true).open("/dev/hvc0").unwrap_or_else(|e| die(&format!("no console: {e}")));
    control(console.as_raw_fd());
    let caps = if rc.home_layer { (1 << CAP_DAC_OVERRIDE) | (1 << CAP_FOWNER) } else { 0 };
    let (uid, gid, cols, rows) = (rc.uid, rc.gid, rc.cols, rc.rows);
    let (root, cwd) = (c(ROOT), c(&rc.cwd));
    // Made before the fork (nothing is allocated after it), installed once the agent is the user: it and everything it
    // starts keep it. Not installed: the agent doesn't start.
    let filter = syscall_filter();
    let mut cmd = std::process::Command::new(&rc.argv[0]);
    cmd.args(&rc.argv[1..]).env_clear().envs(rc.env.iter().map(|(k, v)| (k, v)))
        .stdin(console.try_clone().unwrap()).stdout(console.try_clone().unwrap()).stderr(console.try_clone().unwrap());
    unsafe {
        cmd.pre_exec(move || {
            if libc::chroot(root.as_ptr()) != 0 || libc::chdir(cwd.as_ptr()) != 0 { return Err(std::io::Error::last_os_error()); }
            libc::setsid();
            libc::ioctl(0, libc::TIOCSCTTY as _, 0);
            let ws = libc::winsize { ws_row: rows, ws_col: cols, ws_xpixel: 0, ws_ypixel: 0 };
            libc::ioctl(0, libc::TIOCSWINSZ as _, &ws);
            libc::umask(0o022);
            become_user(uid, gid, caps)?;
            let prog = SockFprog { len: filter.len() as u16, filter: filter.as_ptr() };
            if libc::prctl(libc::PR_SET_SECCOMP, 2 /* SECCOMP_MODE_FILTER */, &prog as *const SockFprog as libc::c_ulong, 0, 0) != 0 { return Err(std::io::Error::last_os_error()); }
            Ok(())
        });
    }
    let code = match cmd.spawn() {
        Err(e) => { eprintln!("patchguard (in the VM): can't run {}: {e}", rc.argv[0]); 127 }
        Ok(child) => {
            // As PID 1, every orphan is ours to reap; the command's own exit decides the code.
            let pid = child.id() as libc::pid_t;
            let mut code = 1;
            loop {
                let mut status = 0;
                let w = unsafe { libc::waitpid(-1, &mut status, 0) };
                if w == pid { code = if libc::WIFEXITED(status) { libc::WEXITSTATUS(status) } else { 128 + libc::WTERMSIG(status) }; break; }
                if w < 0 { break; }
            }
            code
        }
    };
    unsafe { libc::kill(-1, libc::SIGKILL); }
    let _ = fs::write("/pgconf/exit", code.to_string());
    unsafe { libc::sync(); libc::reboot(libc::RB_POWER_OFF); }
}

#[cfg(test)]
mod tests {
    #[test]
    fn masks_by_name() {
        for (f, n, m) in [("python3", "python3", true), ("python3.11", "python3", true), ("node", "node", true), ("nodejs", "node", false), ("git", "git", true), ("git-upload-pack", "git", false), ("gh", "git", false)] {
            assert_eq!(super::masked_name(f, n), m, "{f} {n}");
        }
    }
}

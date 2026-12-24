// Patchguard's engine (macOS, Apple silicon): runs a command (Claude Code by default) in its own small Linux VM, shaped by
// a Patchguard profile. The VM gets a kernel, the base image (read only), the folders the profile shares, and one way
// out: the engine's proxy. Nothing else of the Mac exists inside it.
//
//   pg-vm run --profile <name> [command [args...]]

mod claude;
#[cfg(target_os = "macos")]
mod machine;
mod plan;
mod proxy;

use pg_common::{CopyIn, Mount, RunConf, PROXY_PORT};
use std::fs;
use std::io::Read;
use std::os::fd::AsRawFd;
use std::path::{Path, PathBuf};
use std::sync::Arc;

fn main() {
    match run() {
        Ok(code) => std::process::exit(code),
        Err(e) => {
            // Built with cargo alone, the engine lacks its signature: Apple's framework then refuses to start any VM.
            let hint = if e.contains("com.apple.security.virtualization") { " The engine isn't signed: build it with patchguard/engine/build.sh." } else { "" };
            eprintln!("patchguard: {e}{hint}");
            std::process::exit(1)
        }
    }
}

fn s(p: &Path) -> String { p.to_string_lossy().into_owned() }
fn now_ms() -> u128 { std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0) }

/// Patchbay's ports, which stay closed: its default, and the one it recorded when it started.
fn patchbay_ports(dir: &Path) -> Vec<u16> {
    let recorded = fs::read_to_string(dir.join("patchbay.json")).ok().and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok()).and_then(|v| v["port"].as_u64());
    let mut ports = vec![4317];
    if let Some(p) = recorded.filter(|p| *p > 0 && *p < 65536) { if p != 4317 { ports.push(p as u16); } }
    ports
}

fn uuid() -> Result<String, String> {
    let mut b = [0u8; 16];
    fs::File::open("/dev/urandom").and_then(|mut f| f.read_exact(&mut b)).map_err(|_| "no randomness")?;
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    Ok(format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..]))
}

/// The folders of this engine's other runs still alive (in ~/.patchguard/run); the dead ones' folders go.
fn other_runs(dir: &Path) -> Vec<PathBuf> {
    let me = std::process::id() as i32;
    let mut alive = vec![];
    for e in fs::read_dir(dir.join("run")).into_iter().flatten().flatten() {
        let pid = e.file_name().to_string_lossy().parse::<i32>().unwrap_or(0);
        if pid == me { continue; }
        if pid > 0 && unsafe { libc::kill(pid, 0) == 0 } { alive.push(e.path()); } else { let _ = fs::remove_dir_all(e.path()); }
    }
    alive
}
/// The profiles of this engine's other runs still alive.
fn live_runs(dir: &Path) -> Vec<String> { other_runs(dir).iter().map(|r| fs::read_to_string(r.join("profile")).unwrap_or_default()).collect() }

/// Where every run of this user writes its shares, whatever its PATCHGUARD_HOME: the user's own temporary folder, as the
/// system gives it (not $TMPDIR, which a shell can change).
fn runs_dir() -> PathBuf {
    #[cfg(target_os = "macos")]
    {
        let mut buf = vec![0u8; 1024];
        let n = unsafe { libc::confstr(libc::_CS_DARWIN_USER_TEMP_DIR, buf.as_mut_ptr() as *mut libc::c_char, buf.len()) };
        if n > 1 && n <= buf.len() { return PathBuf::from(String::from_utf8_lossy(&buf[..n - 1]).into_owned()).join("patchguard-runs"); }
    }
    std::env::temp_dir().join(format!("patchguard-runs-{}", unsafe { libc::getuid() }))
}

/// This run in that folder: its profile and its shares, locked as long as the run lives (a run that ended without
/// removing its entry leaves it unlocked). Written aside, locked, then put in place: an entry never shows unlocked.
/// This run's note in the folder of runs, removed when the run ends.
struct Registered(#[allow(dead_code)] fs::File, PathBuf);
impl Drop for Registered { fn drop(&mut self) { let _ = fs::remove_file(&self.1); } }

fn register(shares: &[(bool, PathBuf)], profile: &str) -> Result<Registered, String> {
    use std::io::Write;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
    let dir = runs_dir();
    let _ = fs::DirBuilder::new().recursive(true).mode(0o700).create(&dir);
    let me = std::process::id();
    let (aside, at) = (dir.join(format!(".{me}")), dir.join(me.to_string()));
    let fail = |e: std::io::Error| format!("can't note this run in {}: {e}", dir.display());
    let mut f = fs::OpenOptions::new().write(true).create(true).truncate(true).mode(0o600).custom_flags(libc::O_NOFOLLOW).open(&aside).map_err(fail)?;
    if unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_EX) } != 0 { return Err(fail(std::io::Error::last_os_error())); }
    let shares = shares.iter().map(|(w, p)| format!("{}\t{}\n", if *w { "w" } else { "r" }, s(p))).collect::<String>();
    f.write_all(format!("{profile}\n{shares}").as_bytes()).map_err(fail)?;
    fs::rename(&aside, &at).map_err(fail)?;
    Ok(Registered(f, at))
}

/// Another live run that could swap one of this run's shared folders for a link while it starts, or the other way round:
/// a folder holding a share, inside a folder the other run can write. Apple's file sharing opens a share by its path
/// when the VM starts; swapped just then, the share would be another folder (a locked .git/hooks, say). Each run
/// registers before looking at the others, so two runs starting together see each other.
fn crossing(mine: &[(bool, PathBuf)]) -> Option<String> {
    let me = std::process::id().to_string();
    let holds = |a: &[(bool, PathBuf)], b: &[(bool, PathBuf)]| a.iter().any(|(_, s)| s.parent().is_some_and(|up| b.iter().any(|(w, x)| *w && up.starts_with(x))));
    for e in fs::read_dir(runs_dir()).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().into_owned();
        if name == me { continue; }
        let Ok(f) = fs::File::open(e.path()) else { continue };
        // Unlocked: its run ended without removing it (or never finished writing it).
        if unsafe { libc::flock(f.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } == 0 { let _ = fs::remove_file(e.path()); continue; }
        if name.starts_with('.') { continue; }
        let text = fs::read_to_string(e.path()).unwrap_or_default();
        let mut lines = text.lines();
        let profile = lines.next().unwrap_or_default().to_string();
        let theirs: Vec<(bool, PathBuf)> = lines.filter_map(|l| l.split_once('\t').map(|(k, v)| (k == "w", PathBuf::from(v)))).collect();
        if holds(mine, &theirs) || holds(&theirs, mine) { return Some(profile); }
    }
    None
}

/// The environment inside the VM: built from scratch, never the Mac's (whose tokens and paths mean nothing in there),
/// but for Claude Code's own settings (an API key, a model).
fn guest_env(home: &Path, user: &str, profile: &str) -> Vec<(String, String)> {
    let proxy = format!("http://127.0.0.1:{PROXY_PORT}");
    let mut env: Vec<(String, String)> = [
        ("HOME", s(home)), ("USER", user.into()), ("LOGNAME", user.into()), ("SHELL", "/bin/bash".into()), ("LANG", "C.UTF-8".into()),
        ("PATH", format!("{}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin", claude::GUEST_DIR)),
        ("TERM", std::env::var("TERM").unwrap_or_else(|_| "xterm-256color".into())),
        ("HTTP_PROXY", proxy.clone()), ("HTTPS_PROXY", proxy.clone()), ("http_proxy", proxy.clone()), ("https_proxy", proxy),
        ("NO_PROXY", "localhost,127.0.0.1,::1".into()), ("no_proxy", "localhost,127.0.0.1,::1".into()), ("NODE_USE_ENV_PROXY", "1".into()),
        ("DISABLE_AUTOUPDATER", "1".into()), ("CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "1".into()), ("PATCHGUARD_PROFILE", profile.into()), ("PATCHGUARD_VM", "1".into()),
    ].into_iter().map(|(k, v)| (k.to_string(), v)).collect();
    if let Ok(c) = std::env::var("COLORTERM") { env.push(("COLORTERM".into(), c)); }
    for (k, v) in std::env::vars() {
        // Only how Claude Code reaches its API and which model it uses: never a variable a Claude Code session on the Mac
        // sets for its own children (its messaging token and socket, its session), which would pass with a prefix.
        let claude_own = k.starts_with("ANTHROPIC_") || matches!(k.as_str(), "CLAUDE_CODE_USE_BEDROCK" | "CLAUDE_CODE_USE_VERTEX"
            | "CLAUDE_CODE_SKIP_BEDROCK_AUTH" | "CLAUDE_CODE_SKIP_VERTEX_AUTH" | "CLAUDE_CODE_OAUTH_TOKEN" | "CLAUDE_CODE_MAX_OUTPUT_TOKENS"
            | "CLAUDE_CODE_SUBAGENT_MODEL" | "CLAUDE_CODE_API_KEY_HELPER_TTL_MS" | "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC");
        if claude_own && !env.iter().any(|(e, _)| e == &k) { env.push((k, v)); }
    }
    env
}

struct Paths { kernel: PathBuf, initrd: PathBuf, image: PathBuf }

/// After the run, on the Mac's side: what you keep read only, if it was replaced or changed anyway (the VM can't; this
/// checks it), and a share replaced while the run went on.
fn check_after(plan: &plan::Plan, log: &proxy::Log) {
    let warn = |p: &Path, what: &str| {
        eprintln!("patchguard: {} {what}. Check it before you use it.", p.display());
        log.write(format!("{{\"t\":{},\"type\":\"changed\",\"path\":{}}}\n", now_ms(), proxy::json_str(&s(p))));
    };
    for (p, dev, ino, sum) in &plan.locked_ids {
        if plan::identity(p) != Some((*dev, *ino)) { warn(p, "was replaced during the run, though the profile keeps it read only") } else if sum.is_some() && plan::fingerprint(p) != *sum { warn(p, "was changed during the run, though the profile keeps it read only") }
    }
    if let Some(p) = moved_share(&plan.share_ids) { warn(&p, "was replaced during the run, by something outside the VM: what the VM wrote there may be elsewhere") }
}

/// A file the plan chose, copied for the VM if it is still that file: opened without following a link, a regular file,
/// at the path the plan checked (a folder on the way swapped for a link since then would lead elsewhere).
fn copy_planned(from: &Path, to: &Path) -> bool {
    use std::os::unix::fs::OpenOptionsExt;
    let Ok(mut f) = fs::OpenOptions::new().read(true).custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(from) else { return false };
    if !f.metadata().is_ok_and(|m| m.is_file()) || plan::opened_path(&f).as_deref() != Some(from) { return false; }
    fs::File::create(to).and_then(|mut out| std::io::copy(&mut f, &mut out)).is_ok()
}

/// A share that isn't the folder the plan checked any more (replaced, or its path now leads elsewhere).
fn moved_share(ids: &[(PathBuf, u64, u64)]) -> Option<PathBuf> {
    ids.iter().find(|(p, dev, ino)| plan::identity(p) != Some((*dev, *ino)) || plan::real(p) != *p).map(|(p, _, _)| p.clone())
}

fn run() -> Result<i32, String> {
    let mut rest: Vec<String> = std::env::args().skip(1).collect();
    if rest.first().map(String::as_str) == Some("run") { rest.remove(0); }
    let i = rest.iter().position(|a| a == "--profile").ok_or("usage: pg-vm run --profile <name> [command [args...]]")?;
    let name = rest.get(i + 1).cloned().unwrap_or_default();
    rest.drain(i..(i + 2).min(rest.len()));
    if rest.first().map(String::as_str) == Some("--") { rest.remove(0); }
    if name.is_empty() || name.len() > 40 || !name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-') { return Err("a profile name is lowercase letters, digits and dashes".into()); }
    let command = if rest.is_empty() { vec!["claude".to_string()] } else { rest };

    let home = plan::real(Path::new(&std::env::var("HOME").map_err(|_| "HOME isn't set")?));
    let dir = plan::real(&std::env::var("PATCHGUARD_HOME").map(PathBuf::from).unwrap_or_else(|_| home.join(".patchguard")));
    let text = fs::read_to_string(dir.join("profiles").join(format!("{name}.json"))).map_err(|_| format!("no profile named \"{name}\" in {}", dir.join("profiles").display()))?;
    let mut profile: plan::Profile = serde_json::from_str(&text).map_err(|e| format!("the profile \"{name}\" can't be read: {e}"))?;
    // The checked name, never the file's own: it names the profile's private folder.
    profile.name = name.clone();
    let cwd = std::env::current_dir().and_then(|c| c.canonicalize()).map_err(|_| "can't read the current folder")?;

    // The engine's files: next to this binary (engine/target/release), or PG_ENGINE_DIR.
    let engine = std::env::var("PG_ENGINE_DIR").map(PathBuf::from).ok()
        .or_else(|| std::env::current_exe().ok()?.canonicalize().ok()?.parent()?.parent()?.parent().map(Path::to_path_buf)).ok_or("can't find the engine's folder")?;
    let paths = Paths { kernel: engine.join("kernel/out/Image"), initrd: engine.join("target/initrd.cpio"), image: engine.join("image/out/rootfs.squashfs") };
    let bins = engine.join("image/out/bins.txt");
    for f in [&paths.kernel, &paths.initrd, &paths.image, &bins] { if !f.is_file() { return Err(format!("missing {}: set the engine up first (patchguard/engine/setup.sh)", f.display())); } }
    let image_bins: Vec<String> = fs::read_to_string(&bins).unwrap_or_default().lines().map(str::to_string).collect();

    // Patchguard's program: the engine's folder, and the one holding it (the patchguard command, beside it).
    let program = plan::real(engine.parent().unwrap_or(&engine));
    let runs = plan::real(&runs_dir());
    let plan = plan::make(&profile, &cwd, &home, &plan::Own { data: &dir, program: &program, runs: &runs }, &patchbay_ports(&dir), &plan::recipes(), &image_bins)?;
    for w in &plan.warnings { eprintln!("patchguard: {w}"); }
    let user = std::env::var("USER").unwrap_or_default();
    if user.is_empty() || !user.chars().all(|c| c.is_ascii_alphanumeric() || "._-".contains(c)) { return Err("USER isn't a plain user name".into()); }

    // This run's private folder: what the VM's first program reads, the files it copies in, the exit code it writes.
    let others = live_runs(&dir);
    // A sign-in copy a run left when it was killed (its end never came): erased, unless a live run of that profile uses it
    // (this run's own profile included: its copy, if it needs one, is written anew).
    for e in fs::read_dir(dir.join("state")).into_iter().flatten().flatten() {
        let profile = e.file_name().to_string_lossy().into_owned();
        if !others.contains(&profile) { let _ = fs::remove_file(e.path().join("claude/.credentials.json")); }
    }
    let run = dir.join("run").join(std::process::id().to_string());
    let conf = run.join("conf");
    fs::create_dir_all(conf.join("files")).map_err(|e| format!("can't create {}: {e}", conf.display()))?;
    for d in [dir.join("run"), run.clone()] { let _ = fs::set_permissions(&d, std::os::unix::fs::PermissionsExt::from_mode(0o700)); }
    let _ = fs::write(run.join("profile"), &name);
    let ctx = Ctx { profile: &profile, plan: &plan, command: &command, cwd: &cwd, home: &home, dir: &dir, conf: &conf, user: &user, shared_login: others.contains(&name) };
    let result = launch(&ctx, paths);
    let _ = fs::remove_dir_all(&run);
    result
}

struct Ctx<'a> { profile: &'a plan::Profile, plan: &'a plan::Plan, command: &'a [String], cwd: &'a Path, home: &'a Path, dir: &'a Path, conf: &'a Path, user: &'a str, shared_login: bool }

fn launch(x: &Ctx, paths: Paths) -> Result<i32, String> {
    let (plan, conf) = (x.plan, x.conf);
    let is_claude = Path::new(&x.command[0]).file_name().map(|f| f == "claude").unwrap_or(false);
    let sid = uuid()?;
    let mut shares: Vec<(Mount, PathBuf)> = plan.shares.iter().enumerate().map(|(i, sh)| (Mount { name: format!("s{i}"), guest: s(&sh.path), write: sh.write }, sh.path.clone())).collect();
    let mut files = vec![];
    for (i, q) in plan.copies.iter().enumerate() {
        if copy_planned(q, &conf.join(format!("files/c{i}"))) { files.push(CopyIn { from: format!("c{i}"), guest: s(q), mode: 0o600 }); } else { eprintln!("patchguard: {} changed since the run was planned: not copied into the VM.", q.display()); }
    }
    let strs = |v: &[PathBuf]| v.iter().map(|p| s(p)).collect::<Vec<_>>();
    let mut hidden = strs(&plan.hidden);
    let mut argv = x.command.to_vec();
    if is_claude {
        let c = claude::prepare(x.profile, &x.command[1..], &sid, x.cwd, x.home, x.dir, &conf.join("files"))?;
        shares.extend(c.shares);
        files.extend(c.files);
        hidden.extend(strs(&c.hidden));
        argv = c.argv;
    }
    // Every share, Claude Code's included: noted in the folder of runs (so none can be swapped by another run while this
    // one starts), and its identity now, checked again just before the VM starts.
    let mine: Vec<(bool, PathBuf)> = shares.iter().map(|(m, p)| (m.write, p.clone())).collect();
    let _registered = register(&mine, &x.profile.name)?;
    if let Some(other) = crossing(&mine) {
        return Err(format!("a run of profile \"{other}\" can write a folder holding one of this run's shared folders (or this run, one of its): they can't start together. Start this one when it has ended."));
    }
    let ids: Vec<(PathBuf, u64, u64)> = plan.share_ids.iter().cloned()
        .chain(shares.iter().skip(plan.shares.len()).filter_map(|(_, p)| plan::identity(p).map(|(d, i)| (p.clone(), d, i)))).collect();
    #[cfg(target_os = "macos")]
    let (tty, (cols, rows)) = (unsafe { libc::isatty(0) == 1 }, machine::terminal_size());
    #[cfg(not(target_os = "macos"))]
    let (tty, (cols, rows)) = (false, (80u16, 24u16));
    let (uid, gid) = unsafe { (libc::getuid(), libc::getgid()) };
    let rc = RunConf {
        argv, env: guest_env(x.home, x.user, &x.profile.name), uid, gid, user: x.user.into(), home: s(x.home), cwd: s(x.cwd), time_ms: now_ms(), cols, rows,
        mounts: shares.iter().map(|(m, _)| m.clone()).collect(), home_layer: plan.home_layer, layers: strs(&plan.layers),
        hidden, hidden_links: strs(&plan.hidden_links), locked_links: strs(&plan.locked_links), patterns: plan.patterns.clone(), pinned: strs(&plan.pinned), locked: strs(&plan.locked), masked: plan.masked.clone(), files, forwards: plan.forwards.clone(),
    };
    fs::write(conf.join("run.json"), serde_json::to_vec(&rc).unwrap()).map_err(|e| format!("can't write the run settings: {e}"))?;

    // Patchbay's log of this run: its start, its session, what was refused, its end.
    let logs = x.dir.join("logs");
    let _ = fs::create_dir_all(&logs);
    let stamp = std::process::Command::new("date").arg("+%Y%m%d-%H%M%S").output().map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default();
    let log = Arc::new(proxy::Log::new(fs::OpenOptions::new().create(true).append(true).open(logs.join(format!("{stamp}-{}.jsonl", std::process::id()))).ok()));
    let j = proxy::json_str;
    log.write(format!("{{\"t\":{},\"type\":\"start\",\"profile\":{},\"command\":{},\"cwd\":{},\"pid\":{},\"engine\":\"vm\"}}\n", now_ms(), j(&x.profile.name), j(&x.command[0]), j(&s(x.cwd)), std::process::id()));
    if is_claude && !claude::resumes(&x.command[1..]) { log.write(format!("{{\"t\":{},\"type\":\"session\",\"sid\":\"{sid}\"}}\n", now_ms())); }

    let mut login = if is_claude { claude::Login::start(x.dir, &x.profile.name, x.user, x.shared_login) } else { None };
    if is_claude && login.is_none() { eprintln!("patchguard: Claude Code's sign-in isn't in your keychain: it will ask you to sign in inside the VM."); }
    // A share swapped for a link since the plan (by another run, say) would give the VM another folder: checked again now.
    if let Some(p) = moved_share(&ids) {
        if let Some(l) = login { l.finish(!live_runs(x.dir).contains(&x.profile.name)); }
        return Err(format!("{} changed while the run was starting: nothing runs.", p.display()));
    }
    #[cfg(target_os = "macos")]
    let code = machine::run(machine::Setup { kernel: paths.kernel, initrd: paths.initrd, image: paths.image, conf: conf.to_path_buf(), shares, tty },
        Arc::new(plan.net.clone()), Arc::new(plan.forwards.clone()), log.clone(), &mut || if let Some(l) = login.as_mut() { l.sync() });
    #[cfg(not(target_os = "macos"))]
    let code: Result<i32, String> = { let _ = (paths.kernel, shares, tty); Err("the VM engine runs on macOS for now".into()) };
    // The sign-in: in step with the keychain once more, and off the disk if this was the profile's last run.
    if let Some(l) = login { l.finish(!live_runs(x.dir).contains(&x.profile.name)); }
    check_after(plan, &log);
    log.write(format!("{{\"t\":{},\"type\":\"end\",\"code\":{}}}\n", now_ms(), code.as_ref().copied().unwrap_or(1)));
    code
}

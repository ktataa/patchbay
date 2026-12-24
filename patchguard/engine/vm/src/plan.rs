// From a Patchguard profile (as Patchbay saves it) to what the VM gets: the folders shared with it, the files copied in,
// what is hidden or locked, the programs masked, the ports forwarded, and the network policy. No VM here: tested anywhere.
//
// The VM has nothing of the Mac but what this plan gives it. Folders appear at their path on the Mac, so Claude Code
// names the project the same way and Patchbay sees its sessions.

use serde::Deserialize;
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Component, Path, PathBuf};

// A key the engine doesn't know is refused: a misspelt one would otherwise leave its setting at the default, the open one.
#[derive(Deserialize, Default, Debug)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Profile {
    pub name: String,
    pub folder_access: String,
    pub project: String,
    pub folders: Vec<Folder>,
    pub keep_out: Vec<KeepOut>,
    pub secrets: Vec<String>,
    pub internet_access: String,
    pub internet: Vec<String>,
    pub local_access: String,
    pub local_ports: Vec<u16>,
    pub cli_access: String,
    pub cli: Option<Vec<String>>,
    pub commands: Vec<Command>,
    pub claude: Claude,
}
#[derive(Deserialize, Default, Debug)]
#[serde(default, deny_unknown_fields)]
pub struct Folder { pub path: String, pub write: bool }
#[derive(Deserialize, Default, Debug)]
#[serde(default, deny_unknown_fields)]
pub struct KeepOut { pub path: String, pub mode: String }
#[derive(Deserialize, Default, Debug)]
#[serde(default, deny_unknown_fields)]
pub struct Command { pub name: String, pub on: bool }
#[derive(Deserialize, Debug)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct Claude {
    pub extras: String,
    pub mcp: Vec<Item>,
    pub skills: Vec<Item>,
    pub plugins: Vec<String>,
    pub tools_off: Vec<String>,
    pub hooks: bool,
    pub builtin_skills: bool,
}
impl Default for Claude {
    fn default() -> Self { Claude { extras: "all".into(), mcp: vec![], skills: vec![], plugins: vec![], tools_off: vec![], hooks: false, builtin_skills: true } }
}
/// An MCP server, skill or plugin chosen in Patchbay: its name, the folder it belongs to ('' = any), where it lives.
#[derive(Deserialize, Default, Debug, Clone)]
#[serde(default, deny_unknown_fields)]
// `id` isn't read here, but Patchbay may write it: with unknown keys refused, it must stay.
pub struct Item { pub name: String, pub dir: String, pub id: String, pub paths: Vec<String> }

#[derive(Deserialize, Debug, Clone)]
pub struct Recipe { pub id: String, #[serde(default)] pub always: bool, pub bins: Vec<String>, pub read: Vec<String>, pub write: Vec<String>, pub domains: Vec<String>, pub ports: Vec<u16>, #[serde(default)] pub sockets: Vec<String> }
pub fn recipes() -> Vec<Recipe> { serde_json::from_str(include_str!("../recipes.json")).expect("recipes.json") }

#[derive(Debug, Clone, PartialEq)]
pub struct Share { pub path: PathBuf, pub write: bool }

#[derive(Debug, Default, Clone)]
pub struct NetPolicy {
    /// Every site but this computer; else only `sites`.
    pub all_sites: bool,
    pub sites: Vec<String>,
    /// This computer's servers (host.patchguard.internal through the proxy, and the forwarded ports): all, or those listed.
    pub local_all: bool,
    pub local_ports: Vec<u16>,
    /// Never opened, whatever the profile says: Patchbay's ports.
    pub closed_ports: Vec<u16>,
}

#[derive(Debug, Default)]
pub struct Plan {
    pub shares: Vec<Share>,
    /// Single files the VM gets as copies (a share is always a folder): a ticked tool's settings file, and what its
    /// layers start with.
    pub copies: Vec<PathBuf>,
    /// Where a ticked tool writes (its caches, its login's cache): a folder in the VM's memory, starting with a copy of
    /// the Mac's when it is small. What the tool writes there never reaches the Mac: a cache shared writable would let
    /// the agent plant code the Mac runs later (a crate's source, a provider binary, a built wheel).
    pub layers: Vec<PathBuf>,
    /// "All folders": the home folder is shared read only, and writes outside the project stay in the VM.
    pub home_layer: bool,
    /// Hidden in the VM: an empty folder or file is mounted over each.
    pub hidden: Vec<PathBuf>,
    /// Files with another name on the disk (hard links) inside a hidden or read-only folder: guarded by what they are.
    pub hidden_links: Vec<PathBuf>,
    pub locked_links: Vec<PathBuf>,
    /// The secret files kept out by name, at any depth of what is shared (`.env`, `*.pem`…): the VM's kernel refuses
    /// them wherever they are, so no search of the shared folders is needed (none could be complete: a home folder is
    /// too big).
    pub patterns: Vec<String>,
    /// What you keep read only (kept out with "read"), inside a writable share.
    pub locked: Vec<PathBuf>,
    /// Programs masked in the VM (their name, any version suffix).
    pub masked: Vec<String>,
    /// The folders between a writable share and what is locked in it: each one a mount in the VM, so none can be renamed
    /// (renaming one and making a new one in its place would leave the lock behind with the old name).
    pub pinned: Vec<PathBuf>,
    /// Each share's identity on the Mac (device, inode) when the plan was made.
    pub share_ids: Vec<(PathBuf, u64, u64)>,
    /// Each locked path's identity on the Mac (device, inode) and, for a file, its content in short: a run that replaced
    /// or changed one is reported.
    pub locked_ids: Vec<(PathBuf, u64, u64, Option<u64>)>,
    /// Ports of this computer the VM gets at 127.0.0.1 (a ticked tool's database, the ports you open).
    pub forwards: Vec<u16>,
    pub net: NetPolicy,
    pub warnings: Vec<String>,
}

/// Claude Code's own sites: its API, and the sign-in it renews.
/// How far a search of a shared folder goes (for secrets with other names; the copy of a ticked tool's folder).
const WALK_DEPTH: usize = 12;
/// How many entries a search for files with other names goes through before it stops: a folder you keep out that holds
/// more can't be guaranteed, and the run doesn't start.
const LINK_WALK: usize = 1_000_000;
/// A ticked tool's folder is copied into its layer when it holds at most this much (a login's cache, not a package cache).
const SEED_FILES: usize = 2000;
const SEED_BYTES: u64 = 16 << 20;
const CLAUDE_SITES: [&str; 3] = ["api.anthropic.com", "console.anthropic.com", "platform.claude.com"];
/// macOS's privacy protection doesn't pass these on through a share of the home folder: shared on their own (the engine
/// runs with your terminal's permission for them), they are readable.
const PROTECTED: [&str; 3] = ["Desktop", "Documents", "Downloads"];
/// Ready-made secret groups (same ids as Patchbay's): fixed paths, and file name patterns searched in what is shared.
fn secret_group(id: &str) -> (&'static [&'static str], &'static [&'static str]) {
    match id {
        "env" => (&[], &[".env", ".env.*"]),
        "keys" => (&[], &["*.pem", "*.key", "id_rsa", "id_ed25519", "id_ecdsa"]),
        "ssh" => (&["~/.ssh"], &[]),
        "aws" => (&["~/.aws"], &[]),
        "cloud" => (&["~/.config/gcloud", "~/.kube", "~/.docker/config.json"], &[]),
        "gnupg" => (&["~/.gnupg"], &[]),
        _ => (&[], &[]),
    }
}

/// A path as it really is on disk, as the disk names the folder or file it opens: links followed, each name with the
/// letter case it has there, and none of macOS's other names for it (/System/Volumes/Data/…, /.nofollow/…, /.vol/…).
/// What doesn't exist yet keeps its name, under its nearest real folder. Every path is checked and shared so.
pub fn real(p: &Path) -> PathBuf {
    let (mut cur, mut rest) = (p, vec![]);
    loop {
        if let Some(r) = std::fs::OpenOptions::new().read(true).custom_flags(libc::O_NONBLOCK).open(cur).ok().and_then(|f| opened_path(&f)) {
            return rest.iter().rev().fold(r, |acc, n| acc.join(n));
        }
        match (cur.parent(), cur.file_name()) { (Some(up), Some(n)) => { rest.push(n.to_os_string()); cur = up; } _ => return p.to_path_buf() }
    }
}
/// The path the disk gives an open file or folder.
#[cfg(target_os = "macos")]
pub fn opened_path(f: &std::fs::File) -> Option<PathBuf> {
    use std::os::unix::{ffi::OsStrExt, io::AsRawFd};
    let mut buf = vec![0u8; libc::PATH_MAX as usize];
    if unsafe { libc::fcntl(f.as_raw_fd(), libc::F_GETPATH, buf.as_mut_ptr()) } != 0 { return None; }
    let n = buf.iter().position(|b| *b == 0)?;
    Some(PathBuf::from(std::ffi::OsStr::from_bytes(&buf[..n])))
}
#[cfg(not(target_os = "macos"))]
pub fn opened_path(f: &std::fs::File) -> Option<PathBuf> {
    use std::os::unix::io::AsRawFd;
    std::fs::read_link(format!("/proc/self/fd/{}", f.as_raw_fd())).ok()
}
/// A file's or folder's identity on disk (device, inode), links not followed.
pub fn identity(p: &Path) -> Option<(u64, u64)> {
    use std::os::unix::fs::MetadataExt;
    p.symlink_metadata().ok().map(|m| (m.dev(), m.ino()))
}
/// `a` is `b` or inside it, whatever the letter case.
fn under(a: &Path, b: &Path) -> bool {
    let (a, b) = (a.to_string_lossy().to_lowercase(), b.to_string_lossy().to_lowercase());
    a == b || a.starts_with(&format!("{}/", b.trim_end_matches('/')))
}

pub fn expand(p: &str, home: &Path) -> Option<PathBuf> {
    let full = if p == "~" { home.to_path_buf() } else if let Some(rest) = p.strip_prefix("~/") { home.join(rest) } else { PathBuf::from(p) };
    // Absolute, and no "..": a path from a profile file must say where it is, plainly.
    (full.is_absolute() && !full.components().any(|c| c == Component::ParentDir)).then_some(full)
}

/// `*` and `*.suffix` patterns, the way Patchbay writes them, whatever the letter case (the Mac's disk ignores it). The
/// VM's kernel compares names the same way (kernel/guard.bpf.c).
fn name_matches(name: &str, pattern: &str) -> bool {
    let (name, pattern) = (name.to_lowercase(), pattern.to_lowercase());
    match pattern.split_once('*') {
        None => name == pattern,
        Some((a, b)) => name.len() >= a.len() + b.len() && name.starts_with(a) && name.ends_with(b),
    }
}

/// The files with other names on the disk (hard links) under `root` (a folder or a file), at any depth, each with its
/// identity on the Mac and its number of names; and the first folder the walk couldn't see into (one it can't list, or
/// `root` itself past `LINK_WALK` entries). Links aren't followed, and a folder has one name, so the walk ends.
struct Walk { files: Vec<(PathBuf, (u64, u64), u64)>, blocked: Option<PathBuf> }
fn links(root: &Path) -> Walk {
    use std::os::unix::fs::MetadataExt;
    let mut w = Walk { files: vec![], blocked: None };
    let Ok(m) = root.symlink_metadata() else { return w };
    if !m.is_dir() { if m.is_file() && m.nlink() > 1 { w.files.push((root.to_path_buf(), (m.dev(), m.ino()), m.nlink())) } return w; }
    let (mut stack, mut seen) = (vec![root.to_path_buf()], 0usize);
    while let Some(dir) = stack.pop() {
        let entries = match std::fs::read_dir(&dir) {
            Ok(e) => e,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(_) => { w.blocked.get_or_insert(dir); continue }
        };
        for e in entries.flatten() {
            seen += 1;
            if seen > LINK_WALK { w.blocked = Some(root.to_path_buf()); return w; }
            let Ok(m) = e.path().symlink_metadata() else { continue };
            if m.is_dir() { stack.push(e.path()) } else if m.is_file() && m.nlink() > 1 { w.files.push((e.path(), (m.dev(), m.ino()), m.nlink())) }
        }
    }
    w
}

/// The files of a tool's folder, for its layer in the VM: when there are at most 2000 and 16 MB of them (a login's cache;
/// a package cache is bigger, and its layer starts empty: false). Regular files only, links not followed.
fn seed(dir: &Path, copies: &mut Vec<PathBuf>) -> bool {
    let (mut files, mut bytes, mut stack) = (vec![], 0u64, vec![(dir.to_path_buf(), 0usize)]);
    while let Some((d, depth)) = stack.pop() {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            let Ok(m) = e.path().symlink_metadata() else { continue };
            if m.is_dir() && depth < WALK_DEPTH { stack.push((e.path(), depth + 1)) } else if m.is_file() { bytes += m.len(); files.push(e.path()) }
            if files.len() > SEED_FILES || bytes > SEED_BYTES { return false; }
        }
    }
    copies.extend(files);
    true
}

/// A file's content in short (FNV-1a), or a folder's entries (names, kinds, sizes, times, at any depth, up to 50,000): after
/// a run, a locked file or folder that changed is reported.
pub fn fingerprint(p: &Path) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    let fnv = |h: u64, bytes: &[u8]| bytes.iter().fold(h, |h, b| (h ^ *b as u64).wrapping_mul(0x100_0000_01b3));
    let m = p.symlink_metadata().ok()?;
    if m.is_file() { return Some(fnv(0xcbf2_9ce4_8422_2325, &std::fs::read(p).ok()?)); }
    if !m.is_dir() { return None; }
    let (mut stack, mut items) = (vec![(p.to_path_buf(), 0usize)], vec![]);
    while let Some((d, depth)) = stack.pop() {
        for e in std::fs::read_dir(&d).into_iter().flatten().flatten() {
            if items.len() >= 50_000 { break; }
            let Ok(m) = e.path().symlink_metadata() else { continue };
            // ctime and inode too: a changed file whose modification time was put back still shows.
            items.push(format!("{}|{:?}|{}|{}.{}|{}.{}|{}", e.path().strip_prefix(p).unwrap_or(&e.path()).display(), m.file_type(), m.len(), m.mtime(), m.mtime_nsec(), m.ctime(), m.ctime_nsec(), m.ino()));
            if m.is_dir() { stack.push((e.path(), depth + 1)); }
        }
    }
    items.sort();
    Some(items.iter().fold(0xcbf2_9ce4_8422_2325, |h, i| fnv(h, i.as_bytes())))
}

/// Patchguard's own folders, never the agent's: `data`, its profiles, logs and each profile's private state (never
/// shared); `program`, the engine and the command that start the VM on the Mac (never writable, as the agent could
/// otherwise change what runs at the next start).
/// `runs`: where every run of yours notes its shares, so two that could swap each other's folders never start together;
/// never shared (an agent there could take a run's note away).
pub struct Own<'a> { pub data: &'a Path, pub program: &'a Path, pub runs: &'a Path }

/// Why a folder can't be shared at all, or None: too broad, another name for the whole disk, or Patchguard's own data.
/// `path`, `home` and `data` are real (see `real`).
pub fn readable(path: &Path, home: &Path, data: &Path) -> Option<String> {
    let shown = path.display();
    let same = |a: &Path, b: &Path| under(a, b) && under(b, a);
    if same(path, Path::new("/")) || same(path, home) || home.parent().is_some_and(|h| same(path, h)) { return Some(format!("{shown} is too broad to share: choose folders inside it.")); }
    // The disk's own mount points name every folder a second time (/System/Volumes/Data/Users is /Users).
    if under(path, Path::new("/System/Volumes")) { return Some(format!("{shown} is another name for folders of the whole disk: choose the folder by its usual path.")); }
    if under(path, data) || under(data, path) { return Some(format!("{shown} holds Patchguard's own profiles and settings: it is never shared.")); }
    None
}

/// Why a folder can't be shared so (with `write`), or None. The same rules as Patchbay's, enforced here too: a profile
/// can be written by hand. `path` is real (see `real`), and so are `home` and `own`'s folders. `project`: the folder
/// patchguard runs in, which you chose by running it there: writable wherever it is, but for the system's own folders.
fn refuse(path: &Path, write: bool, project: bool, home: &Path, own: &Own) -> Option<String> {
    if let Some(why) = readable(path, home, own.data) { return Some(why); }
    let shown = path.display();
    if under(path, own.runs) || under(own.runs, path) { return Some(format!("{shown} holds Patchguard's note of the runs going on: it is never shared.")); }
    if write {
        // The program itself, or a folder inside it: the agent could change what starts the next run. A folder holding it may
        // be writable: the program stays read only there (see make).
        if under(path, own.program) { return Some(format!("{shown} is Patchguard's own program, or inside it: it is never writable.")); }
        // Any other folder you choose may be writable: yours to decide. Claude Code's own settings decide the agent's rules.
        for locked in [home.join(".claude"), home.join(".claude.json")] {
            if under(path, &locked) || under(&locked, path) { return Some(format!("{shown} can only be shared read only: it holds Claude Code's own settings, which decide the agent's rules.")); }
        }
    }
    None
}

/// With "only the ones I choose": the unticked tools' programs, and your own commands that are off.
fn masked(p: &Profile, recipes: &[Recipe], cli: &[String], ticked: &[&Recipe]) -> Vec<String> {
    let allowed: Vec<&String> = ticked.iter().flat_map(|r| r.bins.iter()).chain(p.commands.iter().filter(|c| c.on).map(|c| &c.name)).collect();
    let mut masked: Vec<String> = recipes.iter().filter(|r| !r.always && !cli.contains(&r.id)).flat_map(|r| r.bins.iter().cloned())
        .chain(p.commands.iter().filter(|c| !c.on).map(|c| c.name.clone()))
        .filter(|b| !allowed.contains(&b) && !b.is_empty() && b.chars().all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c))).collect();
    masked.sort(); masked.dedup();
    masked
}

/// The network: every site but this computer, or the chosen ones (Claude Code's own, and the ticked tools' sites); and
/// the ports of this computer forwarded into the VM as 127.0.0.1:port: the ticked tools', and the ports you open (never
/// Patchbay's).
fn network(p: &Profile, ticked: &[&Recipe], patchbay_ports: &[u16]) -> (NetPolicy, Vec<u16>) {
    let tool_ports: Vec<u16> = ticked.iter().flat_map(|r| r.ports.iter().cloned()).collect();
    let net = NetPolicy {
        all_sites: p.internet_access != "chosen",
        sites: CLAUDE_SITES.iter().map(|s| s.to_string()).chain(p.internet.iter().cloned()).chain(ticked.iter().flat_map(|r| r.domains.iter().cloned())).collect(),
        local_all: p.local_access != "chosen",
        local_ports: p.local_ports.iter().cloned().chain(tool_ports.iter().cloned()).collect(),
        closed_ports: patchbay_ports.to_vec(),
    };
    let mut forwards: Vec<u16> = tool_ports.into_iter().chain(if net.local_all { vec![] } else { p.local_ports.clone() }).filter(|n| *n > 0 && !patchbay_ports.contains(n)).collect();
    forwards.sort(); forwards.dedup();
    (net, forwards)
}

/// Files with other names on the disk (hard links): what you keep out (`kept`: each path as written, shared or not, and
/// whether it is hidden; and the secrets you tick, by name) is guarded under each of its names in the shares. Apple's file
/// sharing numbers each shared folder's files apart: a file and its other name in another shared folder are two files in
/// the VM. So every name is found here, on the Mac, by the file's identity. What can't be settled stops the run: a kept-out
/// file with a name not found where the VM could reach it (your whole home folder with "All folders" is too big to
/// search), or a folder that can't be looked through while a shared file has a name nowhere found.
fn other_names(plan: &mut Plan, home: &Path, kept: &[(PathBuf, bool)], writable: &[PathBuf]) -> Result<(), String> {
    use std::collections::{BTreeSet, HashMap};
    let (mut names, mut count): (HashMap<(u64, u64), BTreeSet<PathBuf>>, HashMap<(u64, u64), u64>) = Default::default();
    let mut blocked: Vec<(PathBuf, bool)> = vec![];
    for s in plan.shares.iter().filter(|s| !(plan.home_layer && s.path == home)) {
        let w = links(&s.path);
        for (p, id, n) in w.files { names.entry(id).or_default().insert(p); count.insert(id, n); }
        if let Some(b) = w.blocked { blocked.push((b, s.write)); }
    }
    type Names = HashMap<(u64, u64), BTreeSet<PathBuf>>;
    let missing = |id: &(u64, u64), names: &Names, count: &HashMap<(u64, u64), u64>| (names.get(id).map_or(0, |v| v.len()) as u64) < count[id];
    // A kept-out path outside the shares matters only through a shared file with a name not found in them.
    let open = count.keys().any(|id| missing(id, &names, &count));
    let shared = |q: &Path| plan.shares.iter().any(|s| q.starts_with(&s.path));
    let mut guarded: Vec<((u64, u64), u64, bool)> = vec![];
    for (k, hide) in kept {
        if !open && !shared(k) { continue; }
        let w = links(k);
        if let Some(b) = w.blocked.filter(|_| shared(k) || open) {
            return Err(format!("patchguard can't look through {} (a folder it can't list, or more than {LINK_WALK} entries): it can't be sure none of the files you keep out is reachable under another name. Make it readable, or keep out a part it can read.", b.display()));
        }
        for (p, id, n) in w.files { names.entry(id).or_default().insert(p); count.insert(id, n); guarded.push((id, n, *hide)); }
    }
    // The ticked secrets with other names, by name, in what was searched (in your home folder with "All folders": not looked for).
    let secret = |p: &PathBuf| p.file_name().is_some_and(|n| plan.patterns.iter().any(|x| name_matches(&n.to_string_lossy(), x)));
    for (id, paths) in &names { if paths.iter().any(secret) { guarded.push((*id, count[id], true)); } }
    let unsearched = |hide: bool| (hide && plan.home_layer) || blocked.iter().any(|(_, w)| hide || *w);
    for (id, _, hide) in &guarded {
        if missing(id, &names, &count) && unsearched(*hide) {
            let first = names[id].iter().next().map(|p| p.display().to_string()).unwrap_or_default();
            return Err(format!("{first} has another name on the disk that patchguard can't find ({}), and that name could reach what you keep out. Remove the extra name, or choose the folders to share.",
                blocked.first().map(|(b, _)| format!("it can't look through {}", b.display())).unwrap_or_else(|| "your whole home folder is shared, too big to search".into())));
        }
    }
    // A secret, by name, inside a folder that couldn't be looked through, would go unseen: with a shared name elsewhere, the
    // run doesn't start.
    if !plan.patterns.is_empty() {
        if let (Some((b, _)), Some(id)) = (blocked.first(), count.keys().find(|id| missing(id, &names, &count) && !guarded.iter().any(|g| &g.0 == *id))) {
            return Err(format!("patchguard can't look through {}, and {} has another name it couldn't find, which could be a secret you ticked. Make that folder readable, or remove the extra name.",
                b.display(), names[id].iter().next().map(|p| p.display().to_string()).unwrap_or_default()));
        }
    }
    for (id, _, hide) in guarded {
        let all = names[&id].iter().filter(|p| shared(p)).cloned();
        if hide { plan.hidden_links.extend(all) } else { plan.locked_links.extend(all.filter(|p| writable.iter().any(|w| p.starts_with(w)))) }
    }
    plan.hidden_links.sort(); plan.hidden_links.dedup();
    plan.locked_links.sort(); plan.locked_links.dedup();
    // Each takes up to two places in the VM's guard (its table holds 1,048,576).
    if plan.hidden_links.len() + plan.locked_links.len() > 250_000 {
        return Err(format!("{} files you keep out have other names on the disk: more than the VM's guard can hold. Keep out a smaller part.", plan.hidden_links.len() + plan.locked_links.len()));
    }
    Ok(())
}

/// A setting must hold one of the words Patchbay writes (empty: the default): a typo must not open everything.
fn known(field: &str, value: &str, words: &[&str]) -> Result<(), String> {
    if value.is_empty() || words.contains(&value) { Ok(()) } else { Err(format!("\"{value}\" isn't a value {field} can have ({})", words.join(", "))) }
}

/// `cwd`, `home` and `own`'s folders are real (see `real`). `image_bins`: the programs the base image has (its bins.txt).
pub fn make(p: &Profile, cwd: &Path, home: &Path, own: &Own, patchbay_ports: &[u16], recipes: &[Recipe], image_bins: &[String]) -> Result<Plan, String> {
    for (field, value, words) in [("folderAccess", &p.folder_access, &["all", "project", "chosen"][..]), ("project", &p.project, &["write", "read"]),
        ("internetAccess", &p.internet_access, &["all", "chosen"]), ("localAccess", &p.local_access, &["all", "chosen"]),
        ("cliAccess", &p.cli_access, &["all", "chosen"]), ("claude.extras", &p.claude.extras, &["all", "chosen"])] {
        known(field, value, words)?;
    }
    for k in &p.keep_out { known("a kept-out path's mode", &k.mode, &["hide", "read"])?; }
    if under(home, cwd) {
        return Err("run patchguard from a project folder: here, the agent would get your whole home folder.".into());
    }
    if let Some(why) = refuse(cwd, p.project != "read", true, home, own) { return Err(format!("this folder can't be the project: {why}")); }
    let mut plan = Plan::default();
    let all = !matches!(p.folder_access.as_str(), "project" | "chosen");
    let chosen_tools = p.cli_access == "chosen";
    let cli: Vec<String> = p.cli.clone().unwrap_or_default();
    for id in &cli { if !recipes.iter().any(|r| &r.id == id) { return Err(format!("unknown command-line tool \"{id}\" in the profile")); } }
    // What Claude Code needs (git, Node) always runs, with what it needs (your git name and settings); the rest as ticked.
    let ticked: Vec<&Recipe> = recipes.iter().filter(|r| r.always || (chosen_tools && cli.contains(&r.id))).collect();

    // Folders.
    let mut shares = vec![];
    if all { plan.home_layer = true; shares.push(Share { path: home.to_path_buf(), write: false }); }
    shares.push(Share { path: cwd.to_path_buf(), write: p.project != "read" });
    if p.folder_access == "chosen" {
        for f in &p.folders {
            let Some(path) = expand(&f.path, home).map(|q| real(&q)) else { return Err(format!("\"{}\": write folders from / or from ~/.", f.path)) };
            if let Some(why) = refuse(&path, f.write, false, home, own) { return Err(why); }
            shares.push(Share { path, write: f.write });
        }
    }
    // A ticked tool brings its settings and login (~/.aws for the AWS CLI): folders shared, read only unless the tool
    // writes there; single files copied in.
    for r in &ticked {
        for (list, layer) in [(&r.read, false), (&r.write, true)] {
            for q in list.iter().filter_map(|q| expand(q, home)).map(|q| real(&q)) {
                if let Some(why) = refuse(&q, false, false, home, own) { return Err(format!("{} needs {}, which can't be shared: {why}", r.id, q.display())); }
                if layer {
                    if !seed(&q, &mut plan.copies) { plan.warnings.push(format!("{} is too big to copy into the VM: {} starts with it empty there.", q.display(), r.id)); }
                    plan.layers.push(q);
                } else if q.is_dir() { shares.push(Share { path: q, write: false }) } else if q.is_file() { plan.copies.push(q) }
            }
        }
        if !r.sockets.is_empty() { plan.warnings.push(format!("{} needs a socket on this computer, which the VM can't reach: it won't connect.", r.id)); }
        for b in r.bins.iter().filter(|b| !b.contains("credential") && !image_bins.contains(b)) {
            plan.warnings.push(format!("{b} isn't in the VM's image: ticking it opens its access, but the program isn't there."));
        }
    }
    // Only folders that exist; a folder already inside another share only adds writing, never removes it.
    shares.retain(|s| s.path.is_dir());
    shares.sort_by_key(|s| s.path.components().count());
    for s in shares {
        if let Some(same) = plan.shares.iter_mut().find(|x| x.path == s.path) { same.write |= s.write; continue; }
        if plan.shares.iter().any(|x| s.path.starts_with(&x.path) && (x.write || !s.write)) { continue; }
        plan.shares.push(s);
    }
    if all {
        for d in PROTECTED {
            let path = home.join(d);
            if path.is_dir() && !plan.shares.iter().any(|x| x.path == path) { plan.shares.push(Share { path, write: false }); }
        }
    }

    // Hidden and locked paths, inside what the VM gets.
    let mut hidden = vec![];
    for k in &p.keep_out {
        let Some(q) = expand(&k.path, home).map(|q| real(&q)) else { return Err(format!("\"{}\": write it from / or from ~/.", k.path)) };
        if k.mode == "read" { plan.locked.push(q) } else { hidden.push(q) }
    }
    // Patchguard's own program, inside a folder the VM can write (patchguard run in its own repository): read only, so the
    // agent can't change what starts the next run.
    if plan.shares.iter().any(|s| s.write && under(own.program, &s.path)) { plan.locked.push(own.program.to_path_buf()); }
    for id in &p.secrets {
        let (paths, pats) = secret_group(id);
        if paths.is_empty() && pats.is_empty() { return Err(format!("unknown secret group \"{id}\" in the profile")); }
        hidden.extend(paths.iter().filter_map(|q| expand(q, home)).map(|q| real(&q)));
        plan.patterns.extend(pats.iter().map(|x| x.to_lowercase()));
    }
    plan.patterns.sort(); plan.patterns.dedup();
    // Every kept-out path as written, shared or not, for its other names (see other_names); Patchguard's own files too, but
    // the VM's own state, which its shares hold.
    let mut kept: Vec<(PathBuf, bool)> = hidden.iter().map(|h| (h.clone(), true)).chain(plan.locked.iter().map(|l| (l.clone(), false))).collect();
    let watch = !kept.is_empty() || !plan.patterns.is_empty();
    if let Ok(d) = std::fs::read_dir(own.data) { kept.extend(d.flatten().filter(|e| e.file_name() != "state").map(|e| (e.path(), true))); }
    // Patchguard's own data (profiles, logs, sign-ins), hidden wherever a share holds it (the home folder, with "All folders").
    hidden.push(own.data.to_path_buf());
    // A kept-out file isn't copied in at all; a kept-out folder isn't hidden only, its share goes too. A file in a
    // folder the VM can write isn't copied either: an earlier run could have made it a link to any file of the Mac.
    plan.copies.retain(|c| !hidden.iter().any(|h| c.starts_with(h)) && !c.file_name().is_some_and(|n| plan.patterns.iter().any(|p| name_matches(&n.to_string_lossy(), p))));
    plan.layers.retain(|l| !hidden.iter().any(|h| l.starts_with(h)));
    plan.layers.sort(); plan.layers.dedup();
    plan.shares.retain(|s| !hidden.iter().any(|h| s.path.starts_with(h)));
    let writable: Vec<PathBuf> = plan.shares.iter().filter(|s| s.write).map(|s| s.path.clone()).collect();
    plan.copies.retain(|c| !writable.iter().any(|w| c.starts_with(w)));
    let shared = |q: &Path, plan: &Plan| plan.shares.iter().any(|s| q.starts_with(&s.path));
    hidden.retain(|q| shared(q, &plan) && q.symlink_metadata().is_ok());
    hidden.sort(); hidden.dedup();
    plan.hidden = hidden;
    // What you keep read only, inside a folder the VM can write (a read-only share can't change anyway); every folder on
    // the way to it pinned, so it can't be swapped for a copy without the lock.
    let locked = std::mem::take(&mut plan.locked);
    plan.locked = locked.into_iter().filter(|q| writable.iter().any(|w| q.starts_with(w)) && q.symlink_metadata().is_ok() && !plan.hidden.iter().any(|h| q.starts_with(h))).collect();
    plan.locked.sort(); plan.locked.dedup();
    if watch { other_names(&mut plan, home, &kept, &writable)?; }
    for l in &plan.locked {
        let Some(root) = writable.iter().filter(|w| l.starts_with(w)).max_by_key(|w| w.components().count()) else { continue };
        let mut up = l.parent();
        while let Some(d) = up.filter(|d| *d != root.as_path() && d.starts_with(root)) { plan.pinned.push(d.to_path_buf()); up = d.parent(); }
        if let Some((dev, ino)) = identity(l) { plan.locked_ids.push((l.clone(), dev, ino, fingerprint(l))); }
    }
    plan.pinned.sort_by_key(|p| (p.components().count(), p.clone()));
    plan.pinned.dedup();

    if chosen_tools { plan.masked = masked(p, recipes, &cli, &ticked); }
    (plan.net, plan.forwards) = network(p, &ticked, patchbay_ports);
    // Each share's identity now: the engine checks it again just before the VM starts, and after it stops.
    plan.share_ids = plan.shares.iter().filter_map(|s| identity(&s.path).map(|(d, i)| (s.path.clone(), d, i))).collect();
    Ok(plan)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tree() -> (PathBuf, PathBuf) {
        let base = std::env::temp_dir().join(format!("pg-plan-{}", std::process::id()));
        let home = base.join("home");
        for d in ["proj/.git/hooks", "proj/src", "proj/tools/patchguard", "data", ".aws/sso/cache", ".ssh", "other", ".claude", ".patchguard/profiles"] { fs::create_dir_all(home.join(d)).unwrap(); }
        for f in ["proj/.env", "proj/src/key.pem", "proj/.git/config", "other/.env", "data/x.csv", ".gitconfig", ".pgpass", ".aws/sso/cache/t.json"] { fs::write(home.join(f), "x").unwrap(); }
        let _ = std::os::unix::fs::symlink(home.join(".claude"), home.join("link-claude"));
        let home = real(&home);
        (home.clone(), home.join("proj"))
    }
    fn profile(json: &str) -> Profile { serde_json::from_str(json).unwrap() }
    fn bins() -> Vec<String> { ["git", "node", "aws", "psql", "curl"].iter().map(|s| s.to_string()).collect() }

    #[test]
    fn plans() {
        let (home, cwd) = tree();
        let r = recipes();
        let (data, program) = (home.join(".patchguard"), cwd.join("tools/patchguard"));
        let runs = home.join("runs-registry");
        let eng = Own { data: &data, program: &program, runs: &runs };
        let mk = |j: &str| make(&profile(j), &cwd, &home, &eng, &[4317], &r, &bins());
        // Defaults: home read only with a layer in the VM, the project writable; nothing locked but what the profile says
        // (git and the project's files stay the agent's to change), and Patchguard's own program, here inside the project.
        let p = mk(r#"{"name":"d"}"#).unwrap();
        assert!(p.home_layer && p.locked == vec![program.clone()] && p.pinned == vec![cwd.join("tools")]);
        assert_eq!(p.shares, vec![Share { path: home.clone(), write: false }, Share { path: cwd.clone(), write: true }]);
        assert!(p.net.all_sites && p.net.local_all && p.masked.is_empty() && p.net.closed_ports == vec![4317] && p.forwards.is_empty());
        // Only this project, secrets kept out: .env files and keys by name, for the VM's kernel; nothing outside it.
        let p = mk(r#"{"name":"t","folderAccess":"project","secrets":["env","keys","aws"],"internetAccess":"chosen","internet":["pypi.org"]}"#).unwrap();
        assert_eq!(p.shares, vec![Share { path: cwd.clone(), write: true }]);
        for x in [".env", ".env.*", "*.pem", "*.key", "id_rsa"] { assert!(p.patterns.contains(&x.to_string()), "{x}"); }
        assert!(!p.hidden.contains(&home.join("other/.env")) && !p.hidden.contains(&home.join(".aws")), "not shared, so not there at all");
        assert!(!p.net.all_sites && p.net.sites.contains(&"pypi.org".to_string()) && p.net.sites.contains(&"api.anthropic.com".to_string()));
        // Chosen folders; a ticked tool brings its settings (a folder shared, a file copied), its port forwarded;
        // unticked tools masked; a missing program reported; a kept-out folder isn't shared at all.
        let p = mk(r#"{"name":"c","folderAccess":"chosen","project":"read","folders":[{"path":"~/data","write":true},{"path":"~/proj/src","write":true}],"cliAccess":"chosen","cli":["aws","git","postgres","go"],"commands":[{"name":"make","on":false}],"localAccess":"chosen","localPorts":[3000,4317]}"#).unwrap();
        assert!(p.shares.contains(&Share { path: home.join("data"), write: true }) && p.shares.contains(&Share { path: home.join(".aws"), write: false }));
        // What a ticked tool writes stays in the VM: a layer, with the Mac's files copied in; never a writable share.
        assert!(p.layers.contains(&home.join(".aws/sso/cache")) && p.copies.contains(&home.join(".aws/sso/cache/t.json")));
        assert!(!p.shares.iter().any(|s| s.write && s.path.starts_with(home.join(".aws"))));
        assert!(p.shares.contains(&Share { path: cwd.join("src"), write: true }) && p.shares.contains(&Share { path: cwd.clone(), write: false }));
        assert!(p.copies.contains(&home.join(".gitconfig")) && p.copies.contains(&home.join(".pgpass")));
        assert!(p.masked.contains(&"python3".into()) && p.masked.contains(&"make".into()) && !p.masked.contains(&"aws".into()));
        // What Claude Code needs always runs, ticked or not: git (with your git settings, copied in) and Node.
        assert!(!p.masked.contains(&"git".into()) && !p.masked.contains(&"node".into()));
        let n = mk(r#"{"name":"n","folderAccess":"project","cliAccess":"chosen","cli":[]}"#).unwrap();
        assert!(!n.masked.contains(&"git".into()) && !n.masked.contains(&"node".into()) && n.copies.contains(&home.join(".gitconfig")));
        assert_eq!(p.forwards, vec![3000, 5432]);
        assert!(p.warnings.iter().any(|w| w.starts_with("go isn't in the VM's image")));
        let p = mk(r#"{"name":"k","folderAccess":"chosen","cliAccess":"chosen","cli":["aws"],"secrets":["aws"]}"#).unwrap();
        assert!(!p.shares.iter().any(|s| s.path.starts_with(home.join(".aws"))), "kept out wins over a ticked tool");
        // Refusals.
        assert!(make(&profile(r#"{"name":"x"}"#), &home, &home, &eng, &[], &r, &bins()).is_err());
        for bad in [r#"{"path":"~"}"#, r#"{"path":"~/.patchguard"}"#, r#"{"path":"~/.claude","write":true}"#] {
            assert!(mk(&format!(r#"{{"name":"x","folderAccess":"chosen","folders":[{bad}]}}"#)).is_err(), "{bad}");
        }
        assert!(mk(r#"{"name":"x","folderAccess":"chosen","folders":[{"path":"~/.claude"},{"path":"/etc"}]}"#).is_ok(), "read only is fine");
        // The project is writable wherever you run patchguard, but in the system's folders; an added folder only in your home.
        let at = |dir: &str, j: &str| make(&profile(j), Path::new(dir), &home, &eng, &[], &r, &bins());
        // Any other folder may be writable, when you choose it so: system folders, folders outside your home, ~/.ssh.
        assert!(at("/opt/proj", r#"{"name":"x"}"#).is_ok() && at("/usr/local/proj", r#"{"name":"x"}"#).is_ok());
        for ok in [r#"{"path":"/opt/data","write":true}"#, r#"{"path":"~/Library","write":true}"#, r#"{"path":"~/.ssh","write":true}"#] {
            assert!(mk(&format!(r#"{{"name":"x","folderAccess":"chosen","folders":[{ok}]}}"#)).is_ok(), "{ok}");
        }
        // What you keep read only, in a folder the VM can write: locked, the folders on the way pinned (the project's own
        // root is a share, never pinned), its identity and content noted for the check after the run.
        fs::create_dir_all(cwd.join("docs/api")).unwrap();
        fs::write(cwd.join("docs/api/spec.md"), "x").unwrap();
        let p = mk(r#"{"name":"r","folderAccess":"project","keepOut":[{"path":"~/proj/docs/api/spec.md","mode":"read"},{"path":"~/proj/docs","mode":"read"}]}"#).unwrap();
        assert!(p.locked.contains(&cwd.join("docs")) && p.locked.contains(&cwd.join("docs/api/spec.md")) && p.pinned.contains(&cwd.join("docs/api")) && !p.pinned.contains(&cwd));
        assert!(p.locked_ids.len() == p.locked.len() && p.locked_ids.iter().all(|(_, _, _, h)| h.is_some()));
        assert!(mk(r#"{"name":"x","folderAccess":"chosen","folders":[{"path":"rel/x"}]}"#).is_err());
        assert!(mk(r#"{"name":"x","cliAccess":"chosen","cli":["nope"]}"#).is_err());
        assert!(mk(r#"{"name":"x","secrets":["nope"]}"#).is_err());
        assert!(expand("~/a/../b", &home).is_none() && expand("/etc", &home).is_some());
        // Paths are checked as they really are: another letter case, a link, the disk's second name for /Users.
        let firm = format!(r#"{{"path":"/System/Volumes/Data{}"}}"#, home.display());
        for bad in [r#"{"path":"~/.CLAUDE","write":true}"#, r#"{"path":"~/link-claude","write":true}"#, r#"{"path":"~/.PATCHGUARD"}"#,
                    &firm, r#"{"path":"~/proj/tools/patchguard/x","write":true}"#] {
            assert!(mk(&format!(r#"{{"name":"x","folderAccess":"chosen","folders":[{bad}]}}"#)).is_err(), "{bad}");
        }
        // Patchguard's own data, hidden where a share holds it.
        let p = mk(r#"{"name":"d"}"#).unwrap();
        assert!(p.hidden.contains(&data));
        // Only the values and keys Patchbay writes: a typo is refused, never read as "everything".
        for bad in [r#"{"name":"x","folderAccess":"Project"}"#, r#"{"name":"x","internetAccess":"chosen-typo"}"#, r#"{"name":"x","keepOut":[{"path":"~/a","mode":"hidden"}]}"#] {
            assert!(mk(bad).is_err(), "{bad}");
        }
        assert!(serde_json::from_str::<Profile>(r#"{"name":"x","internetAcess":"chosen"}"#).is_err());
        // macOS's other names for a folder (/.nofollow/…, /.vol/<dev>/<ino>) are checked as the folder they name.
        let nofollow = format!("/.nofollow{}", home.display());
        assert_eq!(real(Path::new(&nofollow)), home);
        assert!(mk(&format!(r#"{{"name":"x","folderAccess":"chosen","folders":[{{"path":"{nofollow}"}}]}}"#)).is_err());
        fs::remove_dir_all(home.parent().unwrap()).unwrap();
    }
}

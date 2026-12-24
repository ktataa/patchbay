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
pub struct Recipe { pub id: String, pub bins: Vec<String>, pub read: Vec<String>, pub write: Vec<String>, pub domains: Vec<String>, pub ports: Vec<u16>, #[serde(default)] pub sockets: Vec<String> }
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
    /// Read only in the VM, inside a writable share.
    pub locked: Vec<PathBuf>,
    /// Programs masked in the VM (their name, any version suffix).
    pub masked: Vec<String>,
    /// The folders between a writable share and what is locked in it: each one a mount in the VM, so none can be renamed
    /// (renaming .git and making a new one would leave its locks behind with the old name).
    pub pinned: Vec<PathBuf>,
    /// Names that can't be made in the VM, each with its folder (which exists): where git would find settings or hooks
    /// it doesn't have yet (`commondir` in a .git folder, a missing core.hooksPath folder).
    pub names: Vec<PathBuf>,
    /// Each share's identity on the Mac (device, inode) when the plan was made.
    pub share_ids: Vec<(PathBuf, u64, u64)>,
    /// Everything `controls` found before the run (what is locked, and the git repositories): after it, what's new is reported.
    pub found: Vec<PathBuf>,
    /// Each locked path's identity on the Mac (device, inode) and, for a file, its content in short: a run that replaced
    /// or changed one is reported.
    pub locked_ids: Vec<(PathBuf, u64, u64, Option<u64>)>,
    /// Ports of this computer the VM gets at 127.0.0.1 (a ticked tool's database, the ports you open).
    pub forwards: Vec<u16>,
    pub net: NetPolicy,
    pub warnings: Vec<String>,
}

/// Claude Code's own sites: its API, and the sign-in it renews.
/// How far a search of a shared folder goes (for secrets, git repositories, editor files): it says so when it stops.
const WALK_ENTRIES: usize = 300_000;
const WALK_DEPTH: usize = 12;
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

/// `*` and `*.suffix` patterns, the way Patchbay writes them, whatever the letter case (the Mac's disk ignores it).
fn name_matches(name: &str, pattern: &str) -> bool {
    let (name, pattern) = (name.to_lowercase(), pattern.to_lowercase());
    match pattern.split_once('*') {
        None => name == pattern,
        Some((a, b)) => name.len() >= a.len() + b.len() && name.starts_with(a) && name.ends_with(b),
    }
}

/// Files matching the patterns under `root`, without following links. Bounded: a walk that stops early says so.
fn find(root: &Path, patterns: &[&str], skip: &[PathBuf], out: &mut Vec<PathBuf>) -> bool {
    let (mut stack, mut seen) = (vec![(root.to_path_buf(), 0usize)], 0usize);
    while let Some((dir, depth)) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            seen += 1;
            if seen > WALK_ENTRIES { return false; }
            let (path, name) = (e.path(), e.file_name().to_string_lossy().into_owned());
            let Ok(ft) = e.file_type() else { continue };
            if ft.is_dir() {
                if depth < WALK_DEPTH && !skip.contains(&path) && !matches!(name.as_str(), "node_modules" | ".git" | "Library" | ".Trash") { stack.push((path, depth + 1)); }
            } else if patterns.iter().any(|p| name_matches(&name, p)) {
                out.push(path);
            }
        }
    }
    true
}

/// What `controls` finds under a folder.
#[derive(Default)]
pub struct Controls {
    /// What a command on the Mac reads or runs on its own, to lock: git's settings and hooks, and every place they send
    /// git (commondir, gitdir, an included file, core.hooksPath, a program given by its path); the editor and tool files
    /// read on opening a folder (.vscode, .devcontainer, .idea, .envrc, .mcp.json, Claude Code's project settings).
    pub locks: Vec<PathBuf>,
    /// The git repositories: their .git (a folder, or a file saying where it is), or a bare repository's folder.
    pub repos: Vec<PathBuf>,
    /// What git would read if it were there (`commondir` in a .git folder, a missing hooks folder…): a name made by nobody
    /// during a run (its folder exists).
    pub names: Vec<PathBuf>,
    /// False: the walk stopped at its bound, and saw only part of the folder.
    pub complete: bool,
}

/// What an editor, direnv or Claude Code on the Mac reads on opening a folder.
const EDITOR: [&str; 7] = [".vscode", ".devcontainer", ".devcontainer.json", ".idea", ".envrc", ".mcp.json", ".claude"];
const CLAUDE_FILES: [&str; 3] = ["settings.json", "settings.local.json", "hooks"];
/// In a git folder (a repository's, a submodule's, a worktree's): where git reads its settings and hooks, or is sent for them.
const GIT_NAMES: [&str; 5] = ["config", "config.worktree", "hooks", "commondir", "gitdir"];

/// An entry by its name, as the disk looks it up: on a disk that ignores letter case and Unicode forms (APFS by
/// default), `.VSCode` or `.vſcode` is found as `.vscode`, the way the editor finds it. A link is found, not followed.
fn probe(dir: &Path, name: &str) -> Option<(PathBuf, std::fs::Metadata)> {
    let p = dir.join(name);
    p.symlink_metadata().ok().map(|m| (p, m))
}
/// A bare repository: git takes a folder holding HEAD, objects and refs for one, when it runs there.
fn is_bare(d: &Path) -> bool {
    probe(d, "HEAD").is_some_and(|(_, m)| m.is_file()) && probe(d, "objects").is_some_and(|(_, m)| m.is_dir()) && probe(d, "refs").is_some_and(|(_, m)| m.is_dir())
}
/// The folder a .git file sends git to (`gitdir: <path>`).
fn gitdir_of(file: &Path) -> Option<PathBuf> {
    let text = std::fs::read_to_string(file).ok()?;
    let to = text.lines().next()?.strip_prefix("gitdir:")?.trim();
    let d = real(&file.parent()?.join(to));
    d.is_dir().then_some(d)
}
/// The first name that doesn't exist on the way to `p`, its folder existing: what can't be made for `p` to appear.
fn first_missing(p: &Path) -> Option<PathBuf> {
    let mut cur = p;
    while let Some(up) = cur.parent() {
        if up.is_dir() { return Some(cur.to_path_buf()); }
        cur = up;
    }
    None
}

/// What a command on the Mac would read or run on its own under `root`, at any depth: see `Controls`. Bounded: 300,000
/// entries, 12 levels; `node_modules` isn't searched.
pub fn controls(root: &Path, home: &Path) -> Controls {
    let mut c = Controls { complete: true, ..Default::default() };
    let (mut stack, mut seen) = (vec![(root.to_path_buf(), 0usize)], 0usize);
    while let Some((dir, depth)) = stack.pop() {
        match probe(&dir, ".git") {
            Some((g, m)) if m.is_dir() => { c.repos.push(g.clone()); git_dir(&g, &dir, home, &mut c); }
            Some((g, _)) => {
                c.repos.push(g.clone());
                c.locks.push(g.clone());
                if let Some(d) = gitdir_of(&g) { git_dir(&d, &dir, home, &mut c); }
            }
            None if is_bare(&dir) => { c.repos.push(dir.clone()); git_dir(&dir, &dir, home, &mut c); }
            None => {}
        }
        for n in EDITOR {
            let Some((p, m)) = probe(&dir, n) else { continue };
            if n == ".claude" && m.is_dir() { c.locks.extend(CLAUDE_FILES.iter().filter_map(|f| probe(&p, f)).map(|(q, _)| q)); } else { c.locks.push(p); }
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        for e in entries.flatten() {
            seen += 1;
            if seen > WALK_ENTRIES { c.complete = false; return c; }
            let name = e.file_name().to_string_lossy().to_lowercase();
            if depth < WALK_DEPTH && e.file_type().is_ok_and(|t| t.is_dir()) && !matches!(name.as_str(), ".git" | "node_modules") { stack.push((e.path(), depth + 1)); }
        }
    }
    c
}
/// A git folder: in it and in its submodules' and worktrees' folders, the names git reads (locked if there, kept from
/// being made if not); the main git folder a worktree's sends git to (commondir); what its settings send git to.
fn git_dir(git: &Path, worktree: &Path, home: &Path, c: &mut Controls) {
    let (mut stack, mut configs) = (vec![(git.to_path_buf(), 0usize)], vec![]);
    while let Some((dir, depth)) = stack.pop() {
        for n in GIT_NAMES {
            match probe(&dir, n) {
                Some((p, m)) => { if m.is_file() && n.starts_with("config") { configs.push(p.clone()); } c.locks.push(p); }
                None => c.names.push(dir.join(n)),
            }
        }
        if depth == 0 {
            if let Some(common) = std::fs::read_to_string(dir.join("commondir")).ok().map(|t| real(&dir.join(t.trim()))).filter(|d| d.is_dir() && *d != dir) { stack.push((common, 8)); }
        }
        for e in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
            let n = e.file_name().to_string_lossy().to_lowercase();
            if depth < 8 && e.file_type().is_ok_and(|t| t.is_dir()) && !matches!(n.as_str(), "objects" | "refs" | "logs" | "lfs" | "hooks") { stack.push((e.path(), depth + 1)); }
        }
    }
    for cf in configs { git_targets(&cf, worktree, home, c, 0); }
}
/// What a git settings file sends git to, that git reads or runs on its own: an included settings file (read in turn),
/// the hooks folder (core.hooksPath), a program given by its path (core.fsmonitor, core.editor, an alias starting with
/// `!`, a filter…). Locked where it exists; where it doesn't, its first missing name can't be made.
fn git_targets(config: &Path, worktree: &Path, home: &Path, c: &mut Controls, depth: usize) {
    let Ok(text) = std::fs::read_to_string(config) else { return };
    let base = config.parent().unwrap_or(Path::new("/"));
    let mut section = String::new();
    for raw in text.lines() {
        let mut line = raw.trim();
        if line.starts_with('[') {
            let Some(end) = line.find(']') else { continue };
            let head = line[1..end].trim();
            section = head.split(|ch: char| ch.is_whitespace() || ch == '.').next().unwrap_or("").to_lowercase();
            line = line[end + 1..].trim();
        }
        if line.is_empty() || line.starts_with('#') || line.starts_with(';') { continue; }
        let (key, value) = line.split_once('=').map(|(k, v)| (k.trim().to_lowercase(), v.trim().trim_matches('"'))).unwrap_or((line.to_lowercase(), ""));
        let include = matches!(section.as_str(), "include" | "includeif") && key == "path";
        let target = match (section.as_str(), key.as_str()) {
            _ if include => Some(value),
            ("core", "hookspath") => Some(value),
            ("core", "fsmonitor" | "editor" | "pager" | "sshcommand" | "askpass") | ("sequence", "editor") | ("diff", "external" | "command" | "textconv")
            | ("gpg", "program") | ("credential", "helper") | ("filter", "clean" | "smudge" | "process") | ("merge", "driver")
            | ("difftool" | "mergetool", "cmd" | "path") | ("alias", _) => value.trim_start_matches('!').split_whitespace().next().filter(|w| w.contains('/')),
            _ => None,
        };
        let Some(t) = target.filter(|t| !t.is_empty()) else { continue };
        let at = if let Some(r) = t.strip_prefix("~/") { home.join(r) } else if Path::new(t).is_absolute() { PathBuf::from(t) } else if include { base.join(t) } else { worktree.join(t) };
        let at = real(&at);
        if at.symlink_metadata().is_ok() {
            if include && depth < 5 && at.is_file() { git_targets(&at, worktree, home, c, depth + 1); }
            c.locks.push(at);
        } else if let Some(n) = first_missing(&at) {
            c.names.push(n);
        }
    }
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

/// A file's content in short (FNV-1a), or a folder's entries (names, kinds, sizes, times; 4 levels, 5000 entries): after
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
            if items.len() >= 5000 { break; }
            let Ok(m) = e.path().symlink_metadata() else { continue };
            items.push(format!("{}|{:?}|{}|{}.{}", e.path().strip_prefix(p).unwrap_or(&e.path()).display(), m.file_type(), m.len(), m.mtime(), m.mtime_nsec()));
            if m.is_dir() && depth < 4 { stack.push((e.path(), depth + 1)); }
        }
    }
    items.sort();
    Some(items.iter().fold(0xcbf2_9ce4_8422_2325, |h, i| fnv(h, i.as_bytes())))
}

/// Patchguard's own folders, never the agent's: `data`, its profiles, logs and each profile's private state (never
/// shared); `program`, the engine and the command that start the VM on the Mac (never writable, as the agent could
/// otherwise change what runs at the next start).
pub struct Own<'a> { pub data: &'a Path, pub program: &'a Path }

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
    if write {
        if under(path, own.program) { return Some(format!("{shown} is part of Patchguard's own program: it is never writable.")); }
        for locked in [home.join(".claude"), home.join(".claude.json"), home.join("Library/LaunchAgents"), home.join(".config/git"), home.join(".ssh")] {
            if under(path, &locked) || under(&locked, path) { return Some(format!("{shown} can only be shared read only: it holds what runs on the Mac on its own (Claude Code's or git's settings, login items, ssh's).")); }
        }
        let system = ["/System", "/usr", "/bin", "/sbin", "/etc", "/private/etc", "/private/var/db", "/Library", "/Applications"].iter().any(|d| under(path, Path::new(d)));
        if system || (!project && !under(path, home) && !under(path, Path::new("/Volumes"))) { return Some(format!("{shown}: only folders in your home folder or on a drive can be writable.")); }
    }
    None
}

/// With "only the ones I choose": the unticked tools' programs, and your own commands that are off.
fn masked(p: &Profile, recipes: &[Recipe], cli: &[String], ticked: &[&Recipe]) -> Vec<String> {
    let allowed: Vec<&String> = ticked.iter().flat_map(|r| r.bins.iter()).chain(p.commands.iter().filter(|c| c.on).map(|c| &c.name)).collect();
    let mut masked: Vec<String> = recipes.iter().filter(|r| !cli.contains(&r.id)).flat_map(|r| r.bins.iter().cloned())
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
    let cli: Vec<String> = p.cli.clone().unwrap_or_else(|| vec!["node-nvm".into()]);
    for id in &cli { if !recipes.iter().any(|r| &r.id == id) { return Err(format!("unknown command-line tool \"{id}\" in the profile")); } }
    let ticked: Vec<&Recipe> = if chosen_tools { recipes.iter().filter(|r| cli.contains(&r.id)).collect() } else { vec![] };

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
    let mut patterns = vec![];
    for id in &p.secrets {
        let (paths, pats) = secret_group(id);
        if paths.is_empty() && pats.is_empty() { return Err(format!("unknown secret group \"{id}\" in the profile")); }
        hidden.extend(paths.iter().filter_map(|q| expand(q, home)).map(|q| real(&q)));
        patterns.extend_from_slice(pats);
    }
    if !patterns.is_empty() {
        let roots: Vec<PathBuf> = plan.shares.iter().map(|s| s.path.clone()).collect();
        for r in &roots {
            let inner: Vec<PathBuf> = roots.iter().filter(|x| *x != r && x.starts_with(r)).cloned().collect();
            if !find(r, &patterns, &inner, &mut hidden) { plan.warnings.push(format!("too many files under {} to look for every secret file: some may stay visible.", r.display())); }
        }
    }
    // Patchguard's own: its data hidden wherever a share holds it (the home folder, with "All folders"); its program read
    // only (found under a writable share, it is locked below).
    hidden.push(own.data.to_path_buf());
    plan.locked.push(own.program.to_path_buf());
    // A kept-out file isn't copied in at all; a kept-out folder isn't hidden only, its share goes too. A file in a
    // folder the VM can write isn't copied either: an earlier run could have made it a link to any file of the Mac.
    plan.copies.retain(|c| !hidden.iter().any(|h| c.starts_with(h)));
    plan.layers.retain(|l| !hidden.iter().any(|h| l.starts_with(h)));
    plan.layers.sort(); plan.layers.dedup();
    plan.shares.retain(|s| !hidden.iter().any(|h| s.path.starts_with(h)));
    let writable: Vec<PathBuf> = plan.shares.iter().filter(|s| s.write).map(|s| s.path.clone()).collect();
    plan.copies.retain(|c| !writable.iter().any(|w| c.starts_with(w)));
    let shared = |q: &Path, plan: &Plan| plan.shares.iter().any(|s| q.starts_with(&s.path));
    hidden.retain(|q| shared(q, &plan) && q.symlink_metadata().is_ok());
    hidden.sort(); hidden.dedup();
    plan.hidden = hidden;
    // In each writable folder, what a command on the Mac would run on its own: read only, and every folder on the way to
    // it pinned, so nothing can be swapped for an unlocked copy.
    let mut c = Controls::default();
    for root in &writable {
        let found = controls(root, home);
        if !found.complete { plan.warnings.push(format!("too many files under {} to find every git repository and editor setting: some may stay unprotected.", root.display())); }
        c.locks.extend(found.locks); c.repos.extend(found.repos); c.names.extend(found.names);
    }
    // Your git settings for every repository, and what they send git to.
    for g in [home.join(".gitconfig"), home.join(".config/git/config")] {
        if g.is_file() { git_targets(&g, home, home, &mut c, 0); c.locks.push(g); }
    }
    plan.found.extend(c.repos.iter().chain(c.locks.iter()).cloned());
    // A link found under a name an editor or git reads: what it leads to is locked.
    let locked = std::mem::take(&mut plan.locked).into_iter().chain(c.locks.into_iter().map(|q| if q.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) { real(&q) } else { q }));
    // Only where the VM could write: a read-only share can't change anyway.
    plan.locked = locked.filter(|q| writable.iter().any(|w| q.starts_with(w)) && q.symlink_metadata().is_ok() && !plan.hidden.iter().any(|h| q.starts_with(h))).collect();
    plan.names = c.names.into_iter().filter(|n| writable.iter().any(|w| n.starts_with(w)) && !plan.hidden.iter().any(|h| n.starts_with(h))).collect();
    plan.names.sort(); plan.names.dedup();
    plan.locked.sort(); plan.locked.dedup();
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
        let eng = Own { data: &data, program: &program };
        let mk = |j: &str| make(&profile(j), &cwd, &home, &eng, &[4317], &r, &bins());
        // Defaults: home read only with a layer in the VM, the project writable, git hooks and config locked.
        let p = mk(r#"{"name":"d"}"#).unwrap();
        assert!(p.home_layer);
        assert_eq!(p.shares, vec![Share { path: home.clone(), write: false }, Share { path: cwd.clone(), write: true }]);
        assert!(p.locked.contains(&cwd.join(".git/hooks")) && p.locked.contains(&cwd.join(".git/config")));
        assert!(p.net.all_sites && p.net.local_all && p.masked.is_empty() && p.net.closed_ports == vec![4317] && p.forwards.is_empty());
        // Only this project, secrets kept out: the .env files and keys found in what is shared; nothing outside it.
        let p = mk(r#"{"name":"t","folderAccess":"project","secrets":["env","keys","aws"],"internetAccess":"chosen","internet":["pypi.org"]}"#).unwrap();
        assert_eq!(p.shares, vec![Share { path: cwd.clone(), write: true }]);
        assert!(p.hidden.contains(&cwd.join(".env")) && p.hidden.contains(&cwd.join("src/key.pem")));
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
        assert!(p.masked.contains(&"node".into()) && p.masked.contains(&"make".into()) && !p.masked.contains(&"aws".into()) && !p.masked.contains(&"git".into()));
        assert_eq!(p.forwards, vec![3000, 5432]);
        assert!(p.warnings.iter().any(|w| w.starts_with("go isn't in the VM's image")));
        let p = mk(r#"{"name":"k","folderAccess":"chosen","cliAccess":"chosen","cli":["aws"],"secrets":["aws"]}"#).unwrap();
        assert!(!p.shares.iter().any(|s| s.path.starts_with(home.join(".aws"))), "kept out wins over a ticked tool");
        // Refusals.
        assert!(make(&profile(r#"{"name":"x"}"#), &home, &home, &eng, &[], &r, &bins()).is_err());
        for bad in [r#"{"path":"~"}"#, r#"{"path":"~/.patchguard"}"#, r#"{"path":"~/.claude","write":true}"#, r#"{"path":"/etc","write":true}"#, r#"{"path":"~/Library","write":true}"#] {
            assert!(mk(&format!(r#"{{"name":"x","folderAccess":"chosen","folders":[{bad}]}}"#)).is_err(), "{bad}");
        }
        assert!(mk(r#"{"name":"x","folderAccess":"chosen","folders":[{"path":"~/.claude"},{"path":"/etc"}]}"#).is_ok(), "read only is fine");
        // The project is writable wherever you run patchguard, but in the system's folders; an added folder only in your home.
        let at = |dir: &str, j: &str| make(&profile(j), Path::new(dir), &home, &eng, &[], &r, &bins());
        assert!(at("/opt/proj", r#"{"name":"x"}"#).is_ok() && at("/usr/local/proj", r#"{"name":"x"}"#).is_err() && at("/usr/local/proj", r#"{"name":"x","project":"read"}"#).is_ok());
        assert!(mk(r#"{"name":"x","folderAccess":"chosen","folders":[{"path":"/opt/data","write":true}]}"#).is_err());
        let p = mk(r#"{"name":"w"}"#).unwrap();
        assert!(!p.locked.contains(&cwd.join(".vscode")), "not there, so nothing to lock (reported if a run creates it)");
        // Every git repository, nested ones, submodules and .git files included: settings and hooks locked, the folders on
        // the way pinned (the project's own root is a share, never pinned).
        for d in ["proj/sub/inner/.git/hooks", "proj/.git/modules/m/hooks", "proj/sub/wt"] { fs::create_dir_all(home.join(d)).unwrap(); }
        for f in ["proj/sub/inner/.git/config", "proj/.git/modules/m/config", "proj/sub/wt/.git"] { fs::write(home.join(f), "x").unwrap(); }
        let p = mk(r#"{"name":"g"}"#).unwrap();
        for l in ["sub/inner/.git/config", "sub/inner/.git/hooks", ".git/modules/m/config", ".git/modules/m/hooks", "sub/wt/.git", ".git/config", ".git/hooks"] { assert!(p.locked.contains(&cwd.join(l)), "{l}"); }
        for d in [".git", ".git/modules", ".git/modules/m", "sub", "sub/inner", "sub/inner/.git", "sub/wt"] { assert!(p.pinned.contains(&cwd.join(d)), "{d}"); }
        assert!(!p.pinned.contains(&cwd) && p.found.contains(&cwd.join("sub/inner/.git")) && p.locked_ids.len() == p.locked.len());
        // Whatever the letter case, at any depth: a .GIT repository, a .VSCode folder, a .Envrc deep down.
        for d in ["proj/deep/.GIT/hooks", "proj/deep/a/.VSCode"] { fs::create_dir_all(home.join(d)).unwrap(); }
        for f in ["proj/deep/.GIT/Config", "proj/deep/a/b.envrc", "proj/deep/a/.Envrc", "proj/deep/.Env.Local"] { fs::write(home.join(f), "x").unwrap(); }
        let p = mk(r#"{"name":"c","secrets":["env"]}"#).unwrap();
        // Found by the names an editor and git look up: the disk gives them whatever spelling was used.
        for l in ["deep/.git/config", "deep/.git/hooks", "deep/a/.vscode", "deep/a/.envrc"] { assert!(p.locked.contains(&cwd.join(l)), "{l}"); }
        assert!(!p.locked.contains(&cwd.join("deep/a/b.envrc")) && p.hidden.contains(&cwd.join("deep/.Env.Local")));
        assert!(p.locked_ids.iter().any(|(q, _, _, h)| q == &cwd.join("deep/.git/config") && h.is_some()));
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
        // Patchguard's own: its data hidden where a share holds it, its program read only in a writable project.
        let p = mk(r#"{"name":"d"}"#).unwrap();
        assert!(p.hidden.contains(&data) && p.locked.contains(&program) && p.pinned.contains(&cwd.join("tools")));
        // Only the values and keys Patchbay writes: a typo is refused, never read as "everything".
        for bad in [r#"{"name":"x","folderAccess":"Project"}"#, r#"{"name":"x","internetAccess":"chosen-typo"}"#, r#"{"name":"x","keepOut":[{"path":"~/a","mode":"hidden"}]}"#] {
            assert!(mk(bad).is_err(), "{bad}");
        }
        assert!(serde_json::from_str::<Profile>(r#"{"name":"x","internetAcess":"chosen"}"#).is_err());
        // macOS's other names for a folder (/.nofollow/…, /.vol/<dev>/<ino>) are checked as the folder they name.
        let nofollow = format!("/.nofollow{}", home.display());
        assert_eq!(real(Path::new(&nofollow)), home);
        assert!(mk(&format!(r#"{{"name":"x","folderAccess":"chosen","folders":[{{"path":"{nofollow}"}}]}}"#)).is_err());
        // Where git's settings send it: an included file, the hooks folder (core.hooksPath), a program by its path, a
        // linked worktree's main folder (commondir). Locked where they exist; their names kept from being made otherwise.
        fs::write(cwd.join(".git/config"), "[core]\n\thooksPath = .husky\n\tfsmonitor = ./tools/watch.sh\n[include]\n\tpath = ../.gitconfig-shared\n[includeIf \"gitdir:~/\"]\n\tpath = ../extra.inc\n[alias]\n\tx = !./scripts/x.sh\n").unwrap();
        for d in ["proj/.husky", "proj/scripts"] { fs::create_dir_all(home.join(d)).unwrap(); }
        for f in ["proj/.gitconfig-shared", "proj/scripts/x.sh"] { fs::write(home.join(f), "x").unwrap(); }
        let p = mk(r#"{"name":"i","folderAccess":"project"}"#).unwrap();
        for l in [".husky", ".gitconfig-shared", "scripts/x.sh"] { assert!(p.locked.contains(&cwd.join(l)), "{l}"); }
        for n in ["extra.inc", "tools/watch.sh", ".git/commondir", ".git/config.worktree"] { assert!(p.names.contains(&cwd.join(n)), "{n}"); }
        // A bare repository, a link under an editor's name, a name the disk folds (ſ is s on APFS): all found.
        for d in ["proj/bare/objects", "proj/bare/refs", "proj/vs-real", "proj/u"] { fs::create_dir_all(home.join(d)).unwrap(); }
        fs::write(home.join("proj/bare/HEAD"), "ref: refs/heads/main").unwrap();
        let _ = std::os::unix::fs::symlink(cwd.join("vs-real"), cwd.join("w/.vscode")).or_else(|_| { fs::create_dir_all(cwd.join("w")).unwrap(); std::os::unix::fs::symlink(cwd.join("vs-real"), cwd.join("w/.vscode")) });
        fs::create_dir_all(cwd.join("u/.v\u{17f}code")).unwrap();
        let c = controls(&cwd, &home);
        assert!(c.repos.contains(&cwd.join("bare")) && c.locks.contains(&cwd.join("w/.vscode")));
        if cwd.join("u/.vscode").exists() { assert!(c.locks.contains(&cwd.join("u/.vscode")), "the disk folds names: found as the editor finds it"); }
        fs::remove_dir_all(home.parent().unwrap()).unwrap();
    }
}

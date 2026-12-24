// Claude Code in the VM. It gets a private ~/.claude per profile, with:
// - copies of your settings, and this project's sessions shared at their real place (so Patchbay sees them);
// - your agents, commands, output styles, plugins and hooks, read only; skills: all of them, or only the chosen ones;
// - ~/.claude.json without your other projects, and without the MCP servers it doesn't choose;
// - its sign-in, kept in step with the Mac's keychain both ways while it runs, erased when the profile's last run ends.

use crate::s;
use crate::plan::{expand, Item, Profile};
use pg_common::{CopyIn, Mount};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

const CREDENTIALS_ITEM: &str = "Claude Code-credentials";

pub struct Setup {
    /// Each share as the VM mounts it, and the folder on the Mac it is.
    pub shares: Vec<(Mount, PathBuf)>,
    pub files: Vec<CopyIn>,
    pub hidden: Vec<PathBuf>,
    pub argv: Vec<String>,
}

/// A settings file as JSON (Null if it isn't one): a regular file only, opened without waiting (a FIFO in its place would
/// hang the run), and, in the project the agent writes (`follow` false), never through a link.
fn read_json(p: &Path, follow: bool) -> Value {
    use std::io::Read;
    use std::os::unix::fs::OpenOptionsExt;
    let flags = libc::O_NONBLOCK | if follow { 0 } else { libc::O_NOFOLLOW };
    let Ok(mut f) = fs::OpenOptions::new().read(true).custom_flags(flags).open(p) else { return Value::Null };
    let mut text = String::new();
    if !f.metadata().is_ok_and(|m| m.is_file()) || f.read_to_string(&mut text).is_err() { return Value::Null; }
    serde_json::from_str(&text).unwrap_or(Value::Null)
}

/// The note Claude Code gets, so a refusal isn't taken for a broken machine.
fn note(profile: &str) -> String {
    format!("You are running inside the Patchguard VM, profile \"{profile}\". Only what the profile shares exists here; the internet goes through Patchguard's proxy, and this computer's servers are at {} when the profile opens them. When something is refused (a 403 from the proxy, a missing folder or program), this profile refused it: don't try to get around it. Tell the user what was refused, so they can open it in Patchbay under Patchguard.", crate::proxy::LOCAL_NAME)
}

/// Where Claude Code is in the VM: first on its PATH.
pub const GUEST_DIR: &str = "/opt/claude-code";

/// The folder of the Claude Code the VM runs: the version patchguard named (PATCHGUARD_CLAUDE_CODE), else the newest one
/// it got. Only a plain file in Patchguard's own folder, never a link.
fn code_dir(dir: &Path) -> Result<PathBuf, String> {
    let root = dir.join("claude-code");
    let ok = |v: &str| v.starts_with(|c: char| c.is_ascii_digit()) && !v.contains("..") && v.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
        && fs::symlink_metadata(root.join(v).join("claude")).is_ok_and(|m| m.is_file());
    let version = match std::env::var("PATCHGUARD_CLAUDE_CODE") {
        Ok(v) if ok(&v) => v,
        Ok(v) => return Err(format!("Claude Code {v} isn't in {} as a plain file: run it through patchguard, which gets it.", root.display())),
        Err(_) => {
            let num = |v: &str| v.split(['.', '-']).take(3).map(|n| n.parse::<u64>().unwrap_or(0)).collect::<Vec<_>>();
            fs::read_dir(&root).into_iter().flatten().flatten().filter_map(|e| e.file_name().into_string().ok()).filter(|v| ok(v))
                .max_by_key(|v| num(v)).ok_or_else(|| format!("there is no Claude Code for the VM in {} yet: start it with patchguard claude, which gets it.", root.display()))?
        }
    };
    Ok(root.join(version))
}

/// `conf_files`: the run's folder of files the VM copies in.
pub fn prepare(p: &Profile, args: &[String], sid: &str, cwd: &Path, home: &Path, dir: &Path, conf_files: &Path) -> Result<Setup, String> {
    let c = &p.claude;
    let chosen = c.extras == "chosen";
    if let Some(m) = c.mcp.iter().find(|m| m.name.starts_with("claude.ai ")) {
        return Err(format!("the claude.ai connector \"{}\" can't be chosen in the VM yet: it lives in your account, not in a file the VM gets. Remove it from the profile, or choose \"All of them\".", m.name));
    }
    let mac_claude = home.join(".claude");
    let state = dir.join("state").join(&p.name).join("claude");
    fs::create_dir_all(&state).map_err(|e| format!("can't create {}: {e}", state.display()))?;
    for d in [dir.join("state"), state.clone()] { let _ = fs::set_permissions(&d, std::os::unix::fs::PermissionsExt::from_mode(0o700)); }
    // The VM can write in this folder: the engine never writes through what it may have put there (a link to a file of
    // the Mac's would send the write there). Each copy replaces the path, created anew, never followed.
    for f in ["settings.json", "CLAUDE.md", "keybindings.json"] {
        match fs::read(mac_claude.join(f)) { Ok(b) => write_private(&state.join(f), &b, 0o644), Err(_) => { let _ = fs::remove_file(state.join(f)); } }
    }
    let mut setup = Setup { shares: vec![], files: vec![], hidden: vec![], argv: vec!["claude".into()] };
    let share = |name: &str, host: PathBuf, guest: PathBuf, write: bool, setup: &mut Setup| setup.shares.push((Mount { name: name.to_string(), guest: s(&guest), write }, host));
    // Claude Code itself: the Linux build of the Mac's version, which patchguard gets (claude-code.js), read only.
    share("claude-code", code_dir(dir)?, PathBuf::from(GUEST_DIR), false, &mut setup);
    // The sessions stay in this private folder (projects/ in it), never in your real ~/.claude: a session written in the
    // VM can't be resumed outside it by mistake (`claude -c` on the Mac doesn't see it). Patchbay reads them here.
    share("claude", state.clone(), mac_claude.clone(), true, &mut setup);
    // Yours, read only.
    for d in ["agents", "commands", "output-styles", "plugins", "hooks"].into_iter().chain((!chosen).then_some("skills")) {
        if mac_claude.join(d).is_dir() { share(&format!("c-{d}"), mac_claude.join(d), mac_claude.join(d), false, &mut setup); }
    }

    // Skills, with "only the ones I choose": each chosen one where it lives; the project's others hidden.
    if chosen {
        // A skill is a folder in a `skills` folder, checked like any shared folder: a profile can be written by hand.
        let skill = |q: &PathBuf| q.parent().and_then(Path::file_name).is_some_and(|n| n.eq_ignore_ascii_case("skills")) && crate::plan::readable(q, home, dir).is_none();
        let picked: Vec<PathBuf> = c.skills.iter().filter(|k| k.dir.is_empty() || k.dir == s(cwd))
            .flat_map(|k| k.paths.iter().filter_map(|q| expand(q, home)).map(|q| crate::plan::real(&q))).filter(skill).collect();
        for (i, q) in picked.iter().filter(|q| q.is_dir() && !q.starts_with(cwd)).enumerate() { share(&format!("c-skill{i}"), q.clone(), q.clone(), false, &mut setup); }
        if let Ok(entries) = fs::read_dir(cwd.join(".claude/skills")) {
            for e in entries.flatten() { if !picked.contains(&e.path()) { setup.hidden.push(e.path()); } }
        }
    }
    // What you keep out (hidden) inside these folders of yours (a skill, an agent): hidden there too, whatever the
    // profile shares otherwise.
    for k in p.keep_out.iter().filter(|k| k.mode != "read") {
        let Some(q) = expand(&k.path, home).map(|q| crate::plan::real(&q)) else { continue };
        if q.symlink_metadata().is_ok() && setup.shares.iter().any(|(m, host)| !m.write && q.starts_with(host)) { setup.hidden.push(q); }
    }

    // ~/.claude.json: this project only; with "only the ones I choose", only the chosen MCP servers' settings.
    // None on the Mac yet: an empty one, so Claude Code in the VM doesn't take its own private folder for a broken install.
    let mut cfg = match read_json(&home.join(".claude.json"), true) { Value::Null => json!({}), v => v };
    if cfg.is_object() {
        let mine = cfg["projects"].get(s(cwd)).cloned();
        cfg["projects"] = json!({});
        if let Some(m) = mine { cfg["projects"][s(cwd)] = m; }
        if chosen {
            let keep = |servers: &mut Value, dir: &str| if let Some(o) = servers.as_object_mut() { o.retain(|name, _| c.mcp.iter().any(|m| &m.name == name && m.dir == dir)); };
            keep(&mut cfg["mcpServers"], "");
            keep(&mut cfg["projects"][s(cwd)]["mcpServers"], &s(cwd));
        }
        fs::write(conf_files.join("claude.json"), serde_json::to_vec_pretty(&cfg).unwrap()).map_err(|e| e.to_string())?;
        setup.files.push(CopyIn { from: "claude.json".into(), guest: s(&home.join(".claude.json")), mode: 0o600 });
    }

    // Claude Code's flags: hooks, plugins, built-in tools and skills, MCP servers, the note, the session's id.
    let mut settings = Map::new();
    if !c.hooks { settings.insert("disableAllHooks".into(), json!(true)); }
    if chosen {
        let installed = read_json(&mac_claude.join("plugins/installed_plugins.json"), true);
        let known = read_json(&mac_claude.join("settings.json"), true);
        let ids: Vec<String> = installed["plugins"].as_object().into_iter().flat_map(|o| o.keys().cloned())
            .chain(known["enabledPlugins"].as_object().into_iter().flat_map(|o| o.keys().cloned())).collect();
        let on: Map<String, Value> = ids.into_iter().map(|id| { let v = c.plugins.contains(&id); (id, json!(v)) }).collect();
        settings.insert("enabledPlugins".into(), Value::Object(on));
    }
    if !settings.is_empty() { setup.argv.extend(["--settings".into(), Value::Object(settings).to_string()]); }
    if !c.tools_off.is_empty() { setup.argv.extend(["--disallowedTools".into(), c.tools_off.join(",")]); }
    if !c.builtin_skills { setup.argv.push("--disable-slash-commands".into()); }
    if chosen {
        // Only the chosen MCP servers start, from their definitions here; nothing else loads, whatever its source.
        let mcp = mcp_servers(&c.mcp, &cfg, cwd);
        fs::write(conf_files.join("mcp.json"), serde_json::to_vec_pretty(&json!({ "mcpServers": mcp })).unwrap()).map_err(|e| e.to_string())?;
        let at = mac_claude.join("patchguard-mcp.json");
        setup.files.push(CopyIn { from: "mcp.json".into(), guest: s(&at), mode: 0o600 });
        setup.argv.extend(["--strict-mcp-config".into(), "--mcp-config".into(), s(&at)]);
    }
    let mut args = args.to_vec();
    match args.iter().position(|a| a == "--append-system-prompt") {
        Some(i) if i + 1 < args.len() => args[i + 1] = format!("{}\n\n{}", note(&p.name), args[i + 1]),
        _ => setup.argv.extend(["--append-system-prompt".into(), note(&p.name)]),
    }
    if !resumes(&args) { setup.argv.extend(["--session-id".into(), sid.into()]); }
    setup.argv.extend(args);
    Ok(setup)
}

pub fn resumes(args: &[String]) -> bool {
    args.iter().any(|a| ["-r", "-c", "--resume", "--continue", "--session-id", "--fork-session"].iter().any(|f| a == f || a.starts_with(&format!("{f}="))))
}

/// The chosen MCP servers' definitions: yours (~/.claude.json), this project's (there, or in its .mcp.json).
fn mcp_servers(chosen: &[Item], cfg: &Value, cwd: &Path) -> Map<String, Value> {
    let project_file = read_json(&cwd.join(".mcp.json"), false);
    let mut out = Map::new();
    for m in chosen {
        let def = if m.dir.is_empty() { cfg["mcpServers"].get(&m.name) } else if m.dir == s(cwd) { cfg["projects"][s(cwd)]["mcpServers"].get(&m.name).or_else(|| project_file["mcpServers"].get(&m.name)) } else { None };
        if let Some(d) = def { out.insert(m.name.clone(), d.clone()); }
    }
    out
}

/// Claude Code's sign-in: copied from the Mac's keychain into the profile's private folder, and refreshed there when the
/// Mac renews it. One way only: nothing in the VM can write to the keychain (code in there could put another account's
/// tokens in the file, and the Mac's Claude Code would then run, and send your conversations, on that account).
/// Erased when the profile's last run ends.
pub struct Login { file: PathBuf, user: String, last: String }

/// Your home folder as your account has it (not $HOME, which a shell can change): where `security` finds your keychains.
fn account_home() -> Option<std::ffi::OsString> {
    use std::os::unix::ffi::OsStrExt;
    let pw = unsafe { libc::getpwuid(libc::getuid()) };
    if pw.is_null() { return None; }
    Some(std::ffi::OsStr::from_bytes(unsafe { std::ffi::CStr::from_ptr((*pw).pw_dir) }.to_bytes()).to_os_string())
}

fn keychain(user: &str) -> Option<String> {
    let mut cmd = std::process::Command::new("/usr/bin/security");
    if let Some(h) = account_home() { cmd.env("HOME", h); }
    let out = cmd.args(["find-generic-password", "-a", user, "-w", "-s", CREDENTIALS_ITEM]).output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim_end().to_string()).filter(|t| !t.is_empty())
}

impl Login {
    /// `shared`: another run of this profile is alive and uses the same copy, which stays as it is.
    pub fn start(dir: &Path, profile: &str, user: &str, shared: bool) -> Option<Login> {
        let file = dir.join("state").join(profile).join("claude/.credentials.json");
        let kc = keychain(user)?;
        if !shared || !file.exists() { write_private(&file, kc.as_bytes(), 0o600); }
        Some(Login { file, user: user.into(), last: kc })
    }
    /// The Mac renewed its sign-in since the last look: the VM gets the new one.
    pub fn sync(&mut self) {
        let Some(kc) = keychain(&self.user) else { return };
        if kc != self.last { write_private(&self.file, kc.as_bytes(), 0o600); self.last = kc; }
    }
    pub fn finish(self, last_run: bool) {
        if last_run { let _ = fs::remove_file(&self.file); }
    }
}
/// Into a folder the VM can write in: the path is removed, then created exclusively (O_EXCL never follows a link); if
/// something takes its place in between, the write fails rather than go elsewhere.
fn write_private(file: &Path, value: &[u8], mode: u32) {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    if fs::symlink_metadata(file).map(|m| m.is_dir()).unwrap_or(false) { let _ = fs::remove_dir_all(file); } else { let _ = fs::remove_file(file); }
    if let Ok(mut f) = fs::OpenOptions::new().create_new(true).write(true).mode(mode).open(file) { let _ = f.write_all(value); }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chosen_extras() {
        let base = crate::plan::real(&std::env::temp_dir()).join(format!("pg-claude-{}", std::process::id()));
        let (home, cwd, dir, conf) = (base.join("home"), base.join("home/proj"), base.join("pg"), base.join("conf"));
        for d in [home.join(".claude/skills/a"), home.join(".claude/skills/b"), home.join(".claude/plugins"), cwd.join(".claude/skills/p1"), cwd.join(".claude/skills/p2"), conf.clone()] { fs::create_dir_all(d).unwrap(); }
        fs::write(home.join(".claude/plugins/installed_plugins.json"), r#"{"version":2,"plugins":{"x@m":[],"y@m":[]}}"#).unwrap();
        fs::write(home.join(".claude.json"), serde_json::to_string(&json!({"mcpServers":{"db":{"command":"db","env":{"TOKEN":"t"}},"other":{"command":"o","env":{"KEY":"k"}}},
            "projects":{ s(&cwd): {"mcpServers":{"local":{"command":"l"}}}, "/elsewhere": {"x":1} }})).unwrap()).unwrap();
        let p: Profile = serde_json::from_value(json!({"name":"t","claude":{"extras":"chosen","mcp":[{"name":"db","dir":""}],"skills":[{"name":"a","dir":"","paths":[s(&home.join(".claude/skills/a"))]},{"name":"p1","dir":s(&cwd),"paths":[s(&cwd.join(".claude/skills/p1"))]}],"plugins":["x@m"]}})).unwrap();
        // Claude Code for the VM: none yet is said; then the newest one there, read only, first on the VM's PATH.
        assert!(prepare(&p, &[], "sid", &cwd, &home, &dir, &conf).err().is_some_and(|e| e.contains("no Claude Code for the VM")));
        for v in ["2.1.9", "2.1.10"] { fs::create_dir_all(dir.join("claude-code").join(v)).unwrap(); fs::write(dir.join("claude-code").join(v).join("claude"), "").unwrap(); }
        fs::create_dir_all(dir.join("claude-code/9.9.9/claude")).unwrap(); // a folder, not a file: never taken
        let st = prepare(&p, &[], "sid", &cwd, &home, &dir, &conf).unwrap();
        assert!(st.shares.iter().any(|(m, h)| m.guest == GUEST_DIR && !m.write && h == &dir.join("claude-code/2.1.10")), "the newest, by number");
        assert!(st.shares.iter().any(|(_, h)| h == &home.join(".claude/skills/a")) && !st.shares.iter().any(|(_, h)| h == &home.join(".claude/skills")), "only chosen skills");
        assert_eq!(st.hidden, vec![cwd.join(".claude/skills/p2")]);
        let cfg: Value = serde_json::from_str(&fs::read_to_string(conf.join("claude.json")).unwrap()).unwrap();
        assert!(cfg["mcpServers"].get("other").is_none() && cfg["mcpServers"].get("db").is_some() && cfg["projects"].get("/elsewhere").is_none());
        assert!(cfg["projects"][s(&cwd)]["mcpServers"].get("local").is_none(), "not chosen");
        let mcp: Value = serde_json::from_str(&fs::read_to_string(conf.join("mcp.json")).unwrap()).unwrap();
        assert_eq!(mcp["mcpServers"].as_object().unwrap().keys().collect::<Vec<_>>(), vec!["db"]);
        let a = st.argv.join(" ");
        assert!(a.contains("--strict-mcp-config") && a.contains(r#""x@m":true"#) && a.contains(r#""y@m":false"#) && a.contains("disableAllHooks") && a.contains("--session-id sid"));
        let conn: Profile = serde_json::from_value(json!({"name":"t","claude":{"extras":"chosen","mcp":[{"name":"claude.ai Canva","dir":""}]}})).unwrap();
        assert!(prepare(&conn, &[], "sid", &cwd, &home, &dir, &conf).is_err());
        assert!(resumes(&["-c".into()]) && !resumes(&["-p".into()]));
        // A skill you keep out is hidden in Claude Code's shared folder of skills, whatever the folders the profile shares.
        let k: Profile = serde_json::from_value(json!({"name":"k","folderAccess":"project","keepOut":[{"path":"~/.claude/skills/b","mode":"hide"}]})).unwrap();
        let st = prepare(&k, &[], "sid", &cwd, &home, &dir, &conf).unwrap();
        assert!(st.hidden.contains(&home.join(".claude/skills/b")));
        // A FIFO where a settings file should be: read as nothing, at once (the run doesn't hang).
        let fifo = base.join("fifo.json");
        assert_eq!(unsafe { libc::mkfifo(std::ffi::CString::new(fifo.to_string_lossy().as_bytes()).unwrap().as_ptr(), 0o600) }, 0);
        assert_eq!(read_json(&fifo, false), Value::Null);
        fs::remove_dir_all(base).unwrap();
    }
}

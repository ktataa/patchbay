//! What the engine (on the Mac) and the VM's first program agree on: the run settings, and how they talk (vsock ports).

use serde::{Deserialize, Serialize};

/// In the VM, programs reach the proxy at 127.0.0.1:PROXY_PORT; each connection goes to the engine on this vsock port.
pub const PROXY_PORT: u16 = 3128;
pub const PROXY_VSOCK: u32 = 1024;
/// The engine to the VM: the terminal's size, "cols rows\n" per change.
pub const CONTROL_VSOCK: u32 = 1025;
/// A port of this computer forwarded into the VM (127.0.0.1:port there): the port in 2 bytes (big-endian), then the stream.
pub const FORWARD_VSOCK: u32 = 1026;

#[derive(Serialize, Deserialize, Debug)]
pub struct RunConf {
    pub argv: Vec<String>,
    pub env: Vec<(String, String)>,
    pub uid: u32,
    pub gid: u32,
    pub user: String,
    pub home: String,
    pub cwd: String,
    pub time_ms: u128,
    pub cols: u16,
    pub rows: u16,
    /// Shared folders, by their name in the VM's share, at their path on the Mac.
    pub mounts: Vec<Mount>,
    /// The home folder is shared read only, with a layer in memory above it.
    pub home_layer: bool,
    /// Folders in the VM's memory, the user's, at these paths: where a ticked tool writes (its caches, its login's).
    pub layers: Vec<String>,
    pub hidden: Vec<String>,
    /// Files with another name on the disk inside a hidden or read-only folder: guarded by what they are, no mount.
    pub hidden_links: Vec<String>,
    pub locked_links: Vec<String>,
    /// Secret files kept out by name, anywhere on the shares (`.env`, `*.pem`): `prefix*suffix`, or a whole name.
    pub patterns: Vec<String>,
    /// Folders that become mounts of their own, so they can't be renamed (the way to what is locked).
    pub pinned: Vec<String>,
    pub locked: Vec<String>,
    pub masked: Vec<String>,
    pub files: Vec<CopyIn>,
    /// Ports of this computer the VM gets at 127.0.0.1.
    pub forwards: Vec<u16>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct Mount { pub name: String, pub guest: String, pub write: bool }

/// A file the engine prepared, copied into the VM, owned by the user.
#[derive(Serialize, Deserialize, Debug)]
pub struct CopyIn { pub from: String, pub guest: String, pub mode: u32 }

/// A vsock connection and a TCP one joined: both directions until each side is done, a side that ends closing its half
/// on the other.
pub fn pipe(vsock: std::fs::File, tcp: std::net::TcpStream) {
    use std::os::fd::AsRawFd;
    let (Ok(mut v2), Ok(mut t2)) = (vsock.try_clone(), tcp.try_clone()) else { return };
    let up = std::thread::spawn(move || { let (mut v, mut t) = (vsock, tcp); copy(&mut v, &mut t); let _ = t.shutdown(std::net::Shutdown::Write); });
    copy(&mut t2, &mut v2);
    // Through our own copy, still open: a number noted earlier may already belong to the next connection.
    unsafe { libc::shutdown(v2.as_raw_fd(), libc::SHUT_WR); }
    let _ = up.join();
}
/// A plain copy loop, until the end or an error (std's copy may try kernel shortcuts a vsock socket doesn't take well).
fn copy(from: &mut impl std::io::Read, to: &mut impl std::io::Write) {
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        match from.read(&mut buf) {
            Ok(0) => return,
            Ok(n) => if to.write_all(&buf[..n]).is_err() { return },
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return,
        }
    }
}

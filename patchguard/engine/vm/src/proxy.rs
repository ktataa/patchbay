// The VM's only way out: an HTTP proxy on the Mac, reached through the VM's socket to the engine (vsock). Each connection
// is decided from the profile's network policy; then the proxy connects to the addresses it checked itself, so a name
// can't lead somewhere else between the check and the connection.

use crate::plan::NetPolicy;
use std::fs::File;
use std::io::{Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, Shutdown, SocketAddr, TcpStream, ToSocketAddrs};
use std::os::fd::AsRawFd;
use std::sync::{Arc, Mutex};
use std::time::Duration;

/// This computer, seen from the VM: its servers, when the profile opens them.
pub const LOCAL_NAME: &str = "host.patchguard.internal";

/// An address written out: dotted, IPv6, or an inet_aton shorthand (127.1, 2130706433, 0x7f.1) that dials what it spells.
fn literal(host: &str) -> Option<IpAddr> {
    if let Ok(ip) = host.parse::<IpAddr>() { return Some(ip); }
    let parts: Vec<&str> = host.split('.').collect();
    if parts.is_empty() || parts.len() > 4 { return None; }
    let num = |s: &str| -> Option<u64> {
        if let Some(h) = s.strip_prefix("0x") { u64::from_str_radix(h, 16).ok() }
        else if s.len() > 1 && s.starts_with('0') { u64::from_str_radix(&s[1..], 8).ok() }
        else { s.parse().ok() }
    };
    let n: Vec<u64> = parts.iter().map(|p| num(p)).collect::<Option<_>>()?;
    let (head, last) = n.split_at(n.len() - 1);
    if head.iter().any(|&x| x > 255) || last[0] >= 1u64 << (8 * (4 - head.len())) { return None; }
    let v = head.iter().enumerate().fold(last[0], |acc, (i, &b)| acc | (b << (8 * (3 - i))));
    Some(IpAddr::V4(Ipv4Addr::from(v as u32)))
}

/// Addresses that reach this computer or what only a local machine should: loopback, unspecified, link-local (cloud
/// metadata), multicast, broadcast, reserved, and this computer's own addresses, IPv4 carried in IPv6 included.
pub fn is_this_computer(ip: IpAddr, own: &[IpAddr]) -> bool {
    if own.contains(&ip) { return true; }
    match ip {
        IpAddr::V4(v) => { let o = v.octets(); v.is_loopback() || v.is_unspecified() || v.is_link_local() || v.is_multicast() || v.is_broadcast() || o[0] == 0 || o[0] >= 240 }
        IpAddr::V6(v) => {
            let s = v.segments();
            // IPv4 carried in IPv6: mapped, compatible, NAT64 (64:ff9b::/96 and the local-use 64:ff9b:1::/48), 6to4 (2002::/16).
            let v4 = |hi: u16, lo: u16| Ipv4Addr::new((hi >> 8) as u8, hi as u8, (lo >> 8) as u8, lo as u8);
            let embedded = v.to_ipv4_mapped()
                .or_else(|| (s[..6] == [0, 0, 0, 0, 0, 0] || s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] || s[..3] == [0x64, 0xff9b, 1]).then(|| v4(s[6], s[7])))
                .or_else(|| (s[0] == 0x2002).then(|| v4(s[1], s[2])));
            if let Some(v4) = embedded { return is_this_computer(IpAddr::V4(v4), own) || v.is_loopback() || v.is_unspecified(); }
            v.is_loopback() || v.is_unspecified() || v.is_multicast() || (s[0] & 0xffc0) == 0xfe80
        }
    }
}

fn site_matches(host: &str, pattern: &str) -> bool {
    let p = pattern.to_ascii_lowercase();
    match p.strip_prefix("*.") { Some(base) => literal(host).is_none() && host.ends_with(&format!(".{base}")), None => host == p }
}

/// Where a connection to host:port may go, or why it may not.
pub fn decide(p: &NetPolicy, host: &str, port: u16, own: &[IpAddr], resolve: &dyn Fn(&str, u16) -> Vec<SocketAddr>) -> Result<Vec<SocketAddr>, String> {
    let host = host.trim_start_matches('[').trim_end_matches(']').trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || host.contains(['\0', ' ', '/', '\\', '%']) { return Err("a malformed host".into()); }
    if host == LOCAL_NAME {
        if p.closed_ports.contains(&port) { return Err(format!("port {port} is Patchbay's: it stays closed")); }
        if p.local_all || p.local_ports.contains(&port) { return Ok(vec![SocketAddr::from((Ipv4Addr::LOCALHOST, port))]); }
        return Err(format!("this computer's port {port} isn't open in this profile"));
    }
    if host == "localhost" || host.ends_with(".localhost") { return Err(format!("this computer: use {LOCAL_NAME} for its servers")); }
    if !p.all_sites && !p.sites.iter().any(|s| site_matches(&host, s)) { return Err(format!("{host} isn't one of this profile's sites")); }
    let addrs = match literal(&host) { Some(ip) => vec![SocketAddr::new(ip, port)], None => resolve(&host, port) };
    if addrs.is_empty() { return Err(format!("{host} doesn't resolve")); }
    if let Some(a) = addrs.iter().find(|a| is_this_computer(a.ip(), own)) { return Err(format!("{host} leads to {}, this computer or a local-only address", a.ip())); }
    Ok(addrs)
}

/// The Mac's own addresses, read once at start.
pub fn own_addresses() -> Vec<IpAddr> {
    let mut out = vec![];
    unsafe {
        let mut list: *mut libc::ifaddrs = std::ptr::null_mut();
        if libc::getifaddrs(&mut list) != 0 { return out; }
        let mut cur = list;
        while let Some(i) = cur.as_ref() {
            if let Some(sa) = i.ifa_addr.as_ref() {
                match sa.sa_family as i32 {
                    libc::AF_INET => { let a = &*(i.ifa_addr as *const libc::sockaddr_in); out.push(IpAddr::V4(Ipv4Addr::from(u32::from_be(a.sin_addr.s_addr)))) }
                    libc::AF_INET6 => { let a = &*(i.ifa_addr as *const libc::sockaddr_in6); out.push(IpAddr::V6(Ipv6Addr::from(a.sin6_addr.s6_addr))) }
                    _ => {}
                }
            }
            cur = i.ifa_next;
        }
        libc::freeifaddrs(list);
    }
    out
}

/// The run's log, which Patchbay reads (its start, its session, what was refused, its end). Refusals are bounded, as the agent can cause them at will: each target once per 10 s, 2000 in a run.
pub struct Log { file: Mutex<Option<File>>, blocks: Mutex<(usize, std::collections::HashMap<String, u128>)> }
const MAX_BLOCKS: usize = 2000;
impl Log {
    pub fn new(file: Option<File>) -> Log { Log { file: Mutex::new(file), blocks: Mutex::new((0, Default::default())) } }
    pub fn write(&self, line: String) {
        if let Some(f) = self.file.lock().unwrap_or_else(|e| e.into_inner()).as_mut() { let _ = f.write_all(line.as_bytes()); }
    }
    pub fn block(&self, kind: &str, target: &str, why: &str) {
        let now = crate::now_ms();
        {
            let mut b = self.blocks.lock().unwrap_or_else(|e| e.into_inner());
            if b.0 > MAX_BLOCKS { return; }
            if b.1.get(target).is_some_and(|t| now.saturating_sub(*t) < 10_000) { return; }
            b.1.insert(target.to_string(), now);
            b.0 += 1;
            if b.0 > MAX_BLOCKS { drop(b); return self.write(format!("{{\"t\":{now},\"type\":\"block\",\"kind\":{},\"target\":\"…\",\"why\":\"more than {MAX_BLOCKS} refusals: the rest of this run's aren't logged\"}}\n", json_str(kind))); }
        }
        self.write(format!("{{\"t\":{now},\"type\":\"block\",\"kind\":{},\"target\":{},\"why\":{}}}\n", json_str(kind), json_str(target), json_str(why)));
    }
}
const BAD_REQUEST: &[u8] = b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n";

/// How long a read from the VM may wait (zero: as long as it takes). A connection that says nothing doesn't hold a thread.
fn read_timeout(f: &File, d: Duration) {
    let tv = libc::timeval { tv_sec: d.as_secs() as _, tv_usec: d.subsec_micros() as _ };
    unsafe { libc::setsockopt(f.as_raw_fd(), libc::SOL_SOCKET, libc::SO_RCVTIMEO, &tv as *const _ as *const libc::c_void, std::mem::size_of::<libc::timeval>() as libc::socklen_t); }
}

/// One connection from the VM: an HTTP request through the proxy (CONNECT host:port, or a plain http:// request).
pub fn serve(mut vm: File, policy: Arc<NetPolicy>, log: Arc<Log>) {
    // 30 s for the whole request, not for each read: a byte now and then doesn't keep a connection.
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    let debug = std::env::var_os("PG_DEBUG").is_some();
    let mut head = Vec::new();
    let mut buf = [0u8; 4096];
    let end = loop {
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        if left.is_zero() { return; }
        read_timeout(&vm, left.max(Duration::from_millis(1)));
        match vm.read(&mut buf) {
            Ok(0) => { if debug { eprintln!("pg-vm proxy: the VM closed before a request ({} bytes)", head.len()); } return }
            Err(e) => { if debug { eprintln!("pg-vm proxy: read from the VM: {e}"); } return }
            Ok(n) => head.extend_from_slice(&buf[..n]),
        }
        if let Some(i) = head.windows(4).position(|w| w == b"\r\n\r\n") { break i + 4; }
        if head.len() > 64 * 1024 { return; }
    };
    let text = String::from_utf8_lossy(&head[..end]).into_owned();
    // Lines end with CRLF only, and hold no other control character: a lone LF would let a header through unseen.
    let bad = |c: char| (c.is_control() && c != '\t') || c == '\u{7f}';
    if text[..text.len() - 4].split("\r\n").any(|l| l.chars().any(bad)) { let _ = vm.write_all(BAD_REQUEST); return; }
    let mut lines = text.split("\r\n");
    let first: Vec<&str> = lines.next().unwrap_or("").split(' ').collect();
    if first.len() != 3 { if debug { eprintln!("pg-vm proxy: not a request line: {:?} ({} bytes in)", text.chars().take(80).collect::<String>(), head.len()); } return; }
    let (method, target, version) = (first[0], first[1], first[2]);
    let (tunnel, authority, path) = if method.eq_ignore_ascii_case("CONNECT") { (true, target.to_string(), String::new()) } else {
        let Some(rest) = target.strip_prefix("http://") else { let _ = vm.write_all(BAD_REQUEST); return };
        let (a, p) = rest.split_once('/').map(|(a, p)| (a.to_string(), format!("/{p}"))).unwrap_or((rest.to_string(), "/".into()));
        (false, a, p)
    };
    let (host, port) = match authority.rsplit_once(':') {
        Some((h, p)) if !h.ends_with(':') && p.parse::<u16>().is_ok() => (h.to_string(), p.parse().unwrap()),
        _ => (authority.clone(), if tunnel { 443 } else { 80 }),
    };
    // No site has a longer name: anything longer is refused before it is logged.
    if host.len() > 253 { let _ = vm.write_all(BAD_REQUEST); return; }
    // A plain http:// request is checked whole before anything is opened for it.
    let plain = if tunnel { None } else {
        match plain_request(method, &path, version, &authority, lines) { Ok(r) => Some(r), Err(answer) => { let _ = vm.write_all(answer); return; } }
    };
    let resolve = |h: &str, p: u16| (h, p).to_socket_addrs().map(|i| i.collect()).unwrap_or_default();
    // The Mac's addresses now, not at start: a new network (another Wi-Fi) brings new ones.
    let addrs = match decide(&policy, &host, port, &own_addresses(), &resolve) {
        Ok(a) => a,
        Err(why) => {
            // Patchbay's names: an "internet" refusal names the site (and its port, unless 443), so it can suggest it.
            let named = host.trim_end_matches('.').to_ascii_lowercase();
            let (kind, target) = if named == LOCAL_NAME { ("local", format!("{named}:{port}")) } else if port == 443 { ("internet", host.clone()) } else { ("internet", format!("{host}:{port}")) };
            log.block(kind, &target, &why);
            let _ = vm.write_all(format!("HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\npatchguard: {why}\n").as_bytes());
            return;
        }
    };
    let Some(mut out) = addrs.iter().find_map(|a| TcpStream::connect_timeout(a, Duration::from_secs(10)).ok()) else {
        let _ = vm.write_all(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
        return;
    };
    read_timeout(&vm, Duration::ZERO);
    if tunnel {
        if let Err(e) = vm.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n") { if debug { eprintln!("pg-vm proxy: answer to the VM: {e}"); } return; }
        if let Err(e) = out.write_all(&head[end..]) { if debug { eprintln!("pg-vm proxy: to {host}: {e}"); } return; }
        return pg_common::pipe(vm, out);
    }
    let (req, body) = plain.unwrap_or_default();
    let early = &head[end..][..(head.len() - end).min(body as usize)];
    if out.write_all(req.as_bytes()).is_err() || out.write_all(early).is_err() { return; }
    if (early.len() as u64) < body && std::io::copy(&mut (&vm).take(body - early.len() as u64), &mut out).is_err() { return; }
    // What the VM sends after it isn't passed on: read and dropped. Its end still reaches the server, which may wait for it.
    let (Ok(vm2), Ok(out2)) = (vm.try_clone(), out.try_clone()) else { return };
    std::thread::spawn(move || { let _ = std::io::copy(&mut &vm2, &mut std::io::sink()); let _ = out2.shutdown(Shutdown::Write); });
    let _ = std::io::copy(&mut out, &mut vm);
}

/// A plain http:// request as the server gets it, and its body's length: this one request only, to the site that was
/// checked. Its Host is that site (another one, on a server shared by many sites, would reach a site that wasn't), and
/// no second request follows on the connection. The body's length is said once and plainly: a server reading another
/// length would take the rest as a request of its own. Else the answer to send back.
fn plain_request<'a>(method: &str, path: &str, version: &str, authority: &str, lines: impl Iterator<Item = &'a str>) -> Result<(String, u64), &'static [u8]> {
    let mut req = format!("{method} {path} {version}\r\nHost: {authority}\r\nConnection: close\r\n");
    let mut body: Option<u64> = None;
    for l in lines.filter(|l| !l.is_empty()) {
        // A name is a plain token, right before its colon: `Content-Length : 5`, or a line starting with a space (the
        // one before it, continued), would be read one way here and another way by some servers.
        let Some((raw, value)) = l.split_once(':') else { return Err(BAD_REQUEST) };
        if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_alphanumeric() || b"!#$%&'*+-.^_`|~".contains(&b)) { return Err(BAD_REQUEST); }
        let (name, value) = (raw.to_ascii_lowercase(), value.trim());
        if name == "transfer-encoding" { return Err(b"HTTP/1.1 411 Length Required\r\nConnection: close\r\n\r\n"); }
        if name == "content-length" {
            if body.is_some() || value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) { return Err(BAD_REQUEST); }
            body = Some(value.parse().map_err(|_| BAD_REQUEST)?);
        }
        if matches!(name.as_str(), "host" | "connection" | "keep-alive" | "upgrade" | "te" | "trailer") || name.starts_with("proxy-") { continue; }
        req.push_str(&format!("{raw}: {value}\r\n"));
    }
    req.push_str("\r\n");
    Ok((req, body.unwrap_or(0)))
}

/// A port of this computer forwarded into the VM: the VM sends the port (2 bytes), then the stream. Checked against the
/// plan's list here, on the Mac: anything inside the VM can open this socket, so nothing it says is trusted.
pub fn forward(mut vm: File, allowed: Arc<Vec<u16>>, log: Arc<Log>) {
    let mut b = [0u8; 2];
    read_timeout(&vm, Duration::from_secs(30));
    if vm.read_exact(&mut b).is_err() { return; }
    read_timeout(&vm, Duration::ZERO);
    let port = u16::from_be_bytes(b);
    if !allowed.contains(&port) { return log.block("local", &format!("localhost:{port}"), "this port isn't forwarded in this profile"); }
    if let Ok(net) = TcpStream::connect_timeout(&SocketAddr::from((Ipv4Addr::LOCALHOST, port)), Duration::from_secs(5)) { pg_common::pipe(vm, net); }
}


pub fn json_str(s: &str) -> String { serde_json::to_string(s).unwrap() }

#[cfg(test)]
mod tests {
    use super::*;
    fn pol(all: bool) -> NetPolicy {
        NetPolicy { all_sites: all, sites: vec!["api.anthropic.com".into(), "*.pypi.org".into(), "pypi.org".into()], local_all: false, local_ports: vec![3000], closed_ports: vec![4317] }
    }
    fn public(_: &str, p: u16) -> Vec<SocketAddr> { vec![SocketAddr::from(([93, 184, 215, 14], p))] }
    fn local(_: &str, p: u16) -> Vec<SocketAddr> { vec![SocketAddr::from(([127, 0, 0, 1], p))] }

    #[test]
    fn plain_requests() {
        let r = |h: &str| plain_request("POST", "/a", "HTTP/1.1", "site.example", h.split("\r\n"));
        let (req, body) = r("Host: evil.example\r\nContent-Length: 3\r\nConnection: keep-alive\r\nProxy-Authorization: x\r\nX-A: 1").unwrap();
        assert_eq!(req, "POST /a HTTP/1.1\r\nHost: site.example\r\nConnection: close\r\nContent-Length: 3\r\nX-A: 1\r\n\r\n");
        assert_eq!(body, 3);
        for bad in ["Content-Length: 0\r\nContent-Length: 40", "Content-Length: +5", "Content-Length: -1", "Content-Length:", "X-A: 1\r\n Host: evil", "no colon",
                    "Content-Length : 41", "Content-Length\t: 41", " Content-Length: 4", "Con tent: 1"] {
            assert!(r(bad).is_err(), "{bad}");
        }
        assert!(r("Transfer-Encoding: chunked").unwrap_err().starts_with(b"HTTP/1.1 411"));
    }

    #[test]
    fn decides() {
        let own: Vec<IpAddr> = vec!["10.0.0.7".parse().unwrap()];
        let all = pol(true);
        // This computer, in every spelling, is refused; a name that leads to it too.
        for h in ["64:ff9b:1::7f00:1", "2002:7f00:1::", "2002:a00:7::", "localhost", "a.localhost", "127.0.0.1", "127.1", "2130706433", "0x7f.1", "0177.0.0.1", "[::1]", "::ffff:127.0.0.1", "::ffff:7f00:1", "0.0.0.0", "169.254.169.254", "fe80::1", "64:ff9b::7f00:1", "::127.0.0.1", "10.0.0.7", "224.0.0.1"] {
            assert!(decide(&all, h, 80, &own, &public).is_err(), "{h}");
        }
        assert!(decide(&all, "rebind.example", 443, &own, &local).is_err());
        for h in ["example.com", "8.8.8.8", "192.168.1.5", "[2001:4860::8888]"] { assert!(decide(&all, h, 443, &own, &public).is_ok(), "{h}"); }
        // Chosen sites only, Claude Code's included; patterns cover subdomains, never an address.
        let chosen = pol(false);
        for (h, ok) in [("api.anthropic.com", true), ("files.pypi.org", true), ("pypi.org", true), ("example.com", false), ("evilpypi.org", false), ("8.8.8.8", false)] {
            assert_eq!(decide(&chosen, h, 443, &own, &public).is_ok(), ok, "{h}");
        }
        // This computer's servers: only by its name, only the ports opened, never Patchbay's.
        assert_eq!(decide(&chosen, LOCAL_NAME, 3000, &own, &public).unwrap(), vec![SocketAddr::from(([127, 0, 0, 1], 3000))]);
        assert!(decide(&chosen, LOCAL_NAME, 5432, &own, &public).is_err());
        let open = NetPolicy { local_all: true, ..pol(true) };
        assert!(decide(&open, LOCAL_NAME, 5432, &own, &public).is_ok() && decide(&open, LOCAL_NAME, 4317, &own, &public).is_err());
        assert!(decide(&all, "a b", 80, &own, &public).is_err() && decide(&all, "x%00.com", 80, &own, &public).is_err());
    }
}

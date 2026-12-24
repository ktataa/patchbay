// The VM, with Apple's Virtualization framework: the kernel and the VM's first program, the base image (read only), the
// shared folders and the run's own folder, a console on the terminal, randomness, and one socket device. No network
// device: the VM reaches the Mac only through the engine's listeners on that socket (the proxy, the forwarded ports),
// which decide everything on the Mac's side.

use crate::plan::NetPolicy;
use crate::proxy;
use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, Message};
use objc2_foundation::{NSArray, NSDate, NSDictionary, NSError, NSFileHandle, NSRunLoop, NSString, NSURL};
use objc2_virtualization::*;
use pg_common::{CONTROL_VSOCK, FORWARD_VSOCK, PROXY_VSOCK};
use std::cell::{Cell, RefCell};
use std::fs::File;
use std::io::Write;
use std::os::fd::FromRawFd;
use std::path::PathBuf;
use std::rc::Rc;
use std::collections::HashMap;
use std::os::fd::AsRawFd;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub struct Setup {
    pub kernel: PathBuf,
    pub initrd: PathBuf,
    pub image: PathBuf,
    /// The run's own folder (run.json, files to copy in, the exit code).
    pub conf: PathBuf,
    /// Each share as the VM mounts it, and the folder on the Mac it is.
    pub shares: Vec<(pg_common::Mount, PathBuf)>,
    pub tty: bool,
}

/// Set by signals: a closed terminal or a kill stops the VM, and the run's cleanup still happens; a resized terminal
/// tells the VM.
static STOP: AtomicBool = AtomicBool::new(false);
static RESIZED: AtomicBool = AtomicBool::new(false);
extern "C" fn on_stop(_: libc::c_int) { STOP.store(true, Ordering::SeqCst); }
extern "C" fn on_resize(_: libc::c_int) { RESIZED.store(true, Ordering::SeqCst); }

/// Connections the VM has open to the engine, at most (each is a thread and two file descriptors).
const MAX_CONNECTIONS: usize = 512;
static OPEN: AtomicUsize = AtomicUsize::new(0);

pub struct ListenerIvars {
    forward: bool,
    policy: Arc<NetPolicy>,
    forwards: Arc<Vec<u16>>,
    log: Arc<proxy::Log>,
    /// Each connection's object until its handler is done: the framework closes a connection whose object goes away.
    open: RefCell<HashMap<u64, Retained<VZVirtioSocketConnection>>>,
    next: Cell<u64>,
    done_tx: Sender<u64>,
    done_rx: Receiver<u64>,
}
define_class!(
    // A connection the VM opens to one of the engine's ports, handled on its own thread.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "PatchguardListener"]
    #[ivars = ListenerIvars]
    struct Listener;

    unsafe impl NSObjectProtocol for Listener {}

    unsafe impl VZVirtioSocketListenerDelegate for Listener {
        #[unsafe(method(listener:shouldAcceptNewConnection:fromSocketDevice:))]
        fn should_accept(&self, _l: &VZVirtioSocketListener, connection: &VZVirtioSocketConnection, _d: &VZVirtioSocketDevice) -> Bool {
            if OPEN.load(Ordering::SeqCst) >= MAX_CONNECTIONS { return Bool::NO; }
            let fd = unsafe { libc::dup(connection.fileDescriptor()) };
            if fd < 0 { return Bool::NO; }
            // The framework may make its socket non-blocking, which our copy shares: the handlers read and write blocking.
            unsafe { let fl = libc::fcntl(fd, libc::F_GETFL); libc::fcntl(fd, libc::F_SETFL, fl & !libc::O_NONBLOCK); }
            let i = self.ivars();
            let id = i.next.get();
            i.next.set(id + 1);
            i.open.borrow_mut().insert(id, connection.retain());
            OPEN.fetch_add(1, Ordering::SeqCst);
            let (p, f, l, forward, done) = (i.policy.clone(), i.forwards.clone(), i.log.clone(), i.forward, i.done_tx.clone());
            std::thread::spawn(move || {
                let vm = unsafe { File::from_raw_fd(fd) };
                // A copy of its own, still open when the handler is done: the connection ends for both sides then, whatever
                // way the handler took (a refusal included), and its object goes on the main thread.
                let end = vm.try_clone().ok();
                // A handler that fails ends its connection only: the run goes on, and its end (the checks, the login
                // erased) still comes.
                let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(move || if forward { proxy::forward(vm, f, l) } else { proxy::serve(vm, p, l) }));
                if let Some(e) = end { unsafe { libc::shutdown(e.as_raw_fd(), libc::SHUT_RDWR); } }
                OPEN.fetch_sub(1, Ordering::SeqCst);
                let _ = done.send(id);
            });
            Bool::YES
        }
    }
);

impl Listener {
    /// The objects of the connections whose handlers are done, released (on the main thread, where they belong).
    fn release_done(&self) {
        let i = self.ivars();
        for id in i.done_rx.try_iter() { i.open.borrow_mut().remove(&id); }
    }
}

/// The terminal, raw while the VM runs: every key goes to the agent (Ctrl-C included).
struct Raw(Option<libc::termios>);
impl Raw {
    fn new(on: bool) -> Raw {
        if !on { return Raw(None); }
        unsafe {
            let mut t: libc::termios = std::mem::zeroed();
            if libc::tcgetattr(0, &mut t) != 0 { return Raw(None); }
            let saved = t;
            libc::cfmakeraw(&mut t);
            libc::tcsetattr(0, libc::TCSANOW, &t);
            Raw(Some(saved))
        }
    }
}
impl Drop for Raw { fn drop(&mut self) { if let Some(t) = self.0 { unsafe { libc::tcsetattr(0, libc::TCSANOW, &t); } } } }

/// The terminal's size, to the VM's control channel.
fn send_size(c: &mut File) { let (w, h) = terminal_size(); let _ = c.write_all(format!("{w} {h}\n").as_bytes()); }
pub fn terminal_size() -> (u16, u16) {
    let mut ws: libc::winsize = unsafe { std::mem::zeroed() };
    unsafe { libc::ioctl(1, libc::TIOCGWINSZ, &mut ws); }
    (if ws.ws_col > 0 { ws.ws_col } else { 80 }, if ws.ws_row > 0 { ws.ws_row } else { 24 })
}

/// The Mac's processors, and half its memory up to 8 GB, within what the framework allows.
fn resources() -> (usize, u64) {
    let cpus = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2);
    let mut mem: u64 = 0;
    let mut len = std::mem::size_of::<u64>();
    unsafe { libc::sysctlbyname(c"hw.memsize".as_ptr(), &mut mem as *mut u64 as *mut libc::c_void, &mut len, std::ptr::null_mut(), 0); }
    let (lo, hi) = unsafe { (VZVirtualMachineConfiguration::minimumAllowedMemorySize(), VZVirtualMachineConfiguration::maximumAllowedMemorySize()) };
    let want = (mem / 2).clamp(2 << 30, 8 << 30);
    let max_cpus = unsafe { VZVirtualMachineConfiguration::maximumAllowedCPUCount() };
    (cpus.min(max_cpus).max(1), (want / (1 << 20) * (1 << 20)).clamp(lo, hi))
}

/// The control channel to the VM, once opened: the connection's object and the engine's copy of its socket.
type Control = Rc<RefCell<Option<(Retained<VZVirtioSocketConnection>, File)>>>;

/// Runs the VM until the guest powers off (or a signal), calling `tick` every 30 s; returns the command's exit code.
pub fn run(setup: Setup, policy: Arc<NetPolicy>, forwards: Arc<Vec<u16>>, log: Arc<proxy::Log>, tick: &mut dyn FnMut()) -> Result<i32, String> {
    let mtm = MainThreadMarker::new().ok_or("the engine must run on the main thread")?;
    let url = |p: &std::path::Path| NSURL::fileURLWithPath(&NSString::from_str(&p.to_string_lossy()));
    let err = |what: &str, e: &NSError| format!("{what}: {}", e.localizedDescription());
    unsafe {
        // Room for many connections at once: macOS starts a process with 256 open files at most.
        let mut rl = libc::rlimit { rlim_cur: 0, rlim_max: 0 };
        if libc::getrlimit(libc::RLIMIT_NOFILE, &mut rl) == 0 { rl.rlim_cur = rl.rlim_max.min(10240); libc::setrlimit(libc::RLIMIT_NOFILE, &rl); }
        for s in [libc::SIGHUP, libc::SIGTERM] { libc::signal(s, on_stop as *const () as libc::sighandler_t); }
        // In a raw terminal, Ctrl-C is a key for the agent; without one, it stops the run, cleanly.
        if setup.tty { libc::signal(libc::SIGWINCH, on_resize as *const () as libc::sighandler_t); } else { libc::signal(libc::SIGINT, on_stop as *const () as libc::sighandler_t); }

        let boot = VZLinuxBootLoader::initWithKernelURL(VZLinuxBootLoader::alloc(), &url(&setup.kernel));
        boot.setInitialRamdiskURL(Some(&url(&setup.initrd)));
        let cmdline = std::env::var("PG_CMDLINE").unwrap_or_else(|_| "console=hvc0 quiet loglevel=1 rdinit=/init panic=-1".into());
        boot.setCommandLine(&NSString::from_str(&cmdline));

        let config = VZVirtualMachineConfiguration::new();
        config.setBootLoader(Some(&boot));
        let (cpus, memory) = resources();
        config.setCPUCount(cpus);
        config.setMemorySize(memory);

        let console = VZFileHandleSerialPortAttachment::initWithFileHandleForReading_fileHandleForWriting(
            VZFileHandleSerialPortAttachment::alloc(), Some(&NSFileHandle::fileHandleWithStandardInput()), Some(&NSFileHandle::fileHandleWithStandardOutput()));
        let serial = VZVirtioConsoleDeviceSerialPortConfiguration::new();
        serial.setAttachment(Some(&console));
        config.setSerialPorts(&NSArray::from_retained_slice(&[Retained::into_super(serial)]));

        let disk = VZDiskImageStorageDeviceAttachment::initWithURL_readOnly_error(VZDiskImageStorageDeviceAttachment::alloc(), &url(&setup.image), true).map_err(|e| err("can't open the base image", &e))?;
        let block = VZVirtioBlockDeviceConfiguration::initWithAttachment(VZVirtioBlockDeviceConfiguration::alloc(), &disk);
        config.setStorageDevices(&NSArray::from_retained_slice(&[Retained::into_super(block)]));

        // Read only, where the plan says so, is enforced on the Mac's side: nothing in the VM can write there.
        let names: Vec<Retained<NSString>> = setup.shares.iter().map(|(m, _)| NSString::from_str(&m.name)).collect();
        let dirs: Vec<Retained<VZSharedDirectory>> = setup.shares.iter().map(|(m, p)| VZSharedDirectory::initWithURL_readOnly(VZSharedDirectory::alloc(), &url(p), !m.write)).collect();
        let dict = NSDictionary::from_slices(&names.iter().map(|n| &**n).collect::<Vec<_>>(), &dirs.iter().map(|d| &**d).collect::<Vec<_>>());
        let shared = VZVirtioFileSystemDeviceConfiguration::initWithTag(VZVirtioFileSystemDeviceConfiguration::alloc(), &NSString::from_str("pgshares"));
        shared.setShare(Some(&VZMultipleDirectoryShare::initWithDirectories(VZMultipleDirectoryShare::alloc(), &dict)));
        let conf_dir = VZSharedDirectory::initWithURL_readOnly(VZSharedDirectory::alloc(), &url(&setup.conf), false);
        let confdev = VZVirtioFileSystemDeviceConfiguration::initWithTag(VZVirtioFileSystemDeviceConfiguration::alloc(), &NSString::from_str("pgconf"));
        confdev.setShare(Some(&VZSingleDirectoryShare::initWithDirectory(VZSingleDirectoryShare::alloc(), &conf_dir)));
        config.setDirectorySharingDevices(&NSArray::from_retained_slice(&[Retained::into_super(shared), Retained::into_super(confdev)]));

        config.setEntropyDevices(&NSArray::from_retained_slice(&[Retained::into_super(VZVirtioEntropyDeviceConfiguration::new())]));
        config.setSocketDevices(&NSArray::from_retained_slice(&[Retained::into_super(VZVirtioSocketDeviceConfiguration::new())]));
        config.validateWithError().map_err(|e| err("invalid VM settings", &e))?;

        let vm = VZVirtualMachine::initWithConfiguration(VZVirtualMachine::alloc(), &config);
        let device = vm.socketDevices().firstObject().and_then(|d| d.downcast::<VZVirtioSocketDevice>().ok()).ok_or("the VM has no socket device")?;
        let mut listeners = vec![];
        for (port, forward) in [(PROXY_VSOCK, false), (FORWARD_VSOCK, true)] {
            let (done_tx, done_rx) = channel();
            let this = Listener::alloc(mtm).set_ivars(ListenerIvars { forward, policy: policy.clone(), forwards: forwards.clone(), log: log.clone(), open: RefCell::new(HashMap::new()), next: Cell::new(0), done_tx, done_rx });
            let delegate: Retained<Listener> = msg_send![super(this), init];
            let listener = VZVirtioSocketListener::new();
            listener.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
            device.setSocketListener_forPort(&listener, port);
            listeners.push((delegate, listener));
        }

        let raw = Raw::new(setup.tty);
        let failed: Rc<Cell<Option<String>>> = Rc::new(Cell::new(None));
        let started = Rc::new(Cell::new(false));
        let (f2, s2) = (failed.clone(), started.clone());
        vm.startWithCompletionHandler(&RcBlock::new(move |e: *mut NSError| match e.as_ref() { Some(e) => f2.set(Some(e.localizedDescription().to_string())), None => s2.set(true) }));

        // The control channel to the VM (opened on the first resize): the terminal's new size.
        let control: Control = Rc::new(RefCell::new(None));
        let run_loop = NSRunLoop::currentRunLoop();
        let mut next_tick = Instant::now() + Duration::from_secs(30);
        loop {
            run_loop.runUntilDate(&NSDate::dateWithTimeIntervalSinceNow(0.05));
            for (l, _) in &listeners { l.release_done(); }
            if let Some(e) = failed.take() { drop(raw); return Err(format!("can't start the VM: {e}")); }
            let st = vm.state();
            if started.get() && (st == VZVirtualMachineState::Stopped || st == VZVirtualMachineState::Error) { break; }
            if STOP.load(Ordering::SeqCst) { if vm.canStop() { vm.stopWithCompletionHandler(&RcBlock::new(|_: *mut NSError| {})); } break; }
            if RESIZED.swap(false, Ordering::SeqCst) && started.get() {
                if let Some((_, c)) = control.borrow_mut().as_mut() { send_size(c); continue; }
                let slot = control.clone();
                device.connectToPort_completionHandler(CONTROL_VSOCK, &RcBlock::new(move |conn: *mut VZVirtioSocketConnection, _: *mut NSError| {
                    let Some(conn) = conn.as_ref() else { return };
                    let fd = libc::dup(conn.fileDescriptor());
                    if fd < 0 { return; }
                    let mut f = File::from_raw_fd(fd);
                    send_size(&mut f);
                    *slot.borrow_mut() = Some((conn.retain(), f));
                }));
            }
            if Instant::now() >= next_tick { tick(); next_tick = Instant::now() + Duration::from_secs(30); }
        }
        drop(raw);
        drop(listeners);
    }
    Ok(std::fs::read_to_string(setup.conf.join("exit")).ok().and_then(|t| t.trim().parse().ok()).unwrap_or(1))
}

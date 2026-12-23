//! iroh behind a few C functions, for iroh.go. Endpoints and connections are numbers, so a late call for a closed one
//! fails instead of touching freed memory; a stream is a socket whose other end is copied to and from QUIC. Every
//! function may block and may be called from any thread; closing the endpoint ends whatever waits on it.
use std::{
    collections::HashMap,
    ffi::{CStr, c_char, c_int},
    os::fd::IntoRawFd,
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicI64, Ordering},
    },
};

use iroh::{
    Endpoint, EndpointAddr, PublicKey, RelayMode, RelayUrl, SecretKey, TransportAddr,
    endpoint::{Connection, RecvStream, SendStream, presets},
};
use tokio::{
    io::{copy_bidirectional, join},
    net::UnixStream,
    runtime::{Builder, Runtime},
    sync::{Mutex as Waiting, mpsc},
};

const ALPN: &[u8] = b"ovis-trial/1";

struct End {
    endpoint: Endpoint,
    arrived: Waiting<mpsc::Receiver<Connection>>,
}

static RUNTIME: LazyLock<Runtime> =
    LazyLock::new(|| Builder::new_multi_thread().worker_threads(4).enable_all().build().expect("threads"));
static ENDS: LazyLock<Mutex<HashMap<i64, Arc<End>>>> = LazyLock::new(Default::default);
static CONNECTIONS: LazyLock<Mutex<HashMap<i64, Connection>>> = LazyLock::new(Default::default);
static LAST: AtomicI64 = AtomicI64::new(0);

type Answer<T> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

fn end(n: i64) -> Answer<Arc<End>> {
    ENDS.lock().unwrap().get(&n).cloned().ok_or("closed".into())
}

fn connection(n: i64) -> Answer<Connection> {
    CONNECTIONS.lock().unwrap().get(&n).cloned().ok_or("closed".into())
}

fn keep(c: Connection) -> i64 {
    let n = LAST.fetch_add(1, Ordering::Relaxed) + 1;
    CONNECTIONS.lock().unwrap().insert(n, c);
    n
}

/// Writes text into a buffer of 256 bytes.
unsafe fn tell(out: *mut c_char, text: &str) {
    let n = text.len().min(255);
    unsafe {
        std::ptr::copy_nonoverlapping(text.as_ptr(), out.cast(), n);
        *out.add(n) = 0;
    }
}

unsafe fn or_tell<T>(result: Answer<T>, bad: T, error: *mut c_char) -> T {
    result.unwrap_or_else(|e| {
        unsafe { tell(error, &e.to_string()) };
        bad
    })
}

unsafe fn key32(p: *const u8) -> [u8; 32] {
    unsafe { *p.cast() }
}

/// An endpoint with this secret key on this relay, or on the nearest of n0's when relay is "". It publishes nothing.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ovis_iroh_bind(key: *const u8, relay: *const c_char, error: *mut c_char) -> i64 {
    let (key, relay) = unsafe { (SecretKey::from_bytes(&key32(key)), CStr::from_ptr(relay).to_string_lossy()) };
    let made = || -> Answer<i64> {
        let mode = match relay.as_ref() {
            "" => RelayMode::Default,
            r => RelayMode::Custom(r.parse::<RelayUrl>()?.into()),
        };
        let builder = Endpoint::builder(presets::Minimal).secret_key(key).alpns(vec![ALPN.to_vec()]).relay_mode(mode);
        let endpoint = RUNTIME.block_on(builder.bind())?;
        let (tx, rx) = mpsc::channel(16);
        let incoming = endpoint.clone();
        RUNTIME.spawn(async move {
            while let Some(i) = incoming.accept().await {
                let tx = tx.clone();
                tokio::spawn(async move {
                    if let Ok(c) = i.await {
                        let _ = tx.send(c).await;
                    }
                });
            }
        });
        let n = LAST.fetch_add(1, Ordering::Relaxed) + 1;
        ENDS.lock().unwrap().insert(n, Arc::new(End { endpoint, arrived: Waiting::new(rx) }));
        Ok(n)
    };
    unsafe { or_tell(made(), 0, error) }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ovis_iroh_id(e: i64, id: *mut u8) {
    if let Ok(e) = end(e) {
        unsafe { std::ptr::copy_nonoverlapping(e.endpoint.id().as_bytes().as_ptr(), id, 32) };
    }
}

/// Waits until the endpoint is on its relay and writes the relay's URL.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ovis_iroh_online(e: i64, relay: *mut c_char, error: *mut c_char) -> c_int {
    let done = end(e).and_then(|e| {
        RUNTIME.block_on(async {
            tokio::select! {
                _ = e.endpoint.online() => {}
                _ = e.endpoint.closed() => return Err("closed".into()),
            }
            e.endpoint.addr().relay_urls().next().map(|r| r.to_string()).ok_or("no relay".into())
        })
    });
    unsafe {
        if let Ok(r) = &done {
            tell(relay, r);
        }
        or_tell(done.map(|_| 1), 0, error)
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ovis_iroh_close(e: i64) {
    if let Some(e) = ENDS.lock().unwrap().remove(&e) {
        RUNTIME.spawn(async move { e.endpoint.close().await });
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ovis_iroh_connect(e: i64, id: *const u8, relay: *const c_char, error: *mut c_char) -> i64 {
    let (id, relay) = unsafe { (key32(id), CStr::from_ptr(relay).to_string_lossy()) };
    let made = || -> Answer<i64> {
        let e = end(e)?;
        let to = EndpointAddr::from_parts(PublicKey::from_bytes(&id)?, [TransportAddr::Relay(relay.parse()?)]);
        RUNTIME.block_on(async {
            tokio::select! {
                c = e.endpoint.connect(to, ALPN) => Ok(keep(c?)),
                _ = e.endpoint.closed() => Err("closed".into()),
            }
        })
    };
    unsafe { or_tell(made(), 0, error) }
}

/// The next connection from a device that has proved its key, or 0 when the endpoint is closed.
#[unsafe(no_mangle)]
pub extern "C" fn ovis_iroh_accept(e: i64) -> i64 {
    let Ok(e) = end(e) else { return 0 };
    RUNTIME.block_on(async { e.arrived.lock().await.recv().await }).map_or(0, keep)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn ovis_iroh_remote(c: i64, id: *mut u8) {
    if let Ok(c) = connection(c) {
        unsafe { std::ptr::copy_nonoverlapping(c.remote_id().as_bytes().as_ptr(), id, 32) };
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn ovis_iroh_drop(c: i64) {
    if let Some(c) = CONNECTIONS.lock().unwrap().remove(&c) {
        c.close(0u32.into(), b"");
    }
}

/// A new stream as a socket, or -1.
#[unsafe(no_mangle)]
pub extern "C" fn ovis_iroh_open(c: i64) -> c_int {
    let Ok(c) = connection(c) else { return -1 };
    RUNTIME.block_on(async { socket(c.open_bi().await.ok()?) }).unwrap_or(-1)
}

/// The next stream the other side opens, or -1 when the connection has ended.
#[unsafe(no_mangle)]
pub extern "C" fn ovis_iroh_next(c: i64) -> c_int {
    let Ok(c) = connection(c) else { return -1 };
    RUNTIME.block_on(async { socket(c.accept_bi().await.ok()?) }).unwrap_or(-1)
}

fn socket((send, recv): (SendStream, RecvStream)) -> Option<c_int> {
    let (mut ours, theirs) = UnixStream::pair().ok()?;
    let fd = theirs.into_std().ok()?.into_raw_fd();
    tokio::spawn(async move { copy_bidirectional(&mut ours, &mut join(recv, send)).await });
    Some(fd)
}

/// Which way the packets go: "" for the relay, else the other side's address. Returns the round trip in ms, or -1.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ovis_iroh_path(c: i64, address: *mut c_char) -> i64 {
    let Ok(c) = connection(c) else { return -1 };
    let paths = c.paths();
    let Some(path) = paths.iter().find(|p| p.is_selected()) else { return -1 };
    let text = match path.remote_addr() {
        TransportAddr::Ip(a) => a.to_string(),
        _ => String::new(),
    };
    unsafe { tell(address, &text) };
    path.rtt().as_millis() as i64
}

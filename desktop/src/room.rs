use crate::settings::Settings;
use serde::Serialize;
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{Ipv4Addr, SocketAddrV4, TcpStream},
    path::Path,
    time::{Duration, Instant},
};
use tauri::webview::Cookie;

pub const OFFLINE: &str = "Your room is offline. Start its Agent Hub server, then try again.";
pub const UNEXPECTED: &str =
    "The service on this port could not be verified as your Agent Hub room.";
pub const LOGIN_REJECTED: &str =
    "The Hub did not accept the connection. Check your room settings and try again.";

pub const MAX_CONNECT_BUDGET: Duration = Duration::from_secs(12);
const PROBE_TIMEOUT: Duration = Duration::from_secs(2);
const LOGIN_TIMEOUT: Duration = Duration::from_secs(4);
const BACKOFF_MS: [u64; 4] = [200, 400, 800, 1500];

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ConnectStatus {
    pub phase: &'static str,
    pub message: String,
    pub attempt: u32,
}

impl ConnectStatus {
    pub fn checking(attempt: u32) -> Self {
        Self {
            phase: "checking",
            message: "Checking local hub...".to_owned(),
            attempt,
        }
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub fn starting(attempt: u32) -> Self {
        Self {
            phase: "starting",
            message: "Starting Agent Hub...".to_owned(),
            attempt,
        }
    }

    pub fn verifying(attempt: u32) -> Self {
        Self {
            phase: "verifying",
            message: "Verifying room...".to_owned(),
            attempt,
        }
    }

    pub fn signing_in(attempt: u32) -> Self {
        Self {
            phase: "signing_in",
            message: "Signing in...".to_owned(),
            attempt,
        }
    }

    pub fn connected(attempt: u32) -> Self {
        Self {
            phase: "connected",
            message: "Opening room...".to_owned(),
            attempt,
        }
    }

    pub fn error(message: impl Into<String>, attempt: u32) -> Self {
        Self {
            phase: "error",
            message: message.into(),
            attempt,
        }
    }
}

pub struct ConnectedRoom {
    pub settings: Settings,
    pub cookie: Option<Cookie<'static>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct ConnectError {
    message: &'static str,
    retryable: bool,
}

impl ConnectError {
    const fn retryable(message: &'static str) -> Self {
        Self {
            message,
            retryable: true,
        }
    }

    const fn fatal(message: &'static str) -> Self {
        Self {
            message,
            retryable: false,
        }
    }
}

struct HealthResponse {
    proof: Option<String>,
}

enum ProbeError {
    ConnectionRefused,
    Retryable(&'static str),
    Fatal(&'static str),
}

pub fn retry_delay(attempt: u32) -> Duration {
    let idx = attempt.saturating_sub(1) as usize;
    let ms = BACKOFF_MS
        .get(idx)
        .copied()
        .unwrap_or(*BACKOFF_MS.last().unwrap_or(&1500));
    Duration::from_millis(ms)
}

pub fn desktop_room_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/?desktop=1")
}

/// Connects to the configured local Agent Hub room using an exponential backoff loop
/// (`200ms -> 400ms -> 800ms -> 1500ms`, up to ~12s total), reloading `Settings::load`
/// on every attempt and emitting live `ConnectStatus` updates.
pub fn connect_with_retry<F>(
    config_dir: &Path,
    sandbox: bool,
    on_status: F,
) -> Result<ConnectedRoom, &'static str>
where
    F: FnMut(ConnectStatus),
{
    connect_with_retry_budget(config_dir, sandbox, MAX_CONNECT_BUDGET, on_status)
}

fn connect_with_retry_budget<F>(
    config_dir: &Path,
    sandbox: bool,
    budget: Duration,
    mut on_status: F,
) -> Result<ConnectedRoom, &'static str>
where
    F: FnMut(ConnectStatus),
{
    let started = Instant::now();
    let mut attempt: u32 = 1;
    loop {
        let settings = match Settings::load(config_dir, sandbox) {
            Ok(s) => s,
            Err(message) => {
                // Retry once briefly in case connection.json is mid-write, then surface cleanly.
                let delay = retry_delay(attempt);
                if attempt == 1 && started.elapsed() + delay <= budget {
                    std::thread::sleep(delay);
                    attempt += 1;
                    continue;
                }
                on_status(ConnectStatus::error(message, attempt));
                return Err(message);
            }
        };

        match connect_once(&settings, attempt, &mut on_status) {
            Ok(room) => {
                on_status(ConnectStatus::connected(attempt));
                return Ok(room);
            }
            Err(err) => {
                let delay = retry_delay(attempt);
                if !err.retryable || started.elapsed() + delay > budget {
                    on_status(ConnectStatus::error(err.message, attempt));
                    return Err(err.message);
                }
                std::thread::sleep(delay);
                attempt += 1;
            }
        }
    }
}

fn connect_once<F>(
    settings: &Settings,
    attempt: u32,
    on_status: &mut F,
) -> Result<ConnectedRoom, ConnectError>
where
    F: FnMut(ConnectStatus),
{
    on_status(ConnectStatus::checking(attempt));

    if let Some(root) = &settings.directory {
        let nonce = generate_nonce_hex().map_err(ConnectError::fatal)?;
        let health = match probe_health(settings.port, Some(&nonce)) {
            Ok(h) => h,
            Err(ProbeError::ConnectionRefused) => {
                #[cfg(windows)]
                {
                    on_status(ConnectStatus::starting(attempt));
                    match room_script(include_str!("start-room.ps1"), root, settings.port, 0) {
                        Some(0) => probe_health(settings.port, Some(&nonce))
                            .map_err(probe_to_connect_error)?,
                        Some(2) => {
                            return Err(ConnectError::fatal(
                                "The configured directory is missing its existing room or sign-in file. Check the room directory and try again.",
                            ));
                        }
                        Some(4) => {
                            return Err(ConnectError::fatal(
                                "Node.js is required to start this room. Install Node.js or start the room on this PC, then try again.",
                            ));
                        }
                        Some(5) => {
                            return Err(ConnectError::retryable(
                                "This room already has a server process. Check its port in connection.json and try again.",
                            ));
                        }
                        _ => {
                            return Err(ConnectError::retryable(
                                "Your room could not start. Check the room settings and try again.",
                            ));
                        }
                    }
                }
                #[cfg(not(windows))]
                {
                    return Err(ConnectError::retryable(OFFLINE));
                }
            }
            Err(other) => return Err(probe_to_connect_error(other)),
        };

        on_status(ConnectStatus::verifying(attempt));
        let token_raw = fs::read_to_string(root.join("data/secret.token"))
            .map_err(|_| ConnectError::fatal("Could not read the room's local sign-in file."))?;
        let token = token_raw.trim();
        if token.is_empty() {
            return Err(ConnectError::fatal(
                "Could not read the room's local sign-in file.",
            ));
        }

        let verified_socket: Option<TcpStream> = match health.proof.as_deref() {
            Some(proof) => {
                // v3.0.0+ cryptographic HMAC-SHA256 proof (~5ms, zero PowerShell).
                // Never fall back to legacy PID scripts if a server returned an invalid proof.
                if !verify_health_proof(token, &nonce, proof) {
                    return Err(ConnectError::fatal(UNEXPECTED));
                }
                None
            }
            None => {
                // Backwards compatibility for <3.0.0 servers without `/health?nonce=` proof.
                #[cfg(windows)]
                {
                    let socket = dial_loopback(settings.port, LOGIN_TIMEOUT)
                        .map_err(|_| ConnectError::retryable(OFFLINE))?;
                    let client_port = socket
                        .local_addr()
                        .map_err(|_| ConnectError::retryable(UNEXPECTED))?
                        .port();
                    verify_windows_owner(root, settings.port, client_port)
                        .map_err(ConnectError::retryable)?;
                    Some(socket)
                }
                #[cfg(not(windows))]
                {
                    None
                }
            }
        };

        on_status(ConnectStatus::signing_in(attempt));
        let socket = match verified_socket {
            Some(s) => s,
            None => dial_loopback(settings.port, LOGIN_TIMEOUT)
                .map_err(|_| ConnectError::retryable(OFFLINE))?,
        };
        let cookie = login_with_token(socket, settings.port, token)?;
        return Ok(ConnectedRoom {
            settings: settings.clone(),
            cookie: Some(cookie),
        });
    }

    // Remote/manual local hub without configured directory: verify `/health` only.
    probe_health(settings.port, None).map_err(probe_to_connect_error)?;
    Ok(ConnectedRoom {
        settings: settings.clone(),
        cookie: None,
    })
}

fn probe_to_connect_error(err: ProbeError) -> ConnectError {
    match err {
        ProbeError::ConnectionRefused => ConnectError::retryable(OFFLINE),
        ProbeError::Retryable(msg) => ConnectError::retryable(msg),
        ProbeError::Fatal(msg) => ConnectError::fatal(msg),
    }
}

fn dial_loopback(port: u16, timeout: Duration) -> std::io::Result<TcpStream> {
    let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, port);
    let socket = TcpStream::connect_timeout(&address.into(), timeout)?;
    socket.set_read_timeout(Some(timeout))?;
    socket.set_write_timeout(Some(timeout))?;
    Ok(socket)
}

fn probe_health(port: u16, nonce: Option<&str>) -> Result<HealthResponse, ProbeError> {
    let mut socket = match dial_loopback(port, PROBE_TIMEOUT) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::ConnectionRefused => {
            return Err(ProbeError::ConnectionRefused);
        }
        Err(_) => return Err(ProbeError::Retryable(OFFLINE)),
    };
    let path = match nonce {
        Some(n) => format!("/health?nonce={n}"),
        None => "/health".to_owned(),
    };
    let request = format!(
        "GET {path} HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    socket
        .write_all(request.as_bytes())
        .map_err(|_| ProbeError::Retryable(OFFLINE))?;

    let (status_code, raw) = read_http_response(socket).map_err(|_| ProbeError::Retryable(OFFLINE))?;
    if status_code == 502 || status_code == 503 || status_code == 504 {
        return Err(ProbeError::Retryable(OFFLINE));
    }
    if status_code != 200 {
        return Err(ProbeError::Fatal(UNEXPECTED));
    }
    let (_, body) = raw
        .split_once("\r\n\r\n")
        .ok_or(ProbeError::Retryable(UNEXPECTED))?;
    let health: serde_json::Value =
        serde_json::from_str(body).map_err(|_| ProbeError::Retryable(UNEXPECTED))?;
    if health["service"] != "agent-hub" || health["ok"] != true {
        return Err(ProbeError::Fatal(UNEXPECTED));
    }
    let proof = health
        .get("proof")
        .and_then(|v| v.as_str())
        .map(str::to_owned);
    Ok(HealthResponse { proof })
}

fn login_with_token(
    mut socket: TcpStream,
    port: u16,
    token: &str,
) -> Result<Cookie<'static>, ConnectError> {
    let body = serde_json::json!({ "token": token }).to_string();
    let request = format!(
        "POST /api/auth/login HTTP/1.0\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    socket
        .write_all(request.as_bytes())
        .map_err(|_| ConnectError::retryable(OFFLINE))?;

    let (status_code, raw) =
        read_http_response(socket).map_err(|_| ConnectError::retryable(OFFLINE))?;
    if status_code == 502 || status_code == 503 || status_code == 504 {
        return Err(ConnectError::retryable(OFFLINE));
    }
    if status_code != 200 {
        return Err(ConnectError::fatal(LOGIN_REJECTED));
    }
    session_cookie(&raw).map_err(ConnectError::fatal)
}

fn read_http_response(socket: TcpStream) -> std::io::Result<(u16, String)> {
    let mut reader = BufReader::new(socket).take(32 * 1024);
    let mut status_line = String::new();
    reader.read_line(&mut status_line)?;
    let status_code = status_line
        .split_ascii_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::InvalidData, "invalid HTTP status"))?;
    let mut rest = String::new();
    reader.read_to_string(&mut rest)?;
    Ok((status_code, rest))
}

fn session_cookie(response: &str) -> Result<Cookie<'static>, &'static str> {
    let (headers, _) = response.split_once("\r\n\r\n").ok_or(UNEXPECTED)?;
    let (name, value) = headers
        .lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(key, _)| key.eq_ignore_ascii_case("set-cookie"))
        .and_then(|(_, v)| v.trim().split(';').next()?.split_once('='))
        .ok_or(UNEXPECTED)?;
    let hex = |s: &str| s.bytes().all(|c| c.is_ascii_hexdigit());
    if !(name == "ahub_session"
        || name
            .strip_prefix("ahub_session_")
            .is_some_and(|s| s.len() == 20 && hex(s)))
        || value.len() != 64
        || !hex(value)
    {
        return Err(UNEXPECTED);
    }
    Ok(Cookie::build((name.to_owned(), value.to_owned()))
        .domain("127.0.0.1")
        .path("/")
        .http_only(true)
        .same_site(tauri::webview::cookie::SameSite::Strict)
        .build())
}

// ---------------------------------------------------------------------------
// Zero-dependency FIPS 180-4 SHA-256 + RFC 2104 HMAC-SHA256 + OS CSPRNG nonce
// ---------------------------------------------------------------------------

const SHA256_K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

const SHA256_H0: [u32; 8] = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
];

/// FIPS 180-4 SHA-256 digest.
pub fn sha256(data: &[u8]) -> [u8; 32] {
    let mut state = SHA256_H0;
    let bit_len = (data.len() as u64).wrapping_mul(8);

    let (full_chunks, rem) = data.as_chunks::<64>();
    for chunk in full_chunks {
        sha256_compress(&mut state, chunk);
    }

    let mut tail = [0u8; 128];
    tail[..rem.len()].copy_from_slice(rem);
    tail[rem.len()] = 0x80;
    let pad_blocks = if rem.len() < 56 { 1 } else { 2 };
    let len_offset = pad_blocks * 64 - 8;
    tail[len_offset..len_offset + 8].copy_from_slice(&bit_len.to_be_bytes());
    let (tail_blocks, _) = tail[..pad_blocks * 64].as_chunks::<64>();
    for block in tail_blocks {
        sha256_compress(&mut state, block);
    }

    let mut digest = [0u8; 32];
    for (i, word) in state.iter().enumerate() {
        digest[i * 4..i * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    digest
}

fn sha256_compress(state: &mut [u32; 8], block: &[u8; 64]) {
    let mut w = [0u32; 64];
    let (words, _) = block.as_chunks::<4>();
    for (i, &chunk) in words.iter().enumerate() {
        w[i] = u32::from_be_bytes(chunk);
    }
    for i in 16..64 {
        let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
        let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16]
            .wrapping_add(s0)
            .wrapping_add(w[i - 7])
            .wrapping_add(s1);
    }

    let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut h] = *state;
    for i in 0..64 {
        let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
        let ch = (e & f) ^ ((!e) & g);
        let temp1 = h
            .wrapping_add(s1)
            .wrapping_add(ch)
            .wrapping_add(SHA256_K[i])
            .wrapping_add(w[i]);
        let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
        let maj = (a & b) ^ (a & c) ^ (b & c);
        let temp2 = s0.wrapping_add(maj);

        h = g;
        g = f;
        f = e;
        e = d.wrapping_add(temp1);
        d = c;
        c = b;
        b = a;
        a = temp1.wrapping_add(temp2);
    }

    state[0] = state[0].wrapping_add(a);
    state[1] = state[1].wrapping_add(b);
    state[2] = state[2].wrapping_add(c);
    state[3] = state[3].wrapping_add(d);
    state[4] = state[4].wrapping_add(e);
    state[5] = state[5].wrapping_add(f);
    state[6] = state[6].wrapping_add(g);
    state[7] = state[7].wrapping_add(h);
}

/// RFC 2104 HMAC-SHA256 returning raw 32-byte MAC.
pub fn hmac_sha256(key: &[u8], msg: &[u8]) -> [u8; 32] {
    let mut key_block = [0u8; 64];
    if key.len() > 64 {
        let hashed = sha256(key);
        key_block[..32].copy_from_slice(&hashed);
    } else {
        key_block[..key.len()].copy_from_slice(key);
    }

    let mut inner = Vec::with_capacity(64 + msg.len());
    for byte in key_block {
        inner.push(byte ^ 0x36);
    }
    inner.extend_from_slice(msg);
    let inner_hash = sha256(&inner);

    let mut outer = [0u8; 96];
    for (i, byte) in key_block.iter().enumerate() {
        outer[i] = byte ^ 0x5c;
    }
    outer[64..].copy_from_slice(&inner_hash);
    sha256(&outer)
}

/// RFC 2104 HMAC-SHA256 encoded as 64 lowercase hexadecimal characters.
pub fn hmac_sha256_hex(key: &[u8], msg: &[u8]) -> String {
    hex_encode(&hmac_sha256(key, msg))
}

pub fn verify_health_proof(secret_token: &str, nonce: &str, proof: &str) -> bool {
    let trimmed = proof.trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let expected = hmac_sha256_hex(secret_token.trim().as_bytes(), nonce.as_bytes());
    let normalized = trimmed.to_ascii_lowercase();
    constant_time_eq(normalized.as_bytes(), expected.as_bytes())
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

pub fn generate_nonce_hex() -> Result<String, &'static str> {
    let mut buf = [0u8; 16];
    fill_os_random(&mut buf)?;
    Ok(hex_encode(&buf))
}

#[cfg(windows)]
fn fill_os_random(buf: &mut [u8]) -> Result<(), &'static str> {
    const BCRYPT_USE_SYSTEM_PREFERRED_RNG: u32 = 0x0000_0002;
    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptGenRandom(
            algorithm: *mut core::ffi::c_void,
            buffer: *mut u8,
            buffer_len: u32,
            flags: u32,
        ) -> i32;
    }
    let status = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            buf.as_mut_ptr(),
            buf.len() as u32,
            BCRYPT_USE_SYSTEM_PREFERRED_RNG,
        )
    };
    if status >= 0 {
        Ok(())
    } else {
        Err("Could not generate a secure room verification challenge.")
    }
}

#[cfg(unix)]
fn fill_os_random(buf: &mut [u8]) -> Result<(), &'static str> {
    let mut file = fs::File::open("/dev/urandom")
        .map_err(|_| "Could not generate a secure room verification challenge.")?;
    file.read_exact(buf)
        .map_err(|_| "Could not generate a secure room verification challenge.")
}

#[cfg(windows)]
fn verify_windows_owner(root: &Path, port: u16, client_port: u16) -> Result<(), &'static str> {
    if room_script(include_str!("verify-owner.ps1"), root, port, client_port) == Some(0) {
        Ok(())
    } else {
        Err(UNEXPECTED)
    }
}

#[cfg(windows)]
fn room_script(script: &str, root: &Path, port: u16, client_port: u16) -> Option<i32> {
    use std::{
        os::windows::process::CommandExt,
        path::PathBuf,
        process::{Command, Stdio},
    };
    let shell = PathBuf::from(std::env::var_os("SystemRoot")?)
        .join("System32/WindowsPowerShell/v1.0/powershell.exe");
    Command::new(shell)
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            script,
        ])
        .env("AH_DESKTOP_ROOM", root)
        .env("AH_DESKTOP_PORT", port.to_string())
        .env("AH_DESKTOP_CLIENT", client_port.to_string())
        .creation_flags(0x0800_0000)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .ok()?
        .code()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    };

    #[test]
    fn sha256_matches_nist_fips_180_4_vectors() {
        assert_eq!(
            hex_encode(&sha256(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            hex_encode(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            hex_encode(&sha256(
                b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"
            )),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
    }

    #[test]
    fn hmac_sha256_matches_rfc_4231_test_vectors() {
        // Test Case 1
        let key1 = [0x0bu8; 20];
        assert_eq!(
            hmac_sha256_hex(&key1, b"Hi There"),
            "b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7"
        );

        // Test Case 2
        assert_eq!(
            hmac_sha256_hex(b"Jefe", b"what do ya want for nothing?"),
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843"
        );

        // Test Case 3
        let key3 = [0xaau8; 20];
        let data3 = [0xddu8; 50];
        assert_eq!(
            hmac_sha256_hex(&key3, &data3),
            "773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe"
        );

        // Test Case 4
        let key4: Vec<u8> = (0x01u8..=0x19u8).collect();
        let data4 = [0xcdu8; 50];
        assert_eq!(
            hmac_sha256_hex(&key4, &data4),
            "82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b"
        );

        // Test Case 6 (key longer than 64-byte block size)
        let key6 = [0xaau8; 131];
        assert_eq!(
            hmac_sha256_hex(
                &key6,
                b"Test Using Larger Than Block-Size Key - Hash Key First"
            ),
            "60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54"
        );

        // Test Case 7 (key > 64 bytes and message > 64 bytes)
        let key7 = [0xaau8; 131];
        assert_eq!(
            hmac_sha256_hex(
                &key7,
                b"This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm."
            ),
            "9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2"
        );
    }

    #[test]
    fn generates_distinct_32_char_hex_nonces() {
        let a = generate_nonce_hex().unwrap();
        let b = generate_nonce_hex().unwrap();
        assert_eq!(a.len(), 32);
        assert_eq!(b.len(), 32);
        assert!(a.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')));
        assert_ne!(a, b);
    }

    #[test]
    fn verifies_valid_and_rejects_forged_health_proofs() {
        let token = "ahub_test_secret_token_0123456789abcdef\n";
        let nonce = "0123456789abcdef0123456789abcdef";
        let valid = hmac_sha256_hex(token.trim().as_bytes(), nonce.as_bytes());
        assert!(verify_health_proof(token, nonce, &valid));
        assert!(verify_health_proof(token, nonce, &valid.to_ascii_uppercase()));
        assert!(!verify_health_proof(token, "fedcba9876543210fedcba9876543210", &valid));
        assert!(!verify_health_proof("wrong_token", nonce, &valid));
        assert!(!verify_health_proof(token, nonce, "not-hex"));
        assert!(!verify_health_proof(token, nonce, ""));
    }

    #[test]
    fn accepts_both_room_cookie_formats_but_rejects_unrelated_credentials() {
        let value = "a".repeat(64);
        for name in ["ahub_session", "ahub_session_0123456789abcdef0123"] {
            let response = format!("Set-Cookie: {name}={value}; HttpOnly; Path=/\r\n\r\n");
            let cookie = session_cookie(&response).unwrap();
            assert_eq!(cookie.name(), name);
            assert_eq!(cookie.http_only(), Some(true));
            assert_eq!(cookie.domain(), Some("127.0.0.1"));
        }
        assert!(session_cookie(&format!("Set-Cookie: other={value}\r\n\r\n")).is_err());
        assert!(session_cookie("Set-Cookie: ahub_session=invalid\r\n\r\n").is_err());
        assert!(session_cookie(&format!(
            "Header: value\r\n\r\nSet-Cookie: ahub_session={value}"
        ))
        .is_err());
    }

    #[test]
    fn backoff_schedule_matches_expected_curve() {
        assert_eq!(retry_delay(1), Duration::from_millis(200));
        assert_eq!(retry_delay(2), Duration::from_millis(400));
        assert_eq!(retry_delay(3), Duration::from_millis(800));
        assert_eq!(retry_delay(4), Duration::from_millis(1500));
        assert_eq!(retry_delay(7), Duration::from_millis(1500));
    }

    fn read_mock_request(stream: &mut TcpStream) -> String {
        let mut buf = [0u8; 4096];
        let mut req = Vec::new();
        let _ = stream.set_read_timeout(Some(Duration::from_secs(2)));
        loop {
            match stream.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    req.extend_from_slice(&buf[..n]);
                    if let Some(pos) = req.windows(4).position(|w| w == b"\r\n\r\n") {
                        let header_str = String::from_utf8_lossy(&req[..pos]);
                        let content_len = header_str
                            .lines()
                            .filter_map(|l| l.split_once(':'))
                            .find(|(k, _)| k.eq_ignore_ascii_case("content-length"))
                            .and_then(|(_, v)| v.trim().parse::<usize>().ok())
                            .unwrap_or(0);
                        if req.len() >= pos + 4 + content_len {
                            break;
                        }
                    }
                }
                Err(_) => break,
            }
        }
        String::from_utf8_lossy(&req).into_owned()
    }

    #[test]
    fn connects_via_5ms_hmac_proof_and_retries_transient_503() {
        let room_dir = tempfile::tempdir().unwrap();
        let config_dir = tempfile::tempdir().unwrap();
        let token = "ahub_v3_test_token_abcdef0123456789";
        fs::create_dir_all(room_dir.path().join("data")).unwrap();
        fs::write(room_dir.path().join("data/secret.token"), format!("{token}\n")).unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let settings = Settings {
            port,
            directory: Some(room_dir.path().to_path_buf()),
            close_to_tray: true,
        };
        settings.save(config_dir.path(), false).unwrap();

        let health_hits = Arc::new(AtomicUsize::new(0));
        let health_hits_srv = health_hits.clone();
        let token_srv = token.to_owned();
        let session_val = "b".repeat(64);
        let session_srv = session_val.clone();

        let server = std::thread::spawn(move || {
            for _ in 0..3 {
                let (mut stream, _) = listener.accept().unwrap();
                let req = read_mock_request(&mut stream);
                let first_line = req.lines().next().unwrap_or("");
                if first_line.starts_with("GET /health?nonce=") {
                    let hit = health_hits_srv.fetch_add(1, Ordering::SeqCst);
                    if hit == 0 {
                        // First probe simulates transient 503 during boot.
                        let resp = "HTTP/1.0 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n";
                        let _ = stream.write_all(resp.as_bytes());
                        let _ = stream.flush();
                        continue;
                    }
                    let nonce = first_line
                        .split_ascii_whitespace()
                        .nth(1)
                        .and_then(|p| p.strip_prefix("/health?nonce="))
                        .unwrap();
                    let proof = hmac_sha256_hex(token_srv.as_bytes(), nonce.as_bytes());
                    let body = serde_json::json!({
                        "ok": true,
                        "service": "agent-hub",
                        "version": "3.0.0",
                        "proof": proof
                    })
                    .to_string();
                    let resp = format!(
                        "HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                } else if first_line.starts_with("POST /api/auth/login") {
                    let resp = format!(
                        "HTTP/1.0 200 OK\r\nSet-Cookie: ahub_session={session_srv}; HttpOnly; Path=/\r\nContent-Length: 11\r\n\r\n{{\"ok\":true}}"
                    );
                    let _ = stream.write_all(resp.as_bytes());
                    let _ = stream.flush();
                }
            }
        });

        let mut statuses = Vec::new();
        let connected = connect_with_retry_budget(
            config_dir.path(),
            false,
            Duration::from_secs(3),
            |s| statuses.push(s),
        )
        .unwrap();
        server.join().unwrap();

        assert_eq!(health_hits.load(Ordering::SeqCst), 2);
        assert_eq!(connected.settings.port, port);
        assert_eq!(
            connected.cookie.as_ref().map(|c| c.value()),
            Some(session_val.as_str())
        );
        let phases: Vec<&str> = statuses.iter().map(|s| s.phase).collect();
        assert_eq!(
            phases,
            vec!["checking", "checking", "verifying", "signing_in", "connected"]
        );
    }

    #[test]
    fn rejects_invalid_hmac_proof_without_fallback() {
        let room_dir = tempfile::tempdir().unwrap();
        let config_dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(room_dir.path().join("data")).unwrap();
        fs::write(room_dir.path().join("data/secret.token"), "expected_token").unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        Settings {
            port,
            directory: Some(room_dir.path().to_path_buf()),
            close_to_tray: true,
        }
        .save(config_dir.path(), false)
        .unwrap();

        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = read_mock_request(&mut stream);
            let forged = "0".repeat(64);
            let body = serde_json::json!({
                "ok": true,
                "service": "agent-hub",
                "proof": forged
            })
            .to_string();
            let resp = format!(
                "HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        });

        let err = connect_with_retry_budget(config_dir.path(), false, Duration::from_secs(2), |_| {})
            .err()
            .unwrap();
        server.join().unwrap();
        assert_eq!(err, UNEXPECTED);
    }

    #[test]
    fn reloads_settings_on_retry_attempts() {
        let config_dir = tempfile::tempdir().unwrap();
        let dead_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let dead_port = dead_listener.local_addr().unwrap().port();
        drop(dead_listener);

        let live_listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let live_port = live_listener.local_addr().unwrap().port();

        Settings {
            port: dead_port,
            directory: None,
            close_to_tray: true,
        }
        .save(config_dir.path(), false)
        .unwrap();

        let server = std::thread::spawn(move || {
            let (mut stream, _) = live_listener.accept().unwrap();
            let _ = read_mock_request(&mut stream);
            let body = serde_json::json!({
                "ok": true,
                "service": "agent-hub",
                "version": "3.0.0"
            })
            .to_string();
            let resp = format!(
                "HTTP/1.0 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        });

        let cfg_for_cb = config_dir.path().to_path_buf();
        let connected = connect_with_retry_budget(
            config_dir.path(),
            false,
            Duration::from_secs(3),
            move |status| {
                if status.attempt == 1 && status.phase == "checking" {
                    // Simulate settings updating before the retry attempt fires.
                    let _ = Settings {
                        port: live_port,
                        directory: None,
                        close_to_tray: false,
                    }
                    .save(&cfg_for_cb, false);
                }
            },
        )
        .unwrap();
        server.join().unwrap();

        assert_eq!(connected.settings.port, live_port);
        assert!(!connected.settings.close_to_tray);
        assert!(connected.cookie.is_none());
    }
}

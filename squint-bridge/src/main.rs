//! Native messaging host squint_bridge: Firefox starts it when the Squint extension loads and it lives until Firefox
//! closes. It relays Squint's level (the reduction, 100 - ceiling %; 0 = off) between the extension (stdin/stdout,
//! 4-byte length + JSON {"level":n}) and the plugin (lines on \\.\pipe\squint): the host sends "<level>" on connect
//! and on every change, the plugin sends "s <level>". Everything waits on events; nothing polls.
#![windows_subsystem = "windows"] // no console window; Firefox still hands over the stdio pipes

use std::process::exit;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::windows::named_pipe::{ClientOptions, NamedPipeServer, ServerOptions};
use tokio::sync::{mpsc, watch};

const PLUGIN_PIPE: &str = r"\\.\pipe\com.xenside.brightness";

/// `{"level":55}` -> 55, rounded like the extension's Math.round.
fn parse_level(msg: &[u8]) -> Option<i64> {
    let s = std::str::from_utf8(msg).ok()?;
    let rest = s[s.find("\"level\"")? + 7..].trim_start().strip_prefix(':')?.trim_start();
    let end = rest.find(|c: char| !(c.is_ascii_digit() || "+-.eE".contains(c))).unwrap_or(rest.len());
    let v: f64 = rest[..end].parse().ok()?;
    v.is_finite().then(|| v.round() as i64)
}

/// Newest "s <n>" among the complete lines in `buf`; the lines are drained, a partial one stays.
fn take_newest(buf: &mut Vec<u8>) -> Option<f64> {
    let mut last = None;
    while let Some(i) = buf.iter().position(|&b| b == b'\n') {
        let line: Vec<u8> = buf.drain(..=i).collect();
        let mut it = std::str::from_utf8(&line).unwrap_or("").split_whitespace();
        if let (Some("s"), Some(n)) = (it.next(), it.next()) {
            if let Ok(v) = n.parse::<f64>() {
                last = v.is_finite().then_some(v).or(last);
            }
        }
    }
    last
}

async fn client(pipe: NamedPipeServer, mut level: watch::Receiver<Option<i64>>, out: mpsc::UnboundedSender<f64>) {
    let (mut rd, mut wr) = tokio::io::split(pipe);
    let writer = async move {
        loop {
            let cur = *level.borrow_and_update(); // the current level on connect, then every change
            if let Some(l) = cur {
                if wr.write_all(format!("{l}\n").as_bytes()).await.is_err() {
                    return;
                }
            }
            if level.changed().await.is_err() {
                return;
            }
        }
    };
    let reader = async move {
        let (mut buf, mut chunk) = (Vec::new(), [0u8; 256]);
        loop {
            match rd.read(&mut chunk).await {
                Ok(0) | Err(_) => return,
                Ok(n) => buf.extend_from_slice(&chunk[..n]),
            }
            // a drag sends a burst: only the newest value goes to every tab
            if let Some(v) = take_newest(&mut buf) {
                let _ = out.send(v);
            }
            if buf.len() > 64 {
                return;
            }
        }
    };
    tokio::select! { _ = writer => {}, _ = reader => {} }
}

#[tokio::main(flavor = "current_thread")]
async fn main() {
    // override: test.js runs beside Firefox's host
    let pipe = std::env::var("SQUINT_PIPE").unwrap_or_else(|_| r"\\.\pipe\squint".into());
    // a second Firefox profile's host finds the pipe taken: the first one keeps the deck
    let mut server = ServerOptions::new().first_pipe_instance(true).create(&pipe).unwrap_or_else(|_| exit(1));

    let (level_tx, level_rx) = watch::channel(None);
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<f64>();

    tokio::spawn(async move {
        let mut stdin = tokio::io::stdin();
        let mut head = [0u8; 4];
        loop {
            if stdin.read_exact(&mut head).await.is_err() {
                exit(0); // Firefox closed the port
            }
            let mut msg = vec![0u8; u32::from_le_bytes(head) as usize];
            if stdin.read_exact(&mut msg).await.is_err() {
                exit(0);
            }
            if let Some(l) = parse_level(&msg) {
                level_tx.send_replace(Some(l));
            }
        }
    });

    tokio::spawn(async move {
        let mut stdout = tokio::io::stdout();
        while let Some(v) = out_rx.recv().await {
            let body = format!("{{\"level\":{v}}}");
            let mut frame = (body.len() as u32).to_le_bytes().to_vec();
            frame.extend_from_slice(body.as_bytes());
            if stdout.write_all(&frame).await.is_err() || stdout.flush().await.is_err() {
                exit(0);
            }
        }
    });

    // tell a plugin that is already running to connect (it also connects when its keys appear)
    if let Ok(mut p) = ClientOptions::new().open(PLUGIN_PIPE) {
        let _ = p.write_all(b"squint\n").await;
    }

    loop {
        if server.connect().await.is_err() {
            server = ServerOptions::new().create(&pipe).unwrap_or_else(|_| exit(1));
            continue;
        }
        let next = ServerOptions::new().create(&pipe).unwrap_or_else(|_| exit(1));
        tokio::spawn(client(std::mem::replace(&mut server, next), level_rx.clone(), out_tx.clone()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses() {
        assert_eq!(parse_level(br#"{"level":55}"#), Some(55));
        assert_eq!(parse_level(br#"{ "level" : 54.6 }"#), Some(55));
        assert_eq!(parse_level(br#"{"level":null}"#), None);
        assert_eq!(parse_level(b"junk"), None);
        let mut b = b"s 10\ns 20\ns x\ns 3".to_vec();
        assert_eq!(take_newest(&mut b), Some(20.0));
        assert_eq!(b, b"s 3");
        let mut b = b"squint\n".to_vec();
        assert_eq!(take_newest(&mut b), None);
    }
}

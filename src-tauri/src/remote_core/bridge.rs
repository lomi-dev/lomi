//! The one call boundary of `lomi-remote-core` (`bridge::call`), as the web worker and the
//! mobile modules use it: JSON args, raw payload, a status byte, and for link and tunnel
//! operations a record list. Handles live in the core's process-wide registry.

use lomi_remote_core::bridge;
use lomi_remote_core::link::Now;
use serde_json::{json, Value};

/// A core error: its `code`.
pub type Fail = String;

/// One record of a link or tunnel result (`tag u8 | len u32 BE | body`).
#[derive(Debug, PartialEq)]
pub enum Rec {
    Connect,
    Send(Vec<u8>),
    Close,
    /// Link or tunnel event (JSON with a `type`; tunnel events also carry `tunnel`).
    Event(Value),
    /// Tag 7: framed bytes a direct tunnel wants on its TCP socket, in this order.
    Direct {
        tunnel: u32,
        bytes: Vec<u8>,
    },
    /// One complete logical message of a tunnel stream.
    Message {
        tunnel: u32,
        stream: u32,
        bytes: Vec<u8>,
    },
}

pub fn call(handle: u32, op: &str, args: &Value, payload: &[u8]) -> Result<Vec<u8>, Fail> {
    let args = serde_json::to_vec(args).map_err(|_| "badArgs".to_owned())?;
    let mut out = bridge::call(handle, op, &args, payload);
    match out.first().copied() {
        Some(0) => {
            out.remove(0);
            Ok(out)
        }
        Some(_) => Err(serde_json::from_slice::<Value>(&out[1..])
            .ok()
            .and_then(|v| v["code"].as_str().map(str::to_owned))
            .unwrap_or_else(|| "failed".to_owned())),
        None => Err("failed".to_owned()),
    }
}

pub fn json_call(handle: u32, op: &str, args: &Value, payload: &[u8]) -> Result<Value, Fail> {
    let bytes = call(handle, op, args, payload)?;
    if bytes.is_empty() {
        return Ok(Value::Null);
    }
    serde_json::from_slice(&bytes).map_err(|_| "failed".to_owned())
}

/// A handle-creating operation (`link.new`, `directory.new`, `tunnel.new`, ...).
pub fn new_handle(op: &str, args: &Value, payload: &[u8]) -> Result<u32, Fail> {
    json_call(0, op, args, payload)?["handle"]
        .as_u64()
        .and_then(|h| u32::try_from(h).ok())
        .ok_or_else(|| "failed".to_owned())
}

pub fn free(handle: u32) {
    if handle != 0 {
        bridge::free(handle);
    }
}

/// `args` plus the platform clock every timed operation takes.
pub fn timed(mut args: Value, now: Now) -> Value {
    args["monoMs"] = json!(now.mono_ms);
    args["wallMs"] = json!(now.wall_ms);
    args
}

/// `tag u8 | len u32 BE | body` records, unnamed (the tags mean other things in `device.create`).
pub fn raw_records(mut data: &[u8]) -> Vec<(u8, &[u8])> {
    let mut out = Vec::new();
    while data.len() >= 5 {
        let len = u32::from_be_bytes([data[1], data[2], data[3], data[4]]) as usize;
        let Some(body) = data.get(5..5 + len) else {
            break;
        };
        out.push((data[0], body));
        data = &data[5 + len..];
    }
    out
}

pub fn records(data: &[u8]) -> Vec<Rec> {
    let mut out = Vec::new();
    for (tag, body) in raw_records(data) {
        match tag {
            1 => out.push(Rec::Connect),
            2 => out.push(Rec::Send(body.to_vec())),
            3 => out.push(Rec::Close),
            4 => {
                if let Ok(v) = serde_json::from_slice(body) {
                    out.push(Rec::Event(v));
                }
            }
            5 if body.len() >= 8 => out.push(Rec::Message {
                tunnel: u32::from_be_bytes([body[0], body[1], body[2], body[3]]),
                stream: u32::from_be_bytes([body[4], body[5], body[6], body[7]]),
                bytes: body[8..].to_vec(),
            }),
            7 if body.len() >= 4 => out.push(Rec::Direct {
                tunnel: u32::from_be_bytes([body[0], body[1], body[2], body[3]]),
                bytes: body[4..].to_vec(),
            }),
            _ => {}
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(tag: u8, body: &[u8]) -> Vec<u8> {
        let mut v = vec![tag];
        v.extend((body.len() as u32).to_be_bytes());
        v.extend(body);
        v
    }

    #[test]
    fn records_parse_every_tag_and_stop_at_an_overrun() {
        let mut data = rec(1, b"");
        data.extend(rec(2, b"ab"));
        data.extend(rec(4, br#"{"type":"x"}"#));
        let mut msg = 7u32.to_be_bytes().to_vec();
        msg.extend(9u32.to_be_bytes());
        msg.extend(b"hi");
        data.extend(rec(5, &msg));
        data.extend(rec(3, b""));
        let mut direct = 5u32.to_be_bytes().to_vec();
        direct.extend(b"\0\0\0\x02ab");
        data.extend(rec(7, &direct));
        data.extend([2, 0, 0, 0, 9, 1]); // truncated: ignored
        assert_eq!(
            records(&data),
            vec![
                Rec::Connect,
                Rec::Send(b"ab".to_vec()),
                Rec::Event(json!({"type": "x"})),
                Rec::Message {
                    tunnel: 7,
                    stream: 9,
                    bytes: b"hi".to_vec()
                },
                Rec::Close,
                Rec::Direct {
                    tunnel: 5,
                    bytes: b"\0\0\0\x02ab".to_vec()
                },
            ]
        );
    }

    #[test]
    fn errors_carry_the_core_code() {
        assert_eq!(
            json_call(0, "nope.nope", &json!({}), &[]),
            Err("unknownOp".to_owned())
        );
        assert_eq!(
            call(99_999, "link.isReady", &json!({}), &[]),
            Err("badHandle".to_owned())
        );
    }
}

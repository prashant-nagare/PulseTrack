use crate::analytics::{compute_dashboard, preview_profile};
use crate::crypto::{
    decrypt_envelope, encrypt_envelope, sign_session_token, verify_password, verify_session_token,
};
use crate::models::{validate_log_entry, validate_profile, LogEntry, Profile};
use crate::storage::{delete_log, logs_to_csv, parse_ndjson, serialize_ndjson, upsert_log};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};
use std::slice;

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    let layout = match Layout::from_size_align(len, 1) {
        Ok(l) => l,
        Err(_) => return std::ptr::null_mut(),
    };
    unsafe { std_alloc(layout) }
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len, 1) {
        unsafe { std_dealloc(ptr, layout) };
    }
}

#[derive(Deserialize)]
struct WasmRequest {
    op: String,
    payload: Value,
}

#[derive(Serialize)]
struct WasmResponse<T: Serialize> {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<T>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

fn ok_json<T: Serialize>(data: T) -> String {
    serde_json::to_string(&WasmResponse {
        ok: true,
        data: Some(data),
        error: None,
    })
    .unwrap_or_else(|_| r#"{"ok":false,"error":"serialize error"}"#.to_string())
}

fn err_json(msg: &str) -> String {
    serde_json::to_string(&WasmResponse::<Value> {
        ok: false,
        data: None,
        error: Some(msg.to_string()),
    })
    .unwrap_or_else(|_| r#"{"ok":false,"error":"unknown error"}"#.to_string())
}

fn handle_op(op: &str, payload: Value) -> Result<String, String> {
    match op {
        "validate_profile" => {
            let profile: Profile =
                serde_json::from_value(payload).map_err(|e| format!("Invalid profile: {e}"))?;
            validate_profile(&profile)?;
            Ok(ok_json(profile))
        }
        "preview_profile" => {
            let profile: Profile =
                serde_json::from_value(payload).map_err(|e| format!("Invalid profile: {e}"))?;
            validate_profile(&profile)?;
            let preview = preview_profile(&profile)?;
            Ok(ok_json(preview))
        }
        "validate_log" => {
            let entry: LogEntry =
                serde_json::from_value(payload).map_err(|e| format!("Invalid log entry: {e}"))?;
            validate_log_entry(&entry)?;
            Ok(ok_json(entry))
        }
        "dashboard" => {
            #[derive(Deserialize)]
            struct Req {
                profile: Profile,
                logs_ndjson: String,
                today: String,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let logs = parse_ndjson(&req.logs_ndjson);
            let dash = compute_dashboard(&req.profile, &logs, &req.today)?;
            Ok(ok_json(dash))
        }
        "parse_ndjson" => {
            #[derive(Deserialize)]
            struct Req {
                text: String,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let logs = parse_ndjson(&req.text);
            Ok(ok_json(logs))
        }
        "serialize_ndjson" => {
            #[derive(Deserialize)]
            struct Req {
                logs: Vec<LogEntry>,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let text = serialize_ndjson(&req.logs)?;
            Ok(ok_json(text))
        }
        "upsert_log" => {
            #[derive(Deserialize)]
            struct Req {
                logs_ndjson: String,
                entry: LogEntry,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let mut logs = parse_ndjson(&req.logs_ndjson);
            upsert_log(&mut logs, req.entry)?;
            let text = serialize_ndjson(&logs)?;
            Ok(ok_json(text))
        }
        "delete_log" => {
            #[derive(Deserialize)]
            struct Req {
                logs_ndjson: String,
                id: String,
            }
            #[derive(Serialize)]
            struct Res {
                deleted: bool,
                logs_ndjson: String,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let mut logs = parse_ndjson(&req.logs_ndjson);
            let deleted = delete_log(&mut logs, &req.id);
            let text = serialize_ndjson(&logs)?;
            Ok(ok_json(Res {
                deleted,
                logs_ndjson: text,
            }))
        }
        "export_csv" => {
            #[derive(Deserialize)]
            struct Req {
                logs_ndjson: String,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let logs = parse_ndjson(&req.logs_ndjson);
            Ok(ok_json(logs_to_csv(&logs)))
        }
        "verify_password" => {
            #[derive(Deserialize)]
            struct Req {
                password: String,
                stored_hash: String,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            Ok(ok_json(verify_password(&req.password, &req.stored_hash)))
        }
        "sign_session" => {
            #[derive(Deserialize)]
            struct Req {
                username: String,
                exp_unix: i64,
                secret: String,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let token = sign_session_token(&req.username, req.exp_unix, &req.secret)?;
            Ok(ok_json(token))
        }
        "verify_session" => {
            #[derive(Deserialize)]
            struct Req {
                token: String,
                secret: String,
                now_unix: i64,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let claims = verify_session_token(&req.token, &req.secret, req.now_unix);
            Ok(ok_json(claims))
        }
        "encrypt_envelope" => {
            #[derive(Deserialize)]
            struct Req {
                plaintext: String,
                key_secret: String,
                nonce_b64: String,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let nonce_vec = STANDARD
                .decode(&req.nonce_b64)
                .map_err(|_| "Invalid nonce_b64".to_string())?;
            let nonce: [u8; 12] = nonce_vec
                .try_into()
                .map_err(|_| "Nonce must be 12 bytes".to_string())?;
            let cipher = encrypt_envelope(&req.plaintext, &req.key_secret, &nonce)?;
            Ok(ok_json(cipher))
        }
        "decrypt_envelope" => {
            #[derive(Deserialize)]
            struct Req {
                data: String,
                key_secret: String,
            }
            let req: Req =
                serde_json::from_value(payload).map_err(|e| format!("Invalid payload: {e}"))?;
            let plain = decrypt_envelope(&req.data, &req.key_secret)?;
            Ok(ok_json(plain))
        }
        _ => Err(format!("Unknown op: {op}")),
    }
}

#[no_mangle]
pub extern "C" fn wasm_call(ptr: *const u8, len: usize) -> u64 {
    let input_bytes = unsafe { slice::from_raw_parts(ptr, len) };
    let out_str = match std::str::from_utf8(input_bytes) {
        Ok(s) => match serde_json::from_str::<WasmRequest>(s) {
            Ok(req) => match handle_op(&req.op, req.payload) {
                Ok(json) => json,
                Err(e) => err_json(&e),
            },
            Err(e) => err_json(&format!("Malformed request JSON: {e}")),
        },
        Err(_) => err_json("Input is not valid UTF-8"),
    };

    let bytes = out_str.into_bytes();
    let out_len = bytes.len();
    let out_ptr = alloc(out_len);
    if out_ptr.is_null() {
        return 0;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(bytes.as_ptr(), out_ptr, out_len);
    }
    ((out_ptr as u64) << 32) | (out_len as u64)
}

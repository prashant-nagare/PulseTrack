use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine;
use hmac::{Hmac, Mac};
use pbkdf2::pbkdf2_hmac;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

type HmacSha256 = Hmac<Sha256>;

pub const DEFAULT_PBKDF2_ITERATIONS: u32 = 600_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionClaims {
    pub sub: String,
    pub exp: i64,
}

pub fn hash_password(password: &str, salt: &[u8], iterations: u32) -> String {
    let mut dk = [0u8; 32];
    pbkdf2_hmac::<Sha256>(password.as_bytes(), salt, iterations, &mut dk);
    format!(
        "pbkdf2_sha256:{}:{}:{}",
        iterations,
        STANDARD.encode(salt),
        STANDARD.encode(dk)
    )
}

pub fn verify_password(password: &str, stored_hash: &str) -> bool {
    let trimmed = stored_hash.trim();
    let parts: Vec<&str> = if trimmed.contains(':') {
        trimmed.split(':').collect()
    } else {
        trimmed.split('$').collect()
    };
    if parts.len() != 4 || parts[0] != "pbkdf2_sha256" {
        return false;
    }
    let Ok(iterations) = parts[1].parse::<u32>() else {
        return false;
    };
    if !(1_000..=5_000_000).contains(&iterations) {
        return false;
    }
    let Ok(salt) = STANDARD.decode(parts[2]) else {
        return false;
    };
    let Ok(expected) = STANDARD.decode(parts[3]) else {
        return false;
    };
    if expected.len() != 32 {
        return false;
    }
    let mut dk = [0u8; 32];
    pbkdf2_hmac::<Sha256>(password.as_bytes(), &salt, iterations, &mut dk);
    dk.ct_eq(&expected).into()
}

pub fn sign_session_token(username: &str, exp_unix: i64, secret: &str) -> Result<String, String> {
    if secret.trim().is_empty() {
        return Err("SESSION_SECRET cannot be empty".into());
    }
    let claims = SessionClaims {
        sub: username.to_string(),
        exp: exp_unix,
    };
    let payload_json =
        serde_json::to_vec(&claims).map_err(|e| format!("Failed to encode claims: {e}"))?;
    let payload_b64 = URL_SAFE_NO_PAD.encode(&payload_json);

    let mut mac = <HmacSha256 as Mac>::new_from_slice(secret.as_bytes())
        .map_err(|_| "Invalid HMAC key".to_string())?;
    mac.update(payload_b64.as_bytes());
    let sig = mac.finalize().into_bytes();
    let sig_b64 = URL_SAFE_NO_PAD.encode(sig);

    Ok(format!("{payload_b64}.{sig_b64}"))
}

pub fn verify_session_token(token: &str, secret: &str, now_unix: i64) -> Option<SessionClaims> {
    if secret.trim().is_empty() {
        return None;
    }
    let (payload_b64, sig_b64) = token.trim().split_once('.')?;
    let sig_bytes = URL_SAFE_NO_PAD.decode(sig_b64).ok()?;

    let mut mac = <HmacSha256 as Mac>::new_from_slice(secret.as_bytes()).ok()?;
    mac.update(payload_b64.as_bytes());
    let expected_sig = mac.finalize().into_bytes();

    if sig_bytes.len() != expected_sig.len() {
        return None;
    }
    if !bool::from(sig_bytes.ct_eq(&expected_sig)) {
        return None;
    }

    let payload_bytes = URL_SAFE_NO_PAD.decode(payload_b64).ok()?;
    let claims: SessionClaims = serde_json::from_slice(&payload_bytes).ok()?;
    if claims.exp <= now_unix {
        return None;
    }
    Some(claims)
}

pub fn derive_key_32(secret: &str) -> [u8; 32] {
    let trimmed = secret.trim();
    if trimmed.len() == 64 && trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        if let Ok(bytes) = decode_hex_32(trimmed) {
            return bytes;
        }
    }
    let mut hasher = Sha256::new();
    hasher.update(trimmed.as_bytes());
    let digest = hasher.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

fn decode_hex_32(hex_str: &str) -> Result<[u8; 32], ()> {
    let mut out = [0u8; 32];
    let bytes = hex_str.as_bytes();
    for i in 0..32 {
        let hi = (bytes[i * 2] as char).to_digit(16).ok_or(())? as u8;
        let lo = (bytes[i * 2 + 1] as char).to_digit(16).ok_or(())? as u8;
        out[i] = (hi << 4) | lo;
    }
    Ok(out)
}

pub fn encrypt_envelope(
    plaintext: &str,
    key_secret: &str,
    nonce_12: &[u8; 12],
) -> Result<String, String> {
    if key_secret.trim().is_empty() {
        return Err("Encryption key cannot be empty".into());
    }
    let key = derive_key_32(key_secret);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "Invalid AES key".to_string())?;
    let nonce = Nonce::from_slice(nonce_12);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_bytes())
        .map_err(|_| "Encryption failed".to_string())?;
    Ok(format!(
        "v1:{}:{}",
        STANDARD.encode(nonce_12),
        STANDARD.encode(ciphertext)
    ))
}

pub fn decrypt_envelope(data: &str, key_secret: &str) -> Result<String, String> {
    let trimmed = data.trim();
    if !trimmed.starts_with("v1:") {
        return Ok(data.to_string());
    }
    if key_secret.trim().is_empty() {
        return Err("DATA_ENCRYPTION_KEY is required to decrypt stored data".into());
    }
    let parts: Vec<&str> = trimmed.split(':').collect();
    if parts.len() != 3 {
        return Err("Malformed encrypted envelope".into());
    }
    let nonce_bytes = STANDARD
        .decode(parts[1])
        .map_err(|_| "Invalid nonce base64".to_string())?;
    if nonce_bytes.len() != 12 {
        return Err("Invalid nonce length".into());
    }
    let ciphertext = STANDARD
        .decode(parts[2])
        .map_err(|_| "Invalid ciphertext base64".to_string())?;
    let key = derive_key_32(key_secret);
    let cipher = Aes256Gcm::new_from_slice(&key).map_err(|_| "Invalid AES key".to_string())?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let plaintext = cipher
        .decrypt(nonce, ciphertext.as_ref())
        .map_err(|_| "Decryption failed (wrong key or tampered data)".to_string())?;
    String::from_utf8(plaintext).map_err(|_| "Decrypted data is not valid UTF-8".into())
}

use axum::http::header::{AUTHORIZATION, COOKIE, SET_COOKIE};
use axum::http::{HeaderMap, HeaderValue};
use chrono::Utc;
use health_core::crypto::{sign_session_token, verify_session_token, SessionClaims};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

pub const SESSION_COOKIE: &str = "ht_session";

#[derive(Clone)]
pub struct AuthConfig {
    pub username: String,
    pub password_hash: String,
    pub session_secret: String,
    pub cookie_secure: bool,
}

impl AuthConfig {
    pub fn is_configured(&self) -> bool {
        !self.username.trim().is_empty()
            && !self.password_hash.trim().is_empty()
            && !self.session_secret.trim().is_empty()
    }
}

#[derive(Clone)]
pub struct RateLimiter {
    attempts: Arc<Mutex<HashMap<String, Vec<Instant>>>>,
    max_failures: usize,
    window: Duration,
}

impl RateLimiter {
    pub fn new(max_failures: usize, window_secs: u64) -> Self {
        Self {
            attempts: Arc::new(Mutex::new(HashMap::new())),
            max_failures,
            window: Duration::from_secs(window_secs),
        }
    }

    pub async fn check_allowed(&self, key: &str) -> Result<(), u64> {
        let mut map = self.attempts.lock().await;
        let now = Instant::now();
        let entry = map.entry(key.to_string()).or_default();
        entry.retain(|t| now.duration_since(*t) < self.window);
        if entry.len() >= self.max_failures {
            if let Some(oldest) = entry.first() {
                let wait = self.window.saturating_sub(now.duration_since(*oldest));
                return Err(wait.as_secs().max(1));
            }
            return Err(self.window.as_secs());
        }
        Ok(())
    }

    pub async fn record_failure(&self, key: &str) {
        let mut map = self.attempts.lock().await;
        let now = Instant::now();
        let entry = map.entry(key.to_string()).or_default();
        entry.retain(|t| now.duration_since(*t) < self.window);
        entry.push(now);
    }

    pub async fn clear(&self, key: &str) {
        let mut map = self.attempts.lock().await;
        map.remove(key);
    }
}

pub fn extract_session(headers: &HeaderMap, auth: &AuthConfig) -> Option<SessionClaims> {
    if !auth.is_configured() {
        return None;
    }
    let now = Utc::now().timestamp();
    if let Some(cookie_header) = headers.get(COOKIE).and_then(|v| v.to_str().ok()) {
        for part in cookie_header.split(';') {
            let trimmed = part.trim();
            if let Some((name, val)) = trimmed.split_once('=') {
                if name.trim() == SESSION_COOKIE {
                    if let Some(claims) =
                        verify_session_token(val.trim(), &auth.session_secret, now)
                    {
                        return Some(claims);
                    }
                }
            }
        }
    }
    if let Some(auth_hdr) = headers.get(AUTHORIZATION).and_then(|v| v.to_str().ok()) {
        if let Some(token) = auth_hdr
            .strip_prefix("Bearer ")
            .or_else(|| auth_hdr.strip_prefix("bearer "))
        {
            return verify_session_token(token.trim(), &auth.session_secret, now);
        }
    }
    None
}

pub fn sign_native_token(auth: &AuthConfig, remember_me: bool) -> Result<String, String> {
    let ttl_secs = if remember_me {
        30 * 24 * 3600
    } else {
        24 * 3600
    };
    let exp = Utc::now().timestamp() + ttl_secs;
    sign_session_token(&auth.username, exp, &auth.session_secret)
}

pub fn build_session_cookie(auth: &AuthConfig, remember_me: bool) -> Result<HeaderValue, String> {
    let ttl_secs = if remember_me {
        30 * 24 * 3600
    } else {
        24 * 3600
    };
    let exp = Utc::now().timestamp() + ttl_secs;
    let token = sign_session_token(&auth.username, exp, &auth.session_secret)?;
    let secure_attr = if auth.cookie_secure { "; Secure" } else { "" };
    let cookie = format!(
        "{SESSION_COOKIE}={token}; HttpOnly; SameSite=Strict; Path=/; Max-Age={ttl_secs}{secure_attr}"
    );
    HeaderValue::from_str(&cookie).map_err(|e| format!("Cookie header error: {e}"))
}

pub fn clear_session_cookie(cookie_secure: bool) -> HeaderValue {
    let secure_attr = if cookie_secure { "; Secure" } else { "" };
    let cookie = format!(
        "{SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0{secure_attr}"
    );
    HeaderValue::from_str(&cookie).unwrap_or_else(|_| HeaderValue::from_static(""))
}

pub fn set_cookie_headers(val: HeaderValue) -> HeaderMap {
    let mut map = HeaderMap::new();
    map.insert(SET_COOKIE, val);
    map
}

use health_core::crypto::{decrypt_envelope, encrypt_envelope};
use health_core::models::Profile;
use health_core::storage::{parse_ndjson, serialize_ndjson};
use rand::RngCore;
use std::path::{Path, PathBuf};
use tokio::fs;
use tokio::sync::RwLock;

#[derive(Clone)]
pub struct TextStore {
    dir: PathBuf,
    encrypt: bool,
    encryption_key: Option<String>,
    lock: std::sync::Arc<RwLock<()>>,
}

impl TextStore {
    pub fn new(dir: PathBuf, encrypt: bool, encryption_key: Option<String>) -> Self {
        Self {
            dir,
            encrypt,
            encryption_key,
            lock: std::sync::Arc::new(RwLock::new(())),
        }
    }

    fn profile_path(&self) -> PathBuf {
        self.dir.join("profile.json")
    }

    fn logs_path(&self) -> PathBuf {
        self.dir.join("logs.ndjson")
    }

    fn maybe_decrypt(&self, raw: &str) -> Result<String, String> {
        if raw.trim_start().starts_with("v1:") {
            let key = self
                .encryption_key
                .as_deref()
                .ok_or_else(|| "DATA_ENCRYPTION_KEY is required to read encrypted data".to_string())?;
            decrypt_envelope(raw, key)
        } else {
            Ok(raw.to_string())
        }
    }

    fn maybe_encrypt(&self, plain: &str) -> Result<String, String> {
        if self.encrypt {
            if let Some(key) = self.encryption_key.as_deref().filter(|k| !k.trim().is_empty()) {
                let mut nonce = [0u8; 12];
                rand::thread_rng().fill_bytes(&mut nonce);
                return encrypt_envelope(plain, key, &nonce);
            }
        }
        Ok(plain.to_string())
    }

    async fn atomic_write(&self, path: &Path, content: &str) -> Result<(), String> {
        fs::create_dir_all(&self.dir)
            .await
            .map_err(|e| format!("Failed to create data dir: {e}"))?;
        let tmp = path.with_extension("tmp");
        fs::write(&tmp, content)
            .await
            .map_err(|e| format!("Failed to write temp file: {e}"))?;
        fs::rename(&tmp, path)
            .await
            .map_err(|e| format!("Failed to commit file: {e}"))?;
        Ok(())
    }

    pub async fn read_profile(&self) -> Result<Option<Profile>, String> {
        let _guard = self.lock.read().await;
        let path = self.profile_path();
        if !path.exists() {
            return Ok(None);
        }
        let raw = fs::read_to_string(&path)
            .await
            .map_err(|e| format!("Failed to read profile: {e}"))?;
        if raw.trim().is_empty() {
            return Ok(None);
        }
        let plain = self.maybe_decrypt(&raw)?;
        let profile: Profile =
            serde_json::from_str(&plain).map_err(|e| format!("Corrupt profile.json: {e}"))?;
        Ok(Some(profile))
    }

    pub async fn write_profile(&self, profile: &Profile) -> Result<(), String> {
        let _guard = self.lock.write().await;
        let plain = serde_json::to_string_pretty(profile)
            .map_err(|e| format!("Failed to serialize profile: {e}"))?;
        let out = self.maybe_encrypt(&plain)?;
        self.atomic_write(&self.profile_path(), &out).await
    }

    pub async fn read_logs_ndjson(&self) -> Result<String, String> {
        let _guard = self.lock.read().await;
        let path = self.logs_path();
        if !path.exists() {
            return Ok(String::new());
        }
        let raw = fs::read_to_string(&path)
            .await
            .map_err(|e| format!("Failed to read logs.ndjson: {e}"))?;
        if raw.trim().is_empty() {
            return Ok(String::new());
        }
        self.maybe_decrypt(&raw)
    }

    pub async fn read_logs(&self) -> Result<Vec<health_core::models::LogEntry>, String> {
        let text = self.read_logs_ndjson().await?;
        Ok(parse_ndjson(&text))
    }

    pub async fn write_logs(&self, logs: &[health_core::models::LogEntry]) -> Result<(), String> {
        let _guard = self.lock.write().await;
        let plain = serialize_ndjson(logs)?;
        let out = self.maybe_encrypt(&plain)?;
        self.atomic_write(&self.logs_path(), &out).await
    }
}

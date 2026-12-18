use crate::auth::{
    build_session_cookie, clear_session_cookie, extract_session, set_cookie_headers,
    sign_native_token, AuthConfig, RateLimiter,
};
use crate::store::TextStore;
use axum::extract::{ConnectInfo, Path, Query, State};
use axum::http::header::{CACHE_CONTROL, CONTENT_DISPOSITION, CONTENT_TYPE, RETRY_AFTER};
use axum::http::{HeaderMap, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use chrono::Utc;
use health_core::analytics::{compute_dashboard, preview_profile};
use health_core::crypto::verify_password;
use health_core::models::{validate_log_entry, validate_profile, LogEntry, Profile};
use health_core::storage::{delete_log, logs_to_csv, parse_ndjson, serialize_ndjson, upsert_log};
use serde::Deserialize;
use serde_json::{json, Value};
use std::net::SocketAddr;
use uuid::Uuid;

#[derive(Clone)]
pub struct AppState {
    pub store: TextStore,
    pub auth: AuthConfig,
    pub limiter: RateLimiter,
}

type ApiResult = Result<Response, (StatusCode, Json<Value>)>;

fn err_resp(status: StatusCode, msg: impl Into<String>) -> (StatusCode, Json<Value>) {
    (status, Json(json!({ "error": msg.into() })))
}

fn json_no_store(status: StatusCode, body: Value) -> Response {
    let mut resp = (status, Json(body)).into_response();
    resp.headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    resp
}

fn require_auth(headers: &HeaderMap, state: &AppState) -> Result<String, (StatusCode, Json<Value>)> {
    if !state.auth.is_configured() {
        return Err(err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "Authentication is not configured on the server",
        ));
    }
    extract_session(headers, &state.auth)
        .map(|c| c.sub)
        .ok_or_else(|| err_resp(StatusCode::UNAUTHORIZED, "Authentication required"))
}

pub fn api_router(state: AppState) -> Router {
    Router::new()
        .route("/api/health", get(health_check))
        .route("/api/auth/status", get(auth_status))
        .route("/api/auth/login", post(auth_login))
        .route("/api/auth/logout", post(auth_logout))
        .route("/api/profile", get(get_profile).put(put_profile))
        .route("/api/profile/preview", post(post_profile_preview))
        .route("/api/dashboard", get(get_dashboard))
        .route("/api/logs", get(get_logs).post(post_log))
        .route("/api/logs/{id}", put(put_log).delete(delete_log_handler))
        .route("/api/export", get(export_data))
        .route("/api/import", post(import_data))
        .route("/api/sync", post(sync_data))
        .with_state(state)
}

async fn health_check() -> Response {
    json_no_store(StatusCode::OK, json!({ "status": "ok", "runtime": "rust-axum" }))
}

async fn auth_status(State(state): State<AppState>, headers: HeaderMap) -> Response {
    let configured = state.auth.is_configured();
    let claims = extract_session(&headers, &state.auth);
    let has_profile = if claims.is_some() {
        state.store.read_profile().await.ok().flatten().is_some()
    } else {
        false
    };
    json_no_store(
        StatusCode::OK,
        json!({
            "configured": configured,
            "authenticated": claims.is_some(),
            "username": claims.map(|c| c.sub),
            "has_profile": has_profile,
        }),
    )
}

#[derive(Deserialize)]
struct LoginReq {
    username: String,
    password: String,
    #[serde(default)]
    remember_me: bool,
}

async fn auth_login(
    State(state): State<AppState>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(req): Json<LoginReq>,
) -> ApiResult {
    if !state.auth.is_configured() {
        return Err(err_resp(
            StatusCode::SERVICE_UNAVAILABLE,
            "Server authentication env vars are not configured. Run init-auth first.",
        ));
    }
    let client_ip = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .map(|s| s.trim().to_string())
        .unwrap_or_else(|| addr.ip().to_string());

    if let Err(wait_secs) = state.limiter.check_allowed(&client_ip).await {
        let mut resp = json_no_store(
            StatusCode::TOO_MANY_REQUESTS,
            json!({
                "error": format!("Too many failed login attempts. Try again in {wait_secs}s."),
                "retry_after": wait_secs
            }),
        );
        if let Ok(hv) = HeaderValue::from_str(&wait_secs.to_string()) {
            resp.headers_mut().insert(RETRY_AFTER, hv);
        }
        return Ok(resp);
    }

    let user_ok = req.username.trim() == state.auth.username.trim();
    let pass_ok = verify_password(&req.password, &state.auth.password_hash);
    if !user_ok || !pass_ok {
        state.limiter.record_failure(&client_ip).await;
        return Err(err_resp(
            StatusCode::UNAUTHORIZED,
            "Invalid username or password",
        ));
    }

    state.limiter.clear(&client_ip).await;
    let cookie = build_session_cookie(&state.auth, req.remember_me)
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let has_profile = state
        .store
        .read_profile()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?
        .is_some();

    let is_native = headers
        .get("x-client-mode")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().eq_ignore_ascii_case("native"))
        .unwrap_or(false);

    let mut body = json!({
        "authenticated": true,
        "username": state.auth.username,
        "has_profile": has_profile
    });
    if is_native {
        let token = sign_native_token(&state.auth, req.remember_me)
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        body["token"] = json!(token);
    }

    let mut resp = json_no_store(StatusCode::OK, body);
    for (k, v) in set_cookie_headers(cookie) {
        if let Some(name) = k {
            resp.headers_mut().insert(name, v);
        }
    }
    Ok(resp)
}

async fn auth_logout(State(state): State<AppState>) -> Response {
    let cookie = clear_session_cookie(state.auth.cookie_secure);
    let mut resp = json_no_store(StatusCode::OK, json!({ "authenticated": false }));
    for (k, v) in set_cookie_headers(cookie) {
        if let Some(name) = k {
            resp.headers_mut().insert(name, v);
        }
    }
    resp
}

async fn get_profile(State(state): State<AppState>, headers: HeaderMap) -> ApiResult {
    require_auth(&headers, &state)?;
    let profile = state
        .store
        .read_profile()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(json_no_store(StatusCode::OK, json!({ "profile": profile })))
}

async fn post_profile_preview(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(profile): Json<Profile>,
) -> ApiResult {
    require_auth(&headers, &state)?;
    validate_profile(&profile).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    let preview = preview_profile(&profile).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    Ok(json_no_store(StatusCode::OK, json!({ "preview": preview })))
}

async fn put_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(mut profile): Json<Profile>,
) -> ApiResult {
    require_auth(&headers, &state)?;
    validate_profile(&profile).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;

    let now_iso = Utc::now().to_rfc3339();
    if let Ok(Some(existing)) = state.store.read_profile().await {
        if profile.created_at.trim().is_empty() {
            profile.created_at = existing.created_at;
        }
    }
    if profile.created_at.trim().is_empty() {
        profile.created_at = now_iso.clone();
    }
    profile.updated_at = now_iso;

    state
        .store
        .write_profile(&profile)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    // If logs have zero weight entries yet, seed an initial weight log at start_date
    let mut logs = state
        .store
        .read_logs()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let has_weight = logs
        .iter()
        .any(|l| l.category == health_core::models::LogCategory::Weight);
    if !has_weight {
        let seed = LogEntry {
            id: Uuid::new_v4().to_string(),
            date: profile.start_date.clone(),
            timestamp: format!("{}T08:00:00Z", profile.start_date),
            category: health_core::models::LogCategory::Weight,
            weight_kg: Some(profile.start_weight_kg),
            body_fat_pct: None,
            weigh_time: Some("morning".into()),
            calories_in: None,
            protein_g: None,
            carbs_g: None,
            fat_g: None,
            meal_name: None,
            exercise_name: None,
            duration_min: None,
            calories_burned: None,
            steps: None,
            water_ml: None,
            sleep_hours: None,
            sleep_quality: None,
            waist_cm: None,
            chest_cm: None,
            hips_cm: None,
            arms_cm: None,
            mood_score: None,
            energy_score: None,
            note: Some("Starting weight".into()),
        };
        upsert_log(&mut logs, seed).map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
        state
            .store
            .write_logs(&logs)
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    }

    let preview = preview_profile(&profile).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    Ok(json_no_store(
        StatusCode::OK,
        json!({ "profile": profile, "preview": preview }),
    ))
}

#[derive(Deserialize)]
struct DashboardQuery {
    today: Option<String>,
}

async fn get_dashboard(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<DashboardQuery>,
) -> ApiResult {
    require_auth(&headers, &state)?;
    let profile = state
        .store
        .read_profile()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let Some(profile) = profile else {
        return Ok(json_no_store(
            StatusCode::OK,
            json!({ "has_profile": false, "profile": null, "dashboard": null }),
        ));
    };
    let logs = state
        .store
        .read_logs()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let today = q
        .today
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());
    let dashboard = compute_dashboard(&profile, &logs, &today)
        .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    Ok(json_no_store(
        StatusCode::OK,
        json!({ "has_profile": true, "profile": profile, "dashboard": dashboard }),
    ))
}

#[derive(Deserialize)]
struct LogsQuery {
    category: Option<String>,
    from: Option<String>,
    to: Option<String>,
    search: Option<String>,
}

async fn get_logs(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<LogsQuery>,
) -> ApiResult {
    require_auth(&headers, &state)?;
    let mut logs = state
        .store
        .read_logs()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    if let Some(cat) = q.category.as_deref().filter(|s| !s.is_empty() && *s != "all") {
        logs.retain(|l| {
            serde_json::to_string(&l.category)
                .map(|s| s.trim_matches('"') == cat)
                .unwrap_or(false)
        });
    }
    if let Some(from) = q.from.as_deref().filter(|s| !s.is_empty()) {
        logs.retain(|l| l.date.as_str() >= from);
    }
    if let Some(to) = q.to.as_deref().filter(|s| !s.is_empty()) {
        logs.retain(|l| l.date.as_str() <= to);
    }
    if let Some(search) = q.search.as_deref().map(|s| s.trim().to_lowercase()).filter(|s| !s.is_empty()) {
        logs.retain(|l| {
            [
                l.note.as_deref(),
                l.meal_name.as_deref(),
                l.exercise_name.as_deref(),
                Some(l.date.as_str()),
            ]
            .into_iter()
            .flatten()
            .any(|text| text.to_lowercase().contains(&search))
        });
    }

    // Reverse chronological for UI listing
    logs.reverse();
    Ok(json_no_store(StatusCode::OK, json!({ "logs": logs })))
}

async fn post_log(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(mut entry): Json<LogEntry>,
) -> ApiResult {
    require_auth(&headers, &state)?;
    if entry.id.trim().is_empty() {
        entry.id = Uuid::new_v4().to_string();
    }
    if entry.timestamp.trim().is_empty() {
        entry.timestamp = Utc::now().to_rfc3339();
    }
    validate_log_entry(&entry).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;

    let mut logs = state
        .store
        .read_logs()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    upsert_log(&mut logs, entry.clone()).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    state
        .store
        .write_logs(&logs)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(json_no_store(StatusCode::CREATED, json!({ "entry": entry })))
}

async fn put_log(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(mut entry): Json<LogEntry>,
) -> ApiResult {
    require_auth(&headers, &state)?;
    entry.id = id;
    if entry.timestamp.trim().is_empty() {
        entry.timestamp = Utc::now().to_rfc3339();
    }
    validate_log_entry(&entry).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;

    let mut logs = state
        .store
        .read_logs()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    upsert_log(&mut logs, entry.clone()).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
    state
        .store
        .write_logs(&logs)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(json_no_store(StatusCode::OK, json!({ "entry": entry })))
}

async fn delete_log_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> ApiResult {
    require_auth(&headers, &state)?;
    let mut logs = state
        .store
        .read_logs()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let removed = delete_log(&mut logs, &id);
    if !removed {
        return Err(err_resp(StatusCode::NOT_FOUND, "Log entry not found"));
    }
    state
        .store
        .write_logs(&logs)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    Ok(json_no_store(StatusCode::OK, json!({ "deleted": true })))
}

#[derive(Deserialize)]
struct ExportQuery {
    format: Option<String>,
}

async fn export_data(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ExportQuery>,
) -> ApiResult {
    require_auth(&headers, &state)?;
    let format = q.format.as_deref().unwrap_or("json");
    let profile = state
        .store
        .read_profile()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let logs = state
        .store
        .read_logs()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let (content_type, filename, body) = match format {
        "ndjson" => (
            "application/x-ndjson; charset=utf-8",
            "health-logs.ndjson",
            serialize_ndjson(&logs).map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?,
        ),
        "csv" => (
            "text/csv; charset=utf-8",
            "health-logs.csv",
            logs_to_csv(&logs),
        ),
        _ => (
            "application/json; charset=utf-8",
            "health-backup.json",
            serde_json::to_string_pretty(&json!({
                "exported_at": Utc::now().to_rfc3339(),
                "profile": profile,
                "logs": logs
            }))
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?,
        ),
    };

    let mut resp = Response::new(axum::body::Body::from(body));
    resp.headers_mut()
        .insert(CONTENT_TYPE, HeaderValue::from_static(content_type));
    resp.headers_mut()
        .insert(CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(disp) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        resp.headers_mut().insert(CONTENT_DISPOSITION, disp);
    }
    Ok(resp)
}

#[derive(Deserialize)]
struct ImportReq {
    #[serde(default = "default_mode")]
    mode: String,
    #[serde(default = "default_fmt")]
    format: String,
    content: String,
}

fn default_mode() -> String {
    "merge".into()
}
fn default_fmt() -> String {
    "json".into()
}

#[derive(Deserialize)]
struct JsonBackup {
    profile: Option<Profile>,
    #[serde(default)]
    logs: Vec<LogEntry>,
}

async fn import_data(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ImportReq>,
) -> ApiResult {
    require_auth(&headers, &state)?;
    let mut incoming_profile: Option<Profile> = None;
    let incoming_logs: Vec<LogEntry> = if req.format == "ndjson" {
        parse_ndjson(&req.content)
    } else {
        let parsed: JsonBackup = serde_json::from_str(&req.content)
            .map_err(|e| err_resp(StatusCode::BAD_REQUEST, format!("Invalid JSON backup: {e}")))?;
        incoming_profile = parsed.profile;
        parsed.logs
    };

    if let Some(p) = incoming_profile {
        validate_profile(&p).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
        state
            .store
            .write_profile(&p)
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    }

    let mut logs = if req.mode == "replace" {
        Vec::new()
    } else {
        state
            .store
            .read_logs()
            .await
            .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?
    };

    let mut imported_count = 0usize;
    for mut entry in incoming_logs {
        if entry.id.trim().is_empty() {
            entry.id = Uuid::new_v4().to_string();
        }
        if entry.timestamp.trim().is_empty() {
            entry.timestamp = Utc::now().to_rfc3339();
        }
        if validate_log_entry(&entry).is_ok() {
            upsert_log(&mut logs, entry).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
            imported_count += 1;
        }
    }

    state
        .store
        .write_logs(&logs)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    Ok(json_no_store(
        StatusCode::OK,
        json!({ "imported_count": imported_count, "total_logs": logs.len() }),
    ))
}

#[derive(Deserialize)]
struct SyncReq {
    #[serde(default)]
    upserts: Vec<LogEntry>,
    #[serde(default)]
    deletes: Vec<String>,
    today: Option<String>,
}

async fn sync_data(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<SyncReq>,
) -> ApiResult {
    require_auth(&headers, &state)?;
    let mut logs = state
        .store
        .read_logs()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let mut synced_upserts = 0usize;
    for mut entry in req.upserts {
        if entry.id.trim().is_empty() {
            entry.id = Uuid::new_v4().to_string();
        }
        if entry.timestamp.trim().is_empty() {
            entry.timestamp = Utc::now().to_rfc3339();
        }
        if validate_log_entry(&entry).is_err() {
            continue;
        }
        if let Some(existing) = logs.iter().find(|x| x.id == entry.id) {
            if existing.timestamp > entry.timestamp {
                continue;
            }
        }
        upsert_log(&mut logs, entry).map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?;
        synced_upserts += 1;
    }

    let mut synced_deletes = 0usize;
    for del_id in req.deletes {
        if delete_log(&mut logs, &del_id) {
            synced_deletes += 1;
        }
    }

    state
        .store
        .write_logs(&logs)
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let profile = state
        .store
        .read_profile()
        .await
        .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let today = req
        .today
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| Utc::now().format("%Y-%m-%d").to_string());
    let dashboard = match &profile {
        Some(p) => Some(
            compute_dashboard(p, &logs, &today)
                .map_err(|e| err_resp(StatusCode::BAD_REQUEST, e))?,
        ),
        None => None,
    };

    let mut rev_logs = logs;
    rev_logs.reverse();

    Ok(json_no_store(
        StatusCode::OK,
        json!({
            "synced_upserts": synced_upserts,
            "synced_deletes": synced_deletes,
            "total_logs": rev_logs.len(),
            "profile": profile,
            "dashboard": dashboard,
            "logs": rev_logs
        }),
    ))
}

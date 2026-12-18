mod auth;
mod routes;
mod store;

use auth::{AuthConfig, RateLimiter};
use axum::extract::Request;
use axum::http::header::{
    ACCESS_CONTROL_ALLOW_HEADERS, ACCESS_CONTROL_ALLOW_METHODS, ACCESS_CONTROL_ALLOW_ORIGIN,
    ORIGIN, VARY,
};
use axum::http::{HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use health_core::crypto::{hash_password, DEFAULT_PBKDF2_ITERATIONS};
use rand::RngCore;
use routes::{api_router, AppState};
use std::env;
use std::fs;
use std::io::{self, Write};
use std::net::SocketAddr;
use std::path::PathBuf;
use store::TextStore;
use tower_http::limit::RequestBodyLimitLayer;
use tower_http::services::{ServeDir, ServeFile};
use tower_http::set_header::SetResponseHeaderLayer;
use tracing_subscriber::EnvFilter;

fn run_init_auth(args: &[String]) {
    let mut username: Option<String> = None;
    let mut password: Option<String> = None;
    let mut write_env = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--username" if i + 1 < args.len() => {
                username = Some(args[i + 1].clone());
                i += 2;
            }
            "--password" if i + 1 < args.len() => {
                password = Some(args[i + 1].clone());
                i += 2;
            }
            "--write-env" => {
                write_env = true;
                i += 1;
            }
            _ => i += 1,
        }
    }

    let user = username.unwrap_or_else(|| {
        print!("Enter login username [admin]: ");
        io::stdout().flush().ok();
        let mut buf = String::new();
        io::stdin().read_line(&mut buf).ok();
        let t = buf.trim().to_string();
        if t.is_empty() {
            "admin".to_string()
        } else {
            t
        }
    });

    let pass = password.unwrap_or_else(|| {
        print!("Enter login password (min 8 chars): ");
        io::stdout().flush().ok();
        let mut buf = String::new();
        io::stdin().read_line(&mut buf).ok();
        buf.trim().to_string()
    });

    if pass.len() < 8 {
        eprintln!("Error: password must be at least 8 characters.");
        std::process::exit(1);
    }

    let mut salt = [0u8; 16];
    let mut session_bytes = [0u8; 32];
    let mut enc_bytes = [0u8; 32];
    let mut rng = rand::thread_rng();
    rng.fill_bytes(&mut salt);
    rng.fill_bytes(&mut session_bytes);
    rng.fill_bytes(&mut enc_bytes);

    let hash = hash_password(&pass, &salt, DEFAULT_PBKDF2_ITERATIONS);
    let session_secret = hex::encode(session_bytes);
    let enc_key = hex::encode(enc_bytes);

    let env_block = format!(
        "HEALTH_USER={user}\nHEALTH_PASSWORD_HASH='{hash}'\nSESSION_SECRET={session_secret}\nDATA_ENCRYPTION_KEY={enc_key}\nDATA_DIR=./data\nENCRYPT_LOCAL_DATA=false\nHOST=127.0.0.1\nPORT=3000\nCOOKIE_SECURE=false\n"
    );

    if write_env {
        if let Err(e) = fs::write(".env", &env_block) {
            eprintln!("Failed to write .env: {e}");
            std::process::exit(1);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(".env", fs::Permissions::from_mode(0o600));
        }
        println!("Wrote credentials to .env (permissions 0600, gitignored).");
    }

    println!("\n=== Environment Variables (for .env or Netlify Secret Env Vars) ===");
    println!("HEALTH_USER={user}");
    println!("HEALTH_PASSWORD_HASH={hash}");
    println!("SESSION_SECRET={session_secret}");
    println!("DATA_ENCRYPTION_KEY={enc_key}");
}

fn is_allowed_native_origin(origin: &str) -> bool {
    const DEFAULT_ORIGINS: &[&str] = &[
        "tauri://localhost",
        "http://tauri.localhost",
        "https://tauri.localhost",
        "http://localhost:1420",
    ];
    if DEFAULT_ORIGINS.contains(&origin) {
        return true;
    }
    if let Ok(extra) = env::var("ALLOWED_ORIGINS") {
        return extra
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .any(|allowed| allowed == origin);
    }
    false
}

async fn native_cors_middleware(req: Request, next: Next) -> Response {
    let origin = req
        .headers()
        .get(ORIGIN)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let allowed = origin
        .as_deref()
        .filter(|o| is_allowed_native_origin(o))
        .map(str::to_string);

    if req.method() == Method::OPTIONS {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        if let Some(ref orig) = allowed {
            if let Ok(hv) = HeaderValue::from_str(orig) {
                resp.headers_mut().insert(ACCESS_CONTROL_ALLOW_ORIGIN, hv);
                resp.headers_mut().insert(
                    ACCESS_CONTROL_ALLOW_METHODS,
                    HeaderValue::from_static("GET, POST, PUT, DELETE, OPTIONS"),
                );
                resp.headers_mut().insert(
                    ACCESS_CONTROL_ALLOW_HEADERS,
                    HeaderValue::from_static("Content-Type, Authorization, X-Client-Mode"),
                );
                resp.headers_mut()
                    .insert(VARY, HeaderValue::from_static("Origin"));
            }
        }
        return resp;
    }

    let mut resp = next.run(req).await;
    if let Some(ref orig) = allowed {
        if let Ok(hv) = HeaderValue::from_str(orig) {
            resp.headers_mut().insert(ACCESS_CONTROL_ALLOW_ORIGIN, hv);
            resp.headers_mut().insert(
                ACCESS_CONTROL_ALLOW_METHODS,
                HeaderValue::from_static("GET, POST, PUT, DELETE, OPTIONS"),
            );
            resp.headers_mut().insert(
                ACCESS_CONTROL_ALLOW_HEADERS,
                HeaderValue::from_static("Content-Type, Authorization, X-Client-Mode"),
            );
            resp.headers_mut()
                .insert(VARY, HeaderValue::from_static("Origin"));
        }
    }
    resp
}

#[tokio::main]
async fn main() {
    dotenvy::dotenv().ok();

    let args: Vec<String> = env::args().skip(1).collect();
    if args.first().map(|s| s.as_str()) == Some("init-auth") {
        run_init_auth(&args[1..]);
        return;
    }

    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .init();

    let auth = AuthConfig {
        username: env::var("HEALTH_USER").unwrap_or_default(),
        password_hash: env::var("HEALTH_PASSWORD_HASH").unwrap_or_default(),
        session_secret: env::var("SESSION_SECRET").unwrap_or_default(),
        cookie_secure: env::var("COOKIE_SECURE")
            .map(|v| v == "true" || v == "1")
            .unwrap_or(false),
    };

    if !auth.is_configured() {
        tracing::warn!(
            "Auth env vars not set! Run `cargo run -p server -- init-auth --write-env` to configure."
        );
    }

    let data_dir = PathBuf::from(env::var("DATA_DIR").unwrap_or_else(|_| "./data".to_string()));
    let encrypt_local = env::var("ENCRYPT_LOCAL_DATA")
        .map(|v| v == "true" || v == "1")
        .unwrap_or(false);
    let encryption_key = env::var("DATA_ENCRYPTION_KEY")
        .ok()
        .filter(|s| !s.trim().is_empty());

    let store = TextStore::new(data_dir, encrypt_local, encryption_key);
    let state = AppState {
        store,
        auth,
        limiter: RateLimiter::new(5, 15 * 60),
    };

    let public_dir = PathBuf::from(env::var("PUBLIC_DIR").unwrap_or_else(|_| "./public".to_string()));
    let index_file = public_dir.join("index.html");
    let static_service = ServeDir::new(&public_dir).fallback(ServeFile::new(index_file));

    let app = api_router(state)
        .fallback_service(static_service)
        .layer(middleware::from_fn(native_cors_middleware))
        .layer(RequestBodyLimitLayer::new(4 * 1024 * 1024))
        .layer(SetResponseHeaderLayer::if_not_present(
            axum::http::header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            axum::http::header::X_FRAME_OPTIONS,
            HeaderValue::from_static("DENY"),
        ))
        .layer(SetResponseHeaderLayer::if_not_present(
            axum::http::header::REFERRER_POLICY,
            HeaderValue::from_static("no-referrer"),
        ));

    let host = env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());
    let port: u16 = env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(3000);
    let addr: SocketAddr = format!("{host}:{port}")
        .parse()
        .expect("Invalid HOST:PORT");

    tracing::info!("Health Tracker listening on http://{addr}");
    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .expect("Failed to bind address");
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await
    .expect("Server error");
}

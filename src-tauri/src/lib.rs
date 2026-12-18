use std::fs;
use std::path::PathBuf;
use tauri::Manager;
use tauri_plugin_opener::OpenerExt;

fn resolve_local_file(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    match name {
        "profile.json" | "logs.ndjson" => {}
        _ => return Err("Unsupported local storage file name".into()),
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Failed to resolve app data directory: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("Failed to create app data directory: {e}"))?;
    Ok(dir.join(name))
}

#[tauri::command]
fn local_store_read(app: tauri::AppHandle, name: String) -> Result<Option<String>, String> {
    let path = resolve_local_file(&app, &name)?;
    if !path.exists() {
        return Ok(None);
    }
    let content = fs::read_to_string(&path).map_err(|e| format!("Failed to read {name}: {e}"))?;
    Ok(Some(content))
}

#[tauri::command]
fn local_store_write(app: tauri::AppHandle, name: String, content: String) -> Result<(), String> {
    let path = resolve_local_file(&app, &name)?;
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, content).map_err(|e| format!("Failed to write {name}: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed to commit {name}: {e}"))?;
    Ok(())
}

#[tauri::command]
fn get_app_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

#[tauri::command]
fn open_release_url(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if !url.starts_with("https://github.com/prashant-nagare/PulseTrack/") {
        return Err("Invalid release URL".into());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| format!("Failed to open URL: {e}"))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![
            local_store_read,
            local_store_write,
            get_app_version,
            open_release_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running PulseTrack");
}

use crate::models::{validate_log_entry, LogEntry};

pub fn parse_ndjson(text: &str) -> Vec<LogEntry> {
    let mut entries = Vec::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(entry) = serde_json::from_str::<LogEntry>(trimmed) {
            entries.push(entry);
        }
    }
    sort_logs(&mut entries);
    entries
}

pub fn sort_logs(logs: &mut [LogEntry]) {
    logs.sort_by(|a, b| a.date.cmp(&b.date).then_with(|| a.timestamp.cmp(&b.timestamp)));
}

pub fn serialize_ndjson(logs: &[LogEntry]) -> Result<String, String> {
    let mut sorted = logs.to_vec();
    sort_logs(&mut sorted);
    let mut out = String::new();
    for entry in &sorted {
        let line = serde_json::to_string(entry).map_err(|e| format!("Serialize error: {e}"))?;
        out.push_str(&line);
        out.push('\n');
    }
    Ok(out)
}

pub fn upsert_log(logs: &mut Vec<LogEntry>, entry: LogEntry) -> Result<(), String> {
    validate_log_entry(&entry)?;
    if let Some(existing) = logs.iter_mut().find(|x| !entry.id.is_empty() && x.id == entry.id) {
        *existing = entry;
    } else {
        logs.push(entry);
    }
    sort_logs(logs);
    Ok(())
}

pub fn delete_log(logs: &mut Vec<LogEntry>, id: &str) -> bool {
    let before = logs.len();
    logs.retain(|x| x.id != id);
    logs.len() < before
}

fn csv_escape(field: &str) -> String {
    if field.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", field.replace('"', "\"\""))
    } else {
        field.to_string()
    }
}

fn opt_f64(v: Option<f64>) -> String {
    v.map(|x| format!("{x}")).unwrap_or_default()
}

fn opt_u8(v: Option<u8>) -> String {
    v.map(|x| format!("{x}")).unwrap_or_default()
}

fn opt_u32(v: Option<u32>) -> String {
    v.map(|x| format!("{x}")).unwrap_or_default()
}

pub fn logs_to_csv(logs: &[LogEntry]) -> String {
    let mut sorted = logs.to_vec();
    sort_logs(&mut sorted);
    let mut out = String::from(
        "id,date,timestamp,category,weight_kg,body_fat_pct,weigh_time,calories_in,protein_g,carbs_g,fat_g,meal_name,exercise_name,duration_min,calories_burned,steps,water_ml,sleep_hours,sleep_quality,waist_cm,chest_cm,hips_cm,arms_cm,mood_score,energy_score,note\n",
    );
    for e in sorted {
        let cat = serde_json::to_string(&e.category)
            .unwrap_or_default()
            .trim_matches('"')
            .to_string();
        let row = [
            csv_escape(&e.id),
            csv_escape(&e.date),
            csv_escape(&e.timestamp),
            csv_escape(&cat),
            opt_f64(e.weight_kg),
            opt_f64(e.body_fat_pct),
            csv_escape(e.weigh_time.as_deref().unwrap_or("")),
            opt_f64(e.calories_in),
            opt_f64(e.protein_g),
            opt_f64(e.carbs_g),
            opt_f64(e.fat_g),
            csv_escape(e.meal_name.as_deref().unwrap_or("")),
            csv_escape(e.exercise_name.as_deref().unwrap_or("")),
            opt_f64(e.duration_min),
            opt_f64(e.calories_burned),
            opt_u32(e.steps),
            opt_f64(e.water_ml),
            opt_f64(e.sleep_hours),
            opt_u8(e.sleep_quality),
            opt_f64(e.waist_cm),
            opt_f64(e.chest_cm),
            opt_f64(e.hips_cm),
            opt_f64(e.arms_cm),
            opt_u8(e.mood_score),
            opt_u8(e.energy_score),
            csv_escape(e.note.as_deref().unwrap_or("")),
        ]
        .join(",");
        out.push_str(&row);
        out.push('\n');
    }
    out
}

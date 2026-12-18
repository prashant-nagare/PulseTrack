use health_core::analytics::{compute_dashboard, preview_profile};
use health_core::crypto::{
    decrypt_envelope, encrypt_envelope, hash_password, sign_session_token, verify_password,
    verify_session_token,
};
use health_core::models::{
    ActivityLevel, CustomTargets, GoalType, LogCategory, LogEntry, Profile, Sex, UnitSystem,
};
use health_core::storage::{delete_log, logs_to_csv, parse_ndjson, serialize_ndjson, upsert_log};

fn sample_profile() -> Profile {
    Profile {
        name: "Alex".into(),
        age: 30,
        sex: Sex::Male,
        height_cm: 178.0,
        start_weight_kg: 85.0,
        goal_weight_kg: 75.0,
        start_date: "2026-11-01".into(),
        target_date: "2027-02-09".into(), // 100 days
        activity_level: ActivityLevel::Moderate,
        goal_type: GoalType::Loss,
        unit_system: UnitSystem::Metric,
        custom_targets: CustomTargets {
            daily_water_l: Some(2.5),
            daily_steps: Some(8000),
            daily_sleep_hrs: Some(7.5),
            weekly_workouts: Some(4),
            goal_waist_cm: Some(82.0),
            daily_protein_g: Some(150.0),
            custom_goal_label: Some("Summer fit".into()),
        },
        created_at: "2026-11-01T08:00:00Z".into(),
        updated_at: "2026-11-01T08:00:00Z".into(),
    }
}

fn weight_log(id: &str, date: &str, weight_kg: f64) -> LogEntry {
    LogEntry {
        id: id.into(),
        date: date.into(),
        timestamp: format!("{date}T08:00:00Z"),
        category: LogCategory::Weight,
        weight_kg: Some(weight_kg),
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
        note: None,
    }
}

#[test]
fn test_preview_and_deficit_math() {
    let p = sample_profile();
    let preview = preview_profile(&p).expect("preview ok");
    // Mifflin-St Jeor: 10*85 + 6.25*178 - 5*30 + 5 = 850 + 1112.5 - 150 + 5 = 1817.5 -> 1818
    assert_eq!(preview.bmr, 1818.0);
    // TDEE = 1817.5 * 1.55 = 2817.125 -> 2817
    assert_eq!(preview.tdee, 2817.0);
    assert_eq!(preview.total_days, 100);
    // Deficit = (85 - 75) * 7700 / 100 = 770 kcal/day
    assert_eq!(preview.planned_daily_deficit, 770.0);
    assert_eq!(preview.daily_calorie_target, 2047.0);
    assert!(preview.safety_warning.is_none());
}

#[test]
fn test_dashboard_dynamics_and_series() {
    let p = sample_profile();
    let mut logs = vec![
        weight_log("1", "2026-11-01", 85.0),
        weight_log("2", "2026-11-11", 83.6),
        weight_log("3", "2026-11-21", 82.0),
        weight_log("4", "2026-12-01", 80.5),
    ];
    let mut cal_log = weight_log("5", "2026-12-01", 80.5);
    cal_log.category = LogCategory::Nutrition;
    cal_log.weight_kg = None;
    cal_log.calories_in = Some(1950.0);
    cal_log.meal_name = Some("Daily total".into());
    logs.push(cal_log);

    let dash = compute_dashboard(&p, &logs, "2026-12-01").expect("dashboard ok");
    assert_eq!(dash.days_elapsed, 30);
    assert_eq!(dash.days_remaining, 70);
    assert_eq!(dash.time_elapsed_pct, 30.0);
    assert_eq!(dash.current_weight_kg, 80.5);
    assert_eq!(dash.progress_pct, 45.0);
    assert_eq!(dash.pace_status, "ahead");
    // Remaining = 5.5 kg over 70 days => 5.5 * 7700 / 70 = 605 kcal/day
    assert_eq!(dash.dynamic_daily_deficit, 605.0);
    assert_eq!(dash.today_consumed, 1950.0);
    assert!(!dash.weight_series.is_empty());
    assert!(!dash.progress_vs_time.is_empty());
    assert_eq!(dash.calorie_series.len(), 30);
    assert_eq!(dash.activity_heatmap.len(), 180);
    assert!(dash.projected_goal_date.is_some());
}

#[test]
fn test_ndjson_csv_roundtrip() {
    let mut logs = Vec::new();
    upsert_log(&mut logs, weight_log("a1", "2026-12-01", 80.2)).unwrap();
    let mut note_entry = weight_log("a2", "2026-12-02", 80.0);
    note_entry.category = LogCategory::Note;
    note_entry.weight_kg = None;
    note_entry.note = Some("Felt \"great\", slept well".into());
    upsert_log(&mut logs, note_entry).unwrap();

    let ndjson = serialize_ndjson(&logs).unwrap();
    let parsed = parse_ndjson(&ndjson);
    assert_eq!(parsed.len(), 2);

    let csv = logs_to_csv(&parsed);
    assert!(csv.contains("\"Felt \"\"great\"\", slept well\""));

    assert!(delete_log(&mut logs, "a1"));
    assert_eq!(logs.len(), 1);
}

#[test]
fn test_crypto_auth_and_aes_gcm() {
    let salt = b"0123456789abcdef";
    let hash = hash_password("StrongPass!99", salt, 2_000);
    assert!(hash.starts_with("pbkdf2_sha256:2000:"));
    assert!(verify_password("StrongPass!99", &hash));
    assert!(!verify_password("WrongPass", &hash));

    // Legacy $-separated hash still verifies cleanly
    let legacy_hash = hash.replace(':', "$");
    assert!(verify_password("StrongPass!99", &legacy_hash));

    let secret = "super-secret-session-signing-key-2026";
    let token = sign_session_token("admin", 2_000_000_000, secret).unwrap();
    assert!(verify_session_token(&token, secret, 1_900_000_000).is_some());
    assert!(verify_session_token(&token, secret, 2_000_000_001).is_none());
    assert!(verify_session_token(&token, "wrong-secret", 1_900_000_000).is_none());

    let enc_key = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    let nonce = [7u8; 12];
    let sealed = encrypt_envelope("hello health ndjson", enc_key, &nonce).unwrap();
    assert!(sealed.starts_with("v1:"));
    let opened = decrypt_envelope(&sealed, enc_key).unwrap();
    assert_eq!(opened, "hello health ndjson");
    assert!(decrypt_envelope(&sealed, "badkey").is_err());
}

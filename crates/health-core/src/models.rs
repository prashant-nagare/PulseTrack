use chrono::NaiveDate;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Sex {
    Male,
    Female,
    Other,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ActivityLevel {
    Sedentary,
    Light,
    Moderate,
    Active,
    VeryActive,
}

impl ActivityLevel {
    pub fn multiplier(self) -> f64 {
        match self {
            ActivityLevel::Sedentary => 1.2,
            ActivityLevel::Light => 1.375,
            ActivityLevel::Moderate => 1.55,
            ActivityLevel::Active => 1.725,
            ActivityLevel::VeryActive => 1.9,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum GoalType {
    Loss,
    Gain,
    Maintain,
    Recomp,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum UnitSystem {
    #[default]
    Metric,
    Imperial,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(default)]
pub struct CustomTargets {
    pub daily_water_l: Option<f64>,
    pub daily_steps: Option<u32>,
    pub daily_sleep_hrs: Option<f64>,
    pub weekly_workouts: Option<u32>,
    pub goal_waist_cm: Option<f64>,
    pub daily_protein_g: Option<f64>,
    pub custom_goal_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile {
    pub name: String,
    pub age: u16,
    pub sex: Sex,
    pub height_cm: f64,
    pub start_weight_kg: f64,
    pub goal_weight_kg: f64,
    pub start_date: String,
    pub target_date: String,
    pub activity_level: ActivityLevel,
    pub goal_type: GoalType,
    #[serde(default)]
    pub unit_system: UnitSystem,
    #[serde(default)]
    pub custom_targets: CustomTargets,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LogCategory {
    Weight,
    Nutrition,
    Exercise,
    Water,
    Sleep,
    Measurement,
    Mood,
    Note,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LogEntry {
    #[serde(default)]
    pub id: String,
    pub date: String,
    #[serde(default)]
    pub timestamp: String,
    pub category: LogCategory,

    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight_kg: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_fat_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weigh_time: Option<String>,

    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calories_in: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub protein_g: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub carbs_g: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fat_g: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meal_name: Option<String>,

    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exercise_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub calories_burned: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steps: Option<u32>,

    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub water_ml: Option<f64>,

    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sleep_hours: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sleep_quality: Option<u8>,

    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub waist_cm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chest_cm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hips_cm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arms_cm: Option<f64>,

    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mood_score: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub energy_score: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

pub fn parse_date(s: &str) -> Result<NaiveDate, String> {
    NaiveDate::parse_from_str(s.trim(), "%Y-%m-%d")
        .map_err(|_| format!("Invalid date '{s}', expected YYYY-MM-DD"))
}

pub fn validate_profile(profile: &Profile) -> Result<(), String> {
    if profile.name.trim().is_empty() {
        return Err("Name cannot be empty".into());
    }
    if profile.age < 10 || profile.age > 120 {
        return Err("Age must be between 10 and 120".into());
    }
    if !(50.0..=260.0).contains(&profile.height_cm) {
        return Err("Height must be between 50 and 260 cm".into());
    }
    if !(20.0..=400.0).contains(&profile.start_weight_kg) {
        return Err("Start weight must be between 20 and 400 kg".into());
    }
    if !(20.0..=400.0).contains(&profile.goal_weight_kg) {
        return Err("Goal weight must be between 20 and 400 kg".into());
    }
    let start = parse_date(&profile.start_date)?;
    let target = parse_date(&profile.target_date)?;
    if target <= start && !matches!(profile.goal_type, GoalType::Maintain | GoalType::Recomp) {
        return Err("Target date must be after start date".into());
    }
    if target < start {
        return Err("Target date cannot be before start date".into());
    }
    if let Some(w) = profile.custom_targets.daily_water_l {
        if !(0.1..=15.0).contains(&w) {
            return Err("Daily water target must be between 0.1 and 15 L".into());
        }
    }
    if let Some(s) = profile.custom_targets.daily_sleep_hrs {
        if !(1.0..=18.0).contains(&s) {
            return Err("Daily sleep target must be between 1 and 18 hours".into());
        }
    }
    if let Some(waist) = profile.custom_targets.goal_waist_cm {
        if !(30.0..=250.0).contains(&waist) {
            return Err("Goal waist must be between 30 and 250 cm".into());
        }
    }
    Ok(())
}

pub fn validate_log_entry(entry: &LogEntry) -> Result<(), String> {
    parse_date(&entry.date)?;
    match entry.category {
        LogCategory::Weight => {
            let w = entry
                .weight_kg
                .ok_or_else(|| "Weight log requires weight_kg".to_string())?;
            if !(20.0..=400.0).contains(&w) {
                return Err("weight_kg must be between 20 and 400".into());
            }
            if let Some(bf) = entry.body_fat_pct {
                if !(2.0..=75.0).contains(&bf) {
                    return Err("body_fat_pct must be between 2 and 75".into());
                }
            }
        }
        LogCategory::Nutrition => {
            let cal = entry
                .calories_in
                .ok_or_else(|| "Nutrition log requires calories_in".to_string())?;
            if !(0.0..=15000.0).contains(&cal) {
                return Err("calories_in must be between 0 and 15000".into());
            }
            for (label, val) in [
                ("protein_g", entry.protein_g),
                ("carbs_g", entry.carbs_g),
                ("fat_g", entry.fat_g),
            ] {
                if let Some(v) = val {
                    if !(0.0..=2000.0).contains(&v) {
                        return Err(format!("{label} must be between 0 and 2000"));
                    }
                }
            }
        }
        LogCategory::Exercise => {
            let has_any = entry.calories_burned.is_some()
                || entry.duration_min.is_some()
                || entry.steps.is_some()
                || entry
                    .exercise_name
                    .as_deref()
                    .map(|s| !s.trim().is_empty())
                    .unwrap_or(false);
            if !has_any {
                return Err("Exercise log requires activity details".into());
            }
            if let Some(cal) = entry.calories_burned {
                if !(0.0..=10000.0).contains(&cal) {
                    return Err("calories_burned must be between 0 and 10000".into());
                }
            }
            if let Some(dur) = entry.duration_min {
                if !(0.0..=1440.0).contains(&dur) {
                    return Err("duration_min must be between 0 and 1440".into());
                }
            }
            if let Some(steps) = entry.steps {
                if steps > 200_000 {
                    return Err("steps must be <= 200000".into());
                }
            }
        }
        LogCategory::Water => {
            let ml = entry
                .water_ml
                .ok_or_else(|| "Water log requires water_ml".to_string())?;
            if !(1.0..=15000.0).contains(&ml) {
                return Err("water_ml must be between 1 and 15000".into());
            }
        }
        LogCategory::Sleep => {
            let hrs = entry
                .sleep_hours
                .ok_or_else(|| "Sleep log requires sleep_hours".to_string())?;
            if !(0.1..=24.0).contains(&hrs) {
                return Err("sleep_hours must be between 0.1 and 24".into());
            }
            if let Some(q) = entry.sleep_quality {
                if !(1..=5).contains(&q) {
                    return Err("sleep_quality must be between 1 and 5".into());
                }
            }
        }
        LogCategory::Measurement => {
            let has_any = [
                entry.waist_cm,
                entry.chest_cm,
                entry.hips_cm,
                entry.arms_cm,
            ]
            .into_iter()
            .any(|v| v.is_some());
            if !has_any {
                return Err("Measurement log requires at least one measurement".into());
            }
            for (label, val) in [
                ("waist_cm", entry.waist_cm),
                ("chest_cm", entry.chest_cm),
                ("hips_cm", entry.hips_cm),
                ("arms_cm", entry.arms_cm),
            ] {
                if let Some(v) = val {
                    if !(10.0..=300.0).contains(&v) {
                        return Err(format!("{label} must be between 10 and 300"));
                    }
                }
            }
        }
        LogCategory::Mood => {
            if entry.mood_score.is_none() && entry.energy_score.is_none() {
                return Err("Mood log requires mood_score or energy_score".into());
            }
            if let Some(m) = entry.mood_score {
                if !(1..=5).contains(&m) {
                    return Err("mood_score must be between 1 and 5".into());
                }
            }
            if let Some(e) = entry.energy_score {
                if !(1..=5).contains(&e) {
                    return Err("energy_score must be between 1 and 5".into());
                }
            }
        }
        LogCategory::Note => {
            let empty = entry
                .note
                .as_deref()
                .map(|s| s.trim().is_empty())
                .unwrap_or(true);
            if empty {
                return Err("Note log requires note text".into());
            }
        }
    }
    Ok(())
}

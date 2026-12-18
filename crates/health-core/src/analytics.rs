use crate::models::{parse_date, GoalType, LogCategory, LogEntry, Profile, Sex};
use chrono::{Duration, NaiveDate};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const KCAL_PER_KG: f64 = 7700.0;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfilePreview {
    pub current_bmi: f64,
    pub bmi_category: String,
    pub goal_bmi: f64,
    pub goal_bmi_category: String,
    pub bmr: f64,
    pub tdee: f64,
    pub total_days: i64,
    pub total_change_kg: f64,
    pub planned_daily_deficit: f64,
    pub daily_calorie_target: f64,
    pub weekly_rate_kg: f64,
    pub safety_warning: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WeightPoint {
    pub date: String,
    pub actual_kg: Option<f64>,
    pub moving_avg_7d: Option<f64>,
    pub ideal_kg: Option<f64>,
    pub projected_kg: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProgressTimePoint {
    pub date: String,
    pub progress_pct: f64,
    pub time_elapsed_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaloriePoint {
    pub date: String,
    pub consumed: f64,
    pub burned: f64,
    pub net: f64,
    pub target: f64,
    pub tdee: f64,
    pub deficit: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LifestylePoint {
    pub date: String,
    pub water_l: f64,
    pub sleep_hours: Option<f64>,
    pub steps: u32,
    pub exercise_min: f64,
    pub waist_cm: Option<f64>,
    pub mood_score: Option<f64>,
    pub energy_score: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Milestone {
    pub id: String,
    pub title: String,
    pub description: String,
    pub achieved: bool,
    pub progress_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardSummary {
    pub today: String,
    pub total_days: i64,
    pub days_elapsed: i64,
    pub days_remaining: i64,
    pub time_elapsed_pct: f64,
    pub is_overdue: bool,

    pub start_weight_kg: f64,
    pub current_weight_kg: f64,
    pub goal_weight_kg: f64,
    pub trend_7d_kg: Option<f64>,
    pub total_change_kg: f64,
    pub remaining_to_goal_kg: f64,
    pub progress_pct: f64,
    pub ideal_weight_today_kg: f64,
    pub delta_vs_ideal_kg: f64,
    pub pace_status: String,

    pub current_bmi: f64,
    pub bmi_category: String,
    pub goal_bmi: f64,
    pub bmr: f64,
    pub tdee: f64,
    pub planned_daily_deficit: f64,
    pub dynamic_daily_deficit: f64,
    pub daily_calorie_target: f64,
    pub dynamic_calorie_target: f64,
    pub safety_warning: Option<String>,

    pub today_consumed: f64,
    pub today_burned: f64,
    pub today_net: f64,
    pub today_remaining: f64,
    pub today_water_l: f64,
    pub today_steps: u32,
    pub today_sleep_hrs: Option<f64>,

    pub avg_7d_consumed: Option<f64>,
    pub avg_7d_deficit: Option<f64>,
    pub avg_7d_water_l: Option<f64>,
    pub avg_7d_sleep_hrs: Option<f64>,
    pub avg_7d_steps: Option<f64>,

    pub weekly_rate_kg: Option<f64>,
    pub projected_goal_date: Option<String>,
    pub days_ahead_or_behind: Option<i64>,

    pub current_streak_days: u32,
    pub longest_streak_days: u32,
    pub total_logged_days: usize,
    pub total_entries: usize,
    pub consistency_30d_pct: f64,

    pub weight_series: Vec<WeightPoint>,
    pub progress_vs_time: Vec<ProgressTimePoint>,
    pub calorie_series: Vec<CaloriePoint>,
    pub activity_heatmap: Vec<(String, u32)>,
    pub lifestyle_series: Vec<LifestylePoint>,
    pub milestones: Vec<Milestone>,
}

fn round1(v: f64) -> f64 {
    (v * 10.0).round() / 10.0
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

pub fn compute_bmi(weight_kg: f64, height_cm: f64) -> f64 {
    let h_m = (height_cm / 100.0).max(0.5);
    round1(weight_kg / (h_m * h_m))
}

pub fn bmi_category(bmi: f64) -> String {
    if bmi < 18.5 {
        "Underweight".into()
    } else if bmi < 25.0 {
        "Normal".into()
    } else if bmi < 30.0 {
        "Overweight".into()
    } else {
        "Obese".into()
    }
}

pub fn compute_bmr(weight_kg: f64, height_cm: f64, age: u16, sex: Sex) -> f64 {
    let offset = match sex {
        Sex::Male => 5.0,
        Sex::Female => -161.0,
        Sex::Other => -78.0,
    };
    (10.0 * weight_kg + 6.25 * height_cm - 5.0 * f64::from(age) + offset).max(800.0)
}

fn safety_check(
    goal_type: GoalType,
    sex: Sex,
    daily_deficit: f64,
    daily_target: f64,
) -> Option<String> {
    let min_kcal = match sex {
        Sex::Female => 1200.0,
        Sex::Male | Sex::Other => 1500.0,
    };
    match goal_type {
        GoalType::Loss => {
            if daily_deficit > 1000.0 {
                return Some(format!(
                    "Required deficit ({:.0} kcal/day) exceeds 1,000 kcal/day (~0.9 kg/week). Consider extending your target date.",
                    daily_deficit
                ));
            }
            if daily_target < min_kcal {
                return Some(format!(
                    "Calculated intake ({:.0} kcal/day) is below the recommended minimum of {:.0} kcal/day.",
                    daily_target, min_kcal
                ));
            }
        }
        GoalType::Gain => {
            if daily_deficit < -900.0 {
                return Some(format!(
                    "Required surplus ({:.0} kcal/day) is aggressive. A 250–500 kcal/day surplus is typically leaner.",
                    -daily_deficit
                ));
            }
        }
        GoalType::Maintain | GoalType::Recomp => {}
    }
    None
}

pub fn preview_profile(profile: &Profile) -> Result<ProfilePreview, String> {
    let start = parse_date(&profile.start_date)?;
    let target = parse_date(&profile.target_date)?;
    let total_days = (target - start).num_days().max(1);

    let current_bmi = compute_bmi(profile.start_weight_kg, profile.height_cm);
    let goal_bmi = compute_bmi(profile.goal_weight_kg, profile.height_cm);
    let bmr = compute_bmr(
        profile.start_weight_kg,
        profile.height_cm,
        profile.age,
        profile.sex,
    );
    let tdee = bmr * profile.activity_level.multiplier();

    let total_change_kg = profile.goal_weight_kg - profile.start_weight_kg;
    let planned_daily_deficit = match profile.goal_type {
        GoalType::Maintain => 0.0,
        _ => (profile.start_weight_kg - profile.goal_weight_kg) * KCAL_PER_KG / (total_days as f64),
    };
    let daily_calorie_target = (tdee - planned_daily_deficit).max(800.0);
    let weekly_rate_kg = (total_change_kg / (total_days as f64)) * 7.0;
    let safety_warning = safety_check(
        profile.goal_type,
        profile.sex,
        planned_daily_deficit,
        daily_calorie_target,
    );

    Ok(ProfilePreview {
        current_bmi,
        bmi_category: bmi_category(current_bmi),
        goal_bmi,
        goal_bmi_category: bmi_category(goal_bmi),
        bmr: bmr.round(),
        tdee: tdee.round(),
        total_days,
        total_change_kg: round2(total_change_kg),
        planned_daily_deficit: planned_daily_deficit.round(),
        daily_calorie_target: daily_calorie_target.round(),
        weekly_rate_kg: round2(weekly_rate_kg),
        safety_warning,
    })
}

fn ols_slope_per_day(points: &[(NaiveDate, f64)], base: NaiveDate) -> Option<(f64, f64)> {
    if points.len() < 2 {
        return None;
    }
    let n = points.len() as f64;
    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    for (d, y) in points {
        let x = (*d - base).num_days() as f64;
        sum_x += x;
        sum_y += *y;
    }
    let mean_x = sum_x / n;
    let mean_y = sum_y / n;
    let mut num = 0.0;
    let mut den = 0.0;
    for (d, y) in points {
        let dx = ((*d - base).num_days() as f64) - mean_x;
        let dy = *y - mean_y;
        num += dx * dy;
        den += dx * dx;
    }
    if den.abs() < 1e-9 {
        return None;
    }
    let slope = num / den;
    let intercept = mean_y - slope * mean_x;
    Some((slope, intercept))
}

fn compute_progress_pct(profile: &Profile, current_kg: f64) -> f64 {
    let diff = profile.goal_weight_kg - profile.start_weight_kg;
    if diff.abs() < 0.05 {
        let dist = (current_kg - profile.goal_weight_kg).abs();
        return if dist <= 0.5 {
            100.0
        } else {
            (100.0 - dist * 10.0).clamp(0.0, 100.0)
        };
    }
    let achieved = current_kg - profile.start_weight_kg;
    ((achieved / diff) * 100.0).clamp(-50.0, 125.0)
}

fn is_goal_achieved(profile: &Profile, current_kg: f64) -> bool {
    match profile.goal_type {
        GoalType::Loss => current_kg <= profile.goal_weight_kg + 0.05,
        GoalType::Gain => current_kg >= profile.goal_weight_kg - 0.05,
        GoalType::Maintain | GoalType::Recomp => {
            (current_kg - profile.goal_weight_kg).abs() <= 0.4
        }
    }
}

pub fn compute_dashboard(
    profile: &Profile,
    logs: &[LogEntry],
    today_str: &str,
) -> Result<DashboardSummary, String> {
    let start_date = parse_date(&profile.start_date)?;
    let target_date = parse_date(&profile.target_date)?;
    let today = parse_date(today_str)?;

    let total_days = (target_date - start_date).num_days().max(1);
    let raw_elapsed = (today - start_date).num_days();
    let days_elapsed = raw_elapsed.clamp(0, total_days);
    let days_remaining = (target_date - today).num_days().max(0);
    let is_overdue = today > target_date;
    let time_elapsed_pct = round1((days_elapsed as f64 / total_days as f64) * 100.0);

    // Aggregate logs per day
    let mut weight_by_day: BTreeMap<NaiveDate, f64> = BTreeMap::new();
    let mut calories_in_by_day: BTreeMap<NaiveDate, f64> = BTreeMap::new();
    let mut calories_burned_by_day: BTreeMap<NaiveDate, f64> = BTreeMap::new();
    let mut steps_by_day: BTreeMap<NaiveDate, u32> = BTreeMap::new();
    let mut exercise_min_by_day: BTreeMap<NaiveDate, f64> = BTreeMap::new();
    let mut water_by_day: BTreeMap<NaiveDate, f64> = BTreeMap::new();
    let mut sleep_by_day: BTreeMap<NaiveDate, Vec<f64>> = BTreeMap::new();
    let mut waist_by_day: BTreeMap<NaiveDate, f64> = BTreeMap::new();
    let mut mood_by_day: BTreeMap<NaiveDate, Vec<f64>> = BTreeMap::new();
    let mut energy_by_day: BTreeMap<NaiveDate, Vec<f64>> = BTreeMap::new();
    let mut entries_per_day: BTreeMap<NaiveDate, u32> = BTreeMap::new();
    let mut logged_dates: BTreeSet<NaiveDate> = BTreeSet::new();

    for entry in logs {
        let Ok(d) = parse_date(&entry.date) else {
            continue;
        };
        logged_dates.insert(d);
        *entries_per_day.entry(d).or_insert(0) += 1;

        if let Some(w) = entry.weight_kg {
            weight_by_day.insert(d, w);
        }
        if let Some(cal) = entry.calories_in {
            *calories_in_by_day.entry(d).or_insert(0.0) += cal;
        }
        if let Some(burned) = entry.calories_burned {
            *calories_burned_by_day.entry(d).or_insert(0.0) += burned;
        }
        if let Some(steps) = entry.steps {
            *steps_by_day.entry(d).or_insert(0) += steps;
        }
        if let Some(dur) = entry.duration_min {
            *exercise_min_by_day.entry(d).or_insert(0.0) += dur;
        }
        if let Some(ml) = entry.water_ml {
            *water_by_day.entry(d).or_insert(0.0) += ml / 1000.0;
        }
        if let Some(hrs) = entry.sleep_hours {
            sleep_by_day.entry(d).or_default().push(hrs);
        }
        if let Some(waist) = entry.waist_cm {
            waist_by_day.insert(d, waist);
        }
        if let Some(m) = entry.mood_score {
            mood_by_day.entry(d).or_default().push(f64::from(m));
        }
        if let Some(e) = entry.energy_score {
            energy_by_day.entry(d).or_default().push(f64::from(e));
        }
    }

    // Weight metrics
    let current_weight_kg = weight_by_day
        .iter()
        .rev()
        .find(|(d, _)| **d <= today)
        .map(|(_, w)| *w)
        .or_else(|| weight_by_day.values().next_back().copied())
        .unwrap_or(profile.start_weight_kg);

    let trend_window_start = today - Duration::days(6);
    let recent_weights: Vec<f64> = weight_by_day
        .range(trend_window_start..=today)
        .map(|(_, w)| *w)
        .collect();
    let trend_7d_kg = if recent_weights.is_empty() {
        None
    } else {
        Some(round2(
            recent_weights.iter().sum::<f64>() / (recent_weights.len() as f64),
        ))
    };

    let total_change_kg = round2(current_weight_kg - profile.start_weight_kg);
    let remaining_to_goal_kg = round2(current_weight_kg - profile.goal_weight_kg);
    let progress_pct = round1(compute_progress_pct(profile, current_weight_kg));

    let ideal_weight_today_kg = round2(
        profile.start_weight_kg
            + (profile.goal_weight_kg - profile.start_weight_kg)
                * (days_elapsed as f64 / total_days as f64),
    );
    let delta_vs_ideal_kg = round2(current_weight_kg - ideal_weight_today_kg);

    let goal_done = is_goal_achieved(profile, current_weight_kg);
    let pace_status = if goal_done {
        "achieved".to_string()
    } else {
        match profile.goal_type {
            GoalType::Loss => {
                if current_weight_kg <= ideal_weight_today_kg - 0.3 {
                    "ahead"
                } else if current_weight_kg <= ideal_weight_today_kg + 0.5 {
                    "on_track"
                } else {
                    "behind"
                }
            }
            GoalType::Gain => {
                if current_weight_kg >= ideal_weight_today_kg + 0.3 {
                    "ahead"
                } else if current_weight_kg >= ideal_weight_today_kg - 0.5 {
                    "on_track"
                } else {
                    "behind"
                }
            }
            GoalType::Maintain | GoalType::Recomp => {
                if (current_weight_kg - profile.goal_weight_kg).abs() <= 0.7 {
                    "on_track"
                } else {
                    "behind"
                }
            }
        }
        .to_string()
    };

    // Metabolic & Calorie deficit math using current weight
    let current_bmi = compute_bmi(current_weight_kg, profile.height_cm);
    let goal_bmi = compute_bmi(profile.goal_weight_kg, profile.height_cm);
    let bmr = compute_bmr(current_weight_kg, profile.height_cm, profile.age, profile.sex);
    let tdee = bmr * profile.activity_level.multiplier();

    let planned_daily_deficit = match profile.goal_type {
        GoalType::Maintain => 0.0,
        _ => (profile.start_weight_kg - profile.goal_weight_kg) * KCAL_PER_KG / (total_days as f64),
    };
    let dynamic_daily_deficit = if goal_done || matches!(profile.goal_type, GoalType::Maintain) {
        0.0
    } else {
        let denom = days_remaining.max(1) as f64;
        (current_weight_kg - profile.goal_weight_kg) * KCAL_PER_KG / denom
    };
    let daily_calorie_target = (tdee - planned_daily_deficit).max(800.0);
    let dynamic_calorie_target = (tdee - dynamic_daily_deficit).max(800.0);
    let safety_warning = if goal_done {
        None
    } else {
        safety_check(
            profile.goal_type,
            profile.sex,
            dynamic_daily_deficit,
            dynamic_calorie_target,
        )
    };

    // Today's logs
    let today_consumed = calories_in_by_day.get(&today).copied().unwrap_or(0.0);
    let today_burned = calories_burned_by_day.get(&today).copied().unwrap_or(0.0);
    let today_net = today_consumed - today_burned;
    let today_remaining = dynamic_calorie_target.round() - today_net;
    let today_water_l = round2(water_by_day.get(&today).copied().unwrap_or(0.0));
    let today_steps = steps_by_day.get(&today).copied().unwrap_or(0);
    let today_sleep_hrs = sleep_by_day
        .get(&today)
        .filter(|v| !v.is_empty())
        .map(|v| round1(v.iter().sum::<f64>() / v.len() as f64));

    // 7-day nutrition / lifestyle averages
    let cal_7d: Vec<f64> = (0..7)
        .filter_map(|offset| {
            let d = today - Duration::days(offset);
            calories_in_by_day.get(&d).copied()
        })
        .collect();
    let avg_7d_consumed = if cal_7d.is_empty() {
        None
    } else {
        Some((cal_7d.iter().sum::<f64>() / cal_7d.len() as f64).round())
    };
    let avg_7d_deficit = if cal_7d.is_empty() {
        None
    } else {
        let mut sum_def = 0.0;
        let mut count = 0usize;
        for offset in 0..7 {
            let d = today - Duration::days(offset);
            if let Some(c_in) = calories_in_by_day.get(&d) {
                let c_out = calories_burned_by_day.get(&d).copied().unwrap_or(0.0);
                sum_def += tdee + c_out - *c_in;
                count += 1;
            }
        }
        Some((sum_def / count as f64).round())
    };

    let water_7d: Vec<f64> = (0..7)
        .filter_map(|o| water_by_day.get(&(today - Duration::days(o))).copied())
        .collect();
    let avg_7d_water_l = (!water_7d.is_empty())
        .then(|| round2(water_7d.iter().sum::<f64>() / water_7d.len() as f64));

    let sleep_7d: Vec<f64> = (0..7)
        .filter_map(|o| {
            sleep_by_day
                .get(&(today - Duration::days(o)))
                .filter(|v| !v.is_empty())
                .map(|v| v.iter().sum::<f64>() / v.len() as f64)
        })
        .collect();
    let avg_7d_sleep_hrs = (!sleep_7d.is_empty())
        .then(|| round1(sleep_7d.iter().sum::<f64>() / sleep_7d.len() as f64));

    let steps_7d: Vec<f64> = (0..7)
        .filter_map(|o| {
            steps_by_day
                .get(&(today - Duration::days(o)))
                .map(|s| f64::from(*s))
        })
        .collect();
    let avg_7d_steps = (!steps_7d.is_empty())
        .then(|| (steps_7d.iter().sum::<f64>() / steps_7d.len() as f64).round());

    // OLS slope & projected goal date
    let recent_pts: Vec<(NaiveDate, f64)> = weight_by_day
        .range((today - Duration::days(29))..=today)
        .map(|(d, w)| (*d, *w))
        .collect();
    let all_pts: Vec<(NaiveDate, f64)> = weight_by_day.iter().map(|(d, w)| (*d, *w)).collect();
    let regression_pts = if recent_pts.len() >= 2 {
        &recent_pts
    } else {
        &all_pts
    };

    let regression = ols_slope_per_day(regression_pts, start_date);
    let weekly_rate_kg = regression.map(|(slope, _)| round2(slope * 7.0));

    let mut projected_goal_date: Option<String> = None;
    let mut days_ahead_or_behind: Option<i64> = None;
    if goal_done {
        projected_goal_date = Some(today.format("%Y-%m-%d").to_string());
        days_ahead_or_behind = Some((target_date - today).num_days());
    } else if let Some((slope, _)) = regression {
        let moving_right_way = match profile.goal_type {
            GoalType::Loss => slope < -0.002,
            GoalType::Gain => slope > 0.002,
            GoalType::Maintain | GoalType::Recomp => false,
        };
        if moving_right_way {
            let days_needed = ((profile.goal_weight_kg - current_weight_kg) / slope).ceil() as i64;
            if (0..=1825).contains(&days_needed) {
                let est_date = today + Duration::days(days_needed);
                projected_goal_date = Some(est_date.format("%Y-%m-%d").to_string());
                days_ahead_or_behind = Some((target_date - est_date).num_days());
            }
        }
    }

    // Streaks
    let mut current_streak_days: u32 = 0;
    let mut cursor = if logged_dates.contains(&today) {
        today
    } else {
        today - Duration::days(1)
    };
    while logged_dates.contains(&cursor) {
        current_streak_days += 1;
        cursor -= Duration::days(1);
    }

    let mut longest_streak_days: u32 = 0;
    let mut run: u32 = 0;
    let mut prev_d: Option<NaiveDate> = None;
    for &d in &logged_dates {
        if let Some(p) = prev_d {
            if d == p + Duration::days(1) {
                run += 1;
            } else {
                run = 1;
            }
        } else {
            run = 1;
        }
        longest_streak_days = longest_streak_days.max(run);
        prev_d = Some(d);
    }

    let logged_30d = (0..30)
        .filter(|o| logged_dates.contains(&(today - Duration::days(*o))))
        .count();
    let consistency_30d_pct = round1((logged_30d as f64 / 30.0) * 100.0);

    // Weight series from start_date to max(target_date, today)
    let series_end = target_date.max(today);
    let first_logged = weight_by_day.keys().next().copied().unwrap_or(start_date);
    let series_start = start_date.min(first_logged);
    let span_days = (series_end - series_start).num_days().max(1);
    let step = if span_days > 365 {
        (span_days / 240).max(1)
    } else {
        1
    };

    let mut timeline_dates: BTreeSet<NaiveDate> = BTreeSet::new();
    let mut d = series_start;
    while d <= series_end {
        timeline_dates.insert(d);
        d += Duration::days(step);
    }
    timeline_dates.insert(start_date);
    timeline_dates.insert(today);
    timeline_dates.insert(target_date);
    timeline_dates.insert(series_end);
    for &wd in weight_by_day.keys() {
        timeline_dates.insert(wd);
    }

    let fallback_slope = if !goal_done && days_remaining > 0 {
        (profile.goal_weight_kg - current_weight_kg) / (days_remaining as f64)
    } else {
        0.0
    };
    let proj_slope = regression
        .map(|(s, _)| match profile.goal_type {
            GoalType::Loss if s < -0.002 => s,
            GoalType::Gain if s > 0.002 => s,
            _ => fallback_slope,
        })
        .unwrap_or(fallback_slope);

    let mut weight_series = Vec::with_capacity(timeline_dates.len());
    for td in timeline_dates {
        let actual_kg = weight_by_day.get(&td).copied();

        let moving_avg_7d = if td <= today {
            let win_start = td - Duration::days(6);
            let vals: Vec<f64> = weight_by_day.range(win_start..=td).map(|(_, w)| *w).collect();
            if vals.is_empty() {
                None
            } else {
                Some(round2(vals.iter().sum::<f64>() / vals.len() as f64))
            }
        } else {
            None
        };

        let ideal_kg = if td >= start_date && td <= target_date {
            let frac = (td - start_date).num_days() as f64 / total_days as f64;
            Some(round2(
                profile.start_weight_kg + (profile.goal_weight_kg - profile.start_weight_kg) * frac,
            ))
        } else {
            None
        };

        let projected_kg = if td >= today && td <= series_end && !goal_done {
            let dt = (td - today).num_days() as f64;
            let raw_p = current_weight_kg + proj_slope * dt;
            let clamped = match profile.goal_type {
                GoalType::Loss => raw_p.max(profile.goal_weight_kg - 2.0),
                GoalType::Gain => raw_p.min(profile.goal_weight_kg + 2.0),
                GoalType::Maintain | GoalType::Recomp => raw_p,
            };
            Some(round2(clamped))
        } else if td == today {
            Some(round2(current_weight_kg))
        } else {
            None
        };

        weight_series.push(WeightPoint {
            date: td.format("%Y-%m-%d").to_string(),
            actual_kg,
            moving_avg_7d,
            ideal_kg,
            projected_kg,
        });
    }

    // Progress vs Time Elapsed series
    let mut pvt_dates: BTreeSet<NaiveDate> = weight_by_day.keys().copied().collect();
    pvt_dates.insert(start_date);
    pvt_dates.insert(today);
    let mut latest_w = profile.start_weight_kg;
    let mut progress_vs_time = Vec::new();
    for pd in pvt_dates {
        if pd > today {
            continue;
        }
        if let Some(w) = weight_by_day.get(&pd) {
            latest_w = *w;
        }
        let elapsed_frac = ((pd - start_date).num_days().clamp(0, total_days) as f64) / (total_days as f64);
        progress_vs_time.push(ProgressTimePoint {
            date: pd.format("%Y-%m-%d").to_string(),
            progress_pct: round1(compute_progress_pct(profile, latest_w)),
            time_elapsed_pct: round1(elapsed_frac * 100.0),
        });
    }

    // Calorie series (last 30 days)
    let mut calorie_series = Vec::with_capacity(30);
    for offset in (0..30).rev() {
        let cd = today - Duration::days(offset);
        let consumed = calories_in_by_day.get(&cd).copied().unwrap_or(0.0);
        let burned = calories_burned_by_day.get(&cd).copied().unwrap_or(0.0);
        let net = consumed - burned;
        let deficit = if consumed > 0.0 || burned > 0.0 {
            (tdee + burned - consumed).round()
        } else {
            0.0
        };
        calorie_series.push(CaloriePoint {
            date: cd.format("%Y-%m-%d").to_string(),
            consumed: consumed.round(),
            burned: burned.round(),
            net: net.round(),
            target: dynamic_calorie_target.round(),
            tdee: tdee.round(),
            deficit,
        });
    }

    // Activity heatmap (last 180 days)
    let mut activity_heatmap = Vec::with_capacity(180);
    for offset in (0..180).rev() {
        let hd = today - Duration::days(offset);
        let count = entries_per_day.get(&hd).copied().unwrap_or(0);
        activity_heatmap.push((hd.format("%Y-%m-%d").to_string(), count));
    }

    // Lifestyle series (last 30 days)
    let mut lifestyle_series = Vec::with_capacity(30);
    for offset in (0..30).rev() {
        let ld = today - Duration::days(offset);
        let water_l = round2(water_by_day.get(&ld).copied().unwrap_or(0.0));
        let sleep_hours = sleep_by_day
            .get(&ld)
            .filter(|v| !v.is_empty())
            .map(|v| round1(v.iter().sum::<f64>() / v.len() as f64));
        let steps = steps_by_day.get(&ld).copied().unwrap_or(0);
        let exercise_min = round1(exercise_min_by_day.get(&ld).copied().unwrap_or(0.0));
        let waist_cm = waist_by_day.get(&ld).copied().map(round1);
        let mood_score = mood_by_day
            .get(&ld)
            .filter(|v| !v.is_empty())
            .map(|v| round1(v.iter().sum::<f64>() / v.len() as f64));
        let energy_score = energy_by_day
            .get(&ld)
            .filter(|v| !v.is_empty())
            .map(|v| round1(v.iter().sum::<f64>() / v.len() as f64));
        lifestyle_series.push(LifestylePoint {
            date: ld.format("%Y-%m-%d").to_string(),
            water_l,
            sleep_hours,
            steps,
            exercise_min,
            waist_cm,
            mood_score,
            energy_score,
        });
    }

    // Milestones
    let clamped_prog = progress_pct.clamp(0.0, 100.0);
    let has_weight_log = logs.iter().any(|l| l.category == LogCategory::Weight);
    let milestones = vec![
        Milestone {
            id: "first_checkin".into(),
            title: "First Weigh-In".into(),
            description: "Log your very first weight entry".into(),
            achieved: has_weight_log,
            progress_pct: if has_weight_log { 100.0 } else { 0.0 },
        },
        Milestone {
            id: "streak_7".into(),
            title: "7-Day Streak".into(),
            description: "Log health metrics for 7 consecutive days".into(),
            achieved: longest_streak_days >= 7,
            progress_pct: round1(((longest_streak_days as f64 / 7.0) * 100.0).min(100.0)),
        },
        Milestone {
            id: "quarter_goal".into(),
            title: "25% Milestone".into(),
            description: "Reach a quarter of your target transformation".into(),
            achieved: clamped_prog >= 25.0,
            progress_pct: round1(((clamped_prog / 25.0) * 100.0).min(100.0)),
        },
        Milestone {
            id: "half_goal".into(),
            title: "Halfway There".into(),
            description: "Reach 50% of your weight goal".into(),
            achieved: clamped_prog >= 50.0,
            progress_pct: round1(((clamped_prog / 50.0) * 100.0).min(100.0)),
        },
        Milestone {
            id: "streak_30".into(),
            title: "30-Day Consistency".into(),
            description: "Maintain a 30-day logging streak".into(),
            achieved: longest_streak_days >= 30,
            progress_pct: round1(((longest_streak_days as f64 / 30.0) * 100.0).min(100.0)),
        },
        Milestone {
            id: "goal_reached".into(),
            title: "Goal Achieved".into(),
            description: "Hit your target weight goal".into(),
            achieved: goal_done,
            progress_pct: round1(clamped_prog),
        },
    ];

    Ok(DashboardSummary {
        today: today.format("%Y-%m-%d").to_string(),
        total_days,
        days_elapsed,
        days_remaining,
        time_elapsed_pct,
        is_overdue,
        start_weight_kg: round2(profile.start_weight_kg),
        current_weight_kg: round2(current_weight_kg),
        goal_weight_kg: round2(profile.goal_weight_kg),
        trend_7d_kg,
        total_change_kg,
        remaining_to_goal_kg,
        progress_pct,
        ideal_weight_today_kg,
        delta_vs_ideal_kg,
        pace_status,
        current_bmi,
        bmi_category: bmi_category(current_bmi),
        goal_bmi,
        bmr: bmr.round(),
        tdee: tdee.round(),
        planned_daily_deficit: planned_daily_deficit.round(),
        dynamic_daily_deficit: dynamic_daily_deficit.round(),
        daily_calorie_target: daily_calorie_target.round(),
        dynamic_calorie_target: dynamic_calorie_target.round(),
        safety_warning,
        today_consumed: today_consumed.round(),
        today_burned: today_burned.round(),
        today_net: today_net.round(),
        today_remaining: today_remaining.round(),
        today_water_l,
        today_steps,
        today_sleep_hrs,
        avg_7d_consumed,
        avg_7d_deficit,
        avg_7d_water_l,
        avg_7d_sleep_hrs,
        avg_7d_steps,
        weekly_rate_kg,
        projected_goal_date,
        days_ahead_or_behind,
        current_streak_days,
        longest_streak_days,
        total_logged_days: logged_dates.len(),
        total_entries: logs.len(),
        consistency_30d_pct,
        weight_series,
        progress_vs_time,
        calorie_series,
        activity_heatmap,
        lifestyle_series,
        milestones,
    })
}

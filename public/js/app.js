import { api } from "./api.js";
import {
  getHealthConnectStatus,
  hasHealthConnectBridge,
  requestHealthConnectPermissions,
  syncHealthConnect,
} from "./health-connect.js";
import {
  checkForUpdate,
  getCurrentVersion,
  isDontRemindEnabled,
  openReleaseUrl,
  setDontRemind,
} from "./updater.js";
import {
  renderCalorieChart,
  renderHeatmapChart,
  renderLifestyleChart,
  renderProgressTimeChart,
  renderWeightChart,
} from "./charts.js";
import {
  addDays,
  cmToFtIn,
  formatSignedWeight,
  formatWeight,
  ftInToCm,
  isImperial,
  todayLocalDate,
  weightFromInput,
  weightToDisplay,
  weightUnit,
} from "./units.js";

const state = {
  auth: null,
  profile: null,
  dashboard: null,
  logs: [],
  activeView: "dashboard",
  unitSystem: localStorage.getItem("ht_units") || "metric",
  theme: localStorage.getItem("ht_theme") || "dark",
  weightRange: "full",
  lifestyleMetric: "water",
  activeLogCat: "weight",
  pendingDeleteId: null,
};

const $ = (id) => document.getElementById(id);

function showToast(msg, isError = false) {
  const wrap = $("toast-container");
  const el = document.createElement("div");
  el.className = `toast${isError ? " error" : ""}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

function applyTheme(theme) {
  state.theme = theme;
  localStorage.setItem("ht_theme", theme);
  document.documentElement.setAttribute("data-theme", theme);
  const label = theme === "dark" ? "Theme: Dark" : "Theme: Light";
  if ($("theme-toggle-label")) $("theme-toggle-label").textContent = label;
  reRenderCharts();
}

function applyUnits(unitSystem) {
  state.unitSystem = unitSystem;
  localStorage.setItem("ht_units", unitSystem);
  const wUnit = weightUnit(unitSystem);
  if ($("unit-toggle-label")) {
    $("unit-toggle-label").textContent = isImperial(unitSystem) ? "Units: Imperial" : "Units: Metric";
  }
  if ($("onb-unit-toggle")) {
    $("onb-unit-toggle").textContent = isImperial(unitSystem) ? "Imperial (lbs/ft)" : "Metric (kg/cm)";
  }
  if ($("ob-start-weight-label")) $("ob-start-weight-label").textContent = `Current Weight (${wUnit})`;
  if ($("ob-goal-weight-label")) $("ob-goal-weight-label").textContent = `Goal Weight (${wUnit})`;
  if ($("st-start-weight-label")) $("st-start-weight-label").textContent = `Start Weight (${wUnit})`;
  if ($("st-goal-weight-label")) $("st-goal-weight-label").textContent = `Goal Weight (${wUnit})`;
  if ($("lf-weight-label")) $("lf-weight-label").textContent = `Weight (${wUnit})`;

  const imp = isImperial(unitSystem);
  $("ob-height-metric-wrap")?.classList.toggle("hidden", imp);
  $("ob-height-imp-wrap")?.classList.toggle("hidden", !imp);

  if (state.dashboard) renderDashboard();
  if (state.logs.length) renderLogsList();
}

function showShell(name) {
  $("loading-view").classList.add("hidden");
  $("login-view").classList.add("hidden");
  $("onboarding-view").classList.add("hidden");
  $("app-shell").classList.add("hidden");
  $(name).classList.remove("hidden");
}

function switchView(view) {
  state.activeView = view;
  const headings = {
    dashboard: ["Dashboard", "Real-time metabolic metrics, calorie deficit & timeline"],
    logs: ["Logs & History", "Record weigh-ins, meals, workouts, water & habits"],
    analytics: ["Trends & Simulator", "Long-term consistency heatmap & deficit simulator"],
    goals: ["Goals & Data", "Update targets, units, and text-file backups"],
  };
  const [title, sub] = headings[view] || headings.dashboard;
  $("view-heading").textContent = title;
  $("view-subheading").textContent = sub;

  document.querySelectorAll(".view-section").forEach((el) => el.classList.add("hidden"));
  $(`view-${view}`).classList.remove("hidden");

  document.querySelectorAll(".nav-item, .mob-item").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === view);
  });

  if (view === "logs") loadLogs();
  if (view === "analytics") {
    renderLifestyleChart(state.dashboard, state.lifestyleMetric);
    renderHeatmapChart(state.dashboard);
    updateSimulator();
  }
  if (view === "dashboard") {
    reRenderCharts();
  }
}

function reRenderCharts() {
  if (!state.dashboard) return;
  if (state.activeView === "dashboard") {
    renderWeightChart(state.dashboard, state.unitSystem, state.weightRange);
    renderProgressTimeChart(state.dashboard);
    renderCalorieChart(state.dashboard);
  } else if (state.activeView === "analytics") {
    renderLifestyleChart(state.dashboard, state.lifestyleMetric);
    renderHeatmapChart(state.dashboard);
  }
}

function updateSyncBadge() {
  const labelEl = $("sync-status-label");
  const local = api.isLocalMode();
  if (labelEl) {
    if (local) {
      labelEl.textContent = "Local Storage";
    } else {
      const pending = api.getPendingSyncCount();
      if (!navigator.onLine) {
        labelEl.textContent = pending > 0 ? `Offline (${pending})` : "Offline";
      } else if (pending > 0) {
        labelEl.textContent = `Sync (${pending})`;
      } else {
        labelEl.textContent = "Synced";
      }
    }
  }
  const logoutText = local ? "Switch Mode" : "Sign Out";
  if ($("logout-label")) $("logout-label").textContent = logoutText;
  if ($("onb-logout-btn")) $("onb-logout-btn").textContent = logoutText;

  if ($("st-mode-badge")) {
    $("st-mode-badge").textContent = local ? "Local On-Device" : "Cloud Sync";
  }
  if ($("st-cloud-controls")) {
    $("st-cloud-controls").classList.toggle("hidden", local);
  }
  if ($("switch-storage-mode-btn")) {
    $("switch-storage-mode-btn").textContent = local
      ? "Switch to Cloud Sync (Login)"
      : "Switch to Local Only Mode";
  }
}

function applyAuthModeUi(mode) {
  const clean = api.setStorageMode(mode);
  const local = clean === "local";
  document.querySelectorAll("#storage-mode-tabs .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.mode === clean);
  });
  $("local-mode-panel")?.classList.toggle("hidden", !local);
  $("login-form")?.classList.toggle("hidden", local);
  if (local) {
    $("auth-unconfigured-banner")?.classList.add("hidden");
  }
  updateSyncBadge();
}

async function runSync(silent = false) {
  if (api.isLocalMode()) {
    if (!silent) switchView("goals");
    return;
  }
  try {
    updateSyncBadge();
    const res = await api.syncOfflineQueue(todayLocalDate());
    if (res?.profile && res?.dashboard) {
      state.profile = res.profile;
      state.dashboard = res.dashboard;
      renderDashboard();
      populateSettingsForm();
    }
    if (state.activeView === "logs" && Array.isArray(res?.logs)) {
      await loadLogs();
    }
    updateSyncBadge();
    if (!silent) {
      const n = (res?.synced_upserts || 0) + (res?.synced_deletes || 0);
      showToast(n > 0 ? `Synced ${n} pending change(s) with cloud` : "Cloud data is up to date");
    }
  } catch (err) {
    updateSyncBadge();
    if (!silent) showToast(err.message || "Sync failed", true);
  }
}

async function enterAuthenticatedFlow() {
  const status = await api.authStatus();
  state.auth = status;

  if (!api.isLocalMode() && !status.configured) {
    $("auth-unconfigured-banner").classList.remove("hidden");
    showShell("login-view");
    return;
  }
  if (!api.isLocalMode() && !status.authenticated) {
    showShell("login-view");
    return;
  }
  if (!status.has_profile) {
    initOnboardingDefaults();
    showShell("onboarding-view");
    await refreshOnboardingPreview();
    return;
  }
  if (!api.isLocalMode() && api.getPendingSyncCount() > 0 && navigator.onLine) {
    await runSync(true);
  }
  await loadDashboard();
  showShell("app-shell");
  switchView("dashboard");
  if (hasHealthConnectBridge() && localStorage.getItem("ht_hc_autosync") !== "false") {
    runHealthConnectSync(true);
  }
}

async function bootstrap() {
  applyTheme(state.theme);
  applyUnits(state.unitSystem);
  applyAuthModeUi(api.getStorageMode());

  if (api.isNativeApp()) {
    $("native-server-wrap")?.classList.remove("hidden");
  }
  if ($("login-server-url")) {
    $("login-server-url").value = api.getApiBase() || "https://mypulsetrack.netlify.app";
  }
  if ($("st-server-url")) {
    $("st-server-url").value = api.getApiBase() || window.location.origin;
  }
  updateSyncBadge();

  try {
    await enterAuthenticatedFlow();
  } catch (err) {
    showShell("login-view");
    showToast(err.message || "Connection error", true);
  }

  initUpdaterUi();
  initHealthConnectUi();
  checkAndPromptUpdate(false);
}

/* ==================== LOGIN ==================== */
document.querySelectorAll("#storage-mode-tabs .seg-btn").forEach((btn) =>
  btn.addEventListener("click", () => applyAuthModeUi(btn.dataset.mode))
);

$("local-open-btn")?.addEventListener("click", async () => {
  applyAuthModeUi("local");
  try {
    await enterAuthenticatedFlow();
  } catch (err) {
    showToast(err.message || "Failed to start local mode", true);
  }
});

$("switch-storage-mode-btn")?.addEventListener("click", async () => {
  const next = api.isLocalMode() ? "cloud" : "local";
  applyAuthModeUi(next);
  state.profile = null;
  state.dashboard = null;
  state.logs = [];
  if (next === "cloud") {
    try {
      await enterAuthenticatedFlow();
    } catch {
      showShell("login-view");
    }
  } else {
    await enterAuthenticatedFlow();
    showToast("Switched to Local On-Device storage");
  }
});

$("toggle-pw-vis").addEventListener("click", () => {
  const input = $("login-password");
  const isPw = input.type === "password";
  input.type = isPw ? "text" : "password";
  $("toggle-pw-vis").textContent = isPw ? "Hide" : "Show";
});

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("login-error").classList.add("hidden");
  $("login-submit").disabled = true;
  if (api.isNativeApp() && $("login-server-url")) {
    api.setApiBase($("login-server-url").value);
  }
  try {
    const res = await api.login(
      $("login-username").value.trim(),
      $("login-password").value,
      $("login-remember").checked
    );
    $("login-password").value = "";
    if (!res.has_profile) {
      initOnboardingDefaults();
      showShell("onboarding-view");
      await refreshOnboardingPreview();
    } else {
      await loadDashboard();
      showShell("app-shell");
      switchView("dashboard");
    }
  } catch (err) {
    $("login-error").textContent = err.message;
    $("login-error").classList.remove("hidden");
  } finally {
    $("login-submit").disabled = false;
  }
});

async function handleLogout() {
  await api.logout();
  state.profile = null;
  state.dashboard = null;
  state.logs = [];
  applyAuthModeUi(api.getStorageMode());
  showShell("login-view");
}

$("logout-btn").addEventListener("click", handleLogout);
$("onb-logout-btn").addEventListener("click", handleLogout);

/* ==================== ONBOARDING ==================== */
function initOnboardingDefaults() {
  const today = todayLocalDate();
  $("ob-start-date").value = today;
  $("ob-target-date").value = addDays(today, 90);
}

function setWizardStep(stepNum) {
  document.querySelectorAll(".wizard-step").forEach((el) => {
    el.classList.toggle("hidden", Number(el.dataset.step) !== stepNum);
  });
  document.querySelectorAll(".step-pill").forEach((el) => {
    el.classList.toggle("active", Number(el.dataset.step) === stepNum);
  });
}

document.querySelectorAll("[data-next-step]").forEach((btn) =>
  btn.addEventListener("click", () => setWizardStep(Number(btn.dataset.nextStep)))
);
document.querySelectorAll("[data-prev-step]").forEach((btn) =>
  btn.addEventListener("click", () => setWizardStep(Number(btn.dataset.prevStep)))
);
document.querySelectorAll(".step-pill").forEach((btn) =>
  btn.addEventListener("click", () => setWizardStep(Number(btn.dataset.step)))
);

$("onb-unit-toggle").addEventListener("click", () => {
  const next = isImperial(state.unitSystem) ? "metric" : "imperial";
  const curStart = weightFromInput($("ob-start-weight").value, state.unitSystem);
  const curGoal = weightFromInput($("ob-goal-weight").value, state.unitSystem);
  const curH = isImperial(state.unitSystem)
    ? ftInToCm($("ob-height-ft").value, $("ob-height-in").value)
    : Number($("ob-height-cm").value);

  applyUnits(next);
  if (Number.isFinite(curStart)) $("ob-start-weight").value = weightToDisplay(curStart, next);
  if (Number.isFinite(curGoal)) $("ob-goal-weight").value = weightToDisplay(curGoal, next);
  if (Number.isFinite(curH)) {
    if (isImperial(next)) {
      const { ft, inches } = cmToFtIn(curH);
      $("ob-height-ft").value = ft;
      $("ob-height-in").value = inches;
    } else {
      $("ob-height-cm").value = curH;
    }
  }
  refreshOnboardingPreview();
});

function readOnboardingProfile() {
  const height_cm = isImperial(state.unitSystem)
    ? ftInToCm($("ob-height-ft").value, $("ob-height-in").value)
    : Number($("ob-height-cm").value);

  const numOrNull = (id) => {
    const v = $(id).value.trim();
    if (v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const intOrNull = (id) => {
    const n = numOrNull(id);
    return n === null ? null : Math.round(n);
  };
  const safeWeight = (id) => {
    const w = weightFromInput($(id).value, state.unitSystem);
    return Number.isFinite(w) ? Number(w.toFixed(2)) : NaN;
  };
  const rawAge = Number($("ob-age").value);

  return {
    name: $("ob-name").value.trim() || "Me",
    age: Number.isFinite(rawAge) ? Math.round(rawAge) : NaN,
    sex: $("ob-sex").value,
    height_cm: Number.isFinite(height_cm) ? Number(height_cm.toFixed(1)) : NaN,
    start_weight_kg: safeWeight("ob-start-weight"),
    goal_weight_kg: safeWeight("ob-goal-weight"),
    start_date: $("ob-start-date").value,
    target_date: $("ob-target-date").value,
    activity_level: $("ob-activity").value,
    goal_type: $("ob-goal-type").value,
    unit_system: state.unitSystem,
    custom_targets: {
      daily_water_l: numOrNull("ob-water"),
      daily_steps: intOrNull("ob-steps"),
      daily_sleep_hrs: numOrNull("ob-sleep"),
      daily_protein_g: numOrNull("ob-protein"),
      goal_waist_cm: numOrNull("ob-waist"),
      custom_goal_label: $("ob-custom-label").value.trim() || null,
    },
    created_at: "",
    updated_at: "",
  };
}

function validateOnboardingClient(p) {
  if (!Number.isFinite(p.age) || p.age < 10 || p.age > 120) {
    return { step: 1, msg: "Please enter a valid age between 10 and 120." };
  }
  if (!Number.isFinite(p.height_cm) || p.height_cm < 50 || p.height_cm > 260) {
    return { step: 1, msg: "Please enter a valid height (50–260 cm)." };
  }
  if (!Number.isFinite(p.start_weight_kg) || p.start_weight_kg < 20 || p.start_weight_kg > 400) {
    return { step: 1, msg: "Please enter a valid current weight." };
  }
  if (!Number.isFinite(p.goal_weight_kg) || p.goal_weight_kg < 20 || p.goal_weight_kg > 400) {
    return { step: 2, msg: "Please enter a valid goal weight." };
  }
  if (!p.start_date || !p.target_date) {
    return { step: 2, msg: "Please select both start date and target date." };
  }
  if (p.target_date < p.start_date) {
    return { step: 2, msg: "Target date cannot be before start date." };
  }
  if (p.target_date === p.start_date && p.goal_type !== "maintain" && p.goal_type !== "recomp") {
    return { step: 2, msg: "Target date must be after start date." };
  }
  return null;
}

let previewTimer = null;
async function refreshOnboardingPreview() {
  try {
    const profile = readOnboardingProfile();
    if (validateOnboardingClient(profile)) return;
    const { preview } = await api.previewProfile(profile);
    $("prev-tdee").textContent = `${preview.tdee} kcal`;
    if (preview.planned_daily_deficit >= 0) {
      $("prev-deficit-title").textContent = "Daily Calorie Deficit";
      $("prev-deficit").textContent = `${preview.planned_daily_deficit} kcal/day`;
    } else {
      $("prev-deficit-title").textContent = "Daily Calorie Surplus";
      $("prev-deficit").textContent = `+${Math.abs(preview.planned_daily_deficit)} kcal/day`;
    }
    $("prev-budget").textContent = `${preview.daily_calorie_target} kcal/day`;
    $("prev-bmr-bmi").textContent = `${preview.bmr} kcal · BMI ${preview.current_bmi} (${preview.bmi_category})`;
    $("prev-pace").textContent = `${preview.total_days} days (${formatSignedWeight(preview.weekly_rate_kg, state.unitSystem)}/wk)`;

    const warn = $("prev-warning");
    if (preview.safety_warning) {
      warn.textContent = preview.safety_warning;
      warn.classList.remove("hidden");
    } else {
      warn.classList.add("hidden");
    }
  } catch {
    // Ignore partial typing errors while user fills form
  }
}

$("onboarding-form").addEventListener("input", () => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(refreshOnboardingPreview, 180);
});

$("onboarding-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const errEl = $("ob-error");
  errEl.classList.add("hidden");

  const profile = readOnboardingProfile();
  const clientErr = validateOnboardingClient(profile);
  if (clientErr) {
    setWizardStep(clientErr.step);
    errEl.textContent = clientErr.msg;
    errEl.classList.remove("hidden");
    showToast(clientErr.msg, true);
    return;
  }

  const submitBtn = $("ob-submit-btn");
  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.textContent = "Saving…";
  }

  try {
    await api.saveProfile(profile);
    await loadDashboard();
    showShell("app-shell");
    switchView("dashboard");
    showToast("Targets saved! Welcome to PulseTrack.");
  } catch (err) {
    const msg = err?.message || "Failed to save targets";
    errEl.textContent = msg;
    errEl.classList.remove("hidden");
    showToast(msg, true);
  } finally {
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = "Save Targets & Open Dashboard";
    }
  }
});

/* ==================== DASHBOARD ==================== */
async function loadDashboard() {
  const data = await api.getDashboard(todayLocalDate());
  if (!data.has_profile) {
    initOnboardingDefaults();
    showShell("onboarding-view");
    return;
  }
  state.profile = data.profile;
  state.dashboard = data.dashboard;
  if (data.profile.unit_system && !localStorage.getItem("ht_units")) {
    applyUnits(data.profile.unit_system);
  }
  renderDashboard();
  populateSettingsForm();
}

function renderDashboard() {
  const d = state.dashboard;
  const p = state.profile;
  if (!d || !p) return;

  const warn = $("dash-safety-banner");
  if (d.safety_warning) {
    warn.textContent = d.safety_warning;
    warn.classList.remove("hidden");
  } else {
    warn.classList.add("hidden");
  }

  $("hero-goal-title").textContent =
    `${p.name}'s Target: ${formatWeight(d.start_weight_kg, state.unitSystem)} → ${formatWeight(d.goal_weight_kg, state.unitSystem)}`;

  const badge = $("hero-pace-badge");
  const paceLabels = {
    achieved: "Goal Reached",
    ahead: "Ahead of Pace",
    on_track: "On Track",
    behind: "Behind Pace",
  };
  badge.textContent = paceLabels[d.pace_status] || d.pace_status;
  badge.className = `status-badge ${d.pace_status}`;

  $("hero-days-elapsed").textContent = `${d.days_elapsed} / ${d.total_days}d`;
  $("hero-days-remaining").textContent = d.is_overdue ? "Target date passed" : `${d.days_remaining} days`;
  $("hero-projected-date").textContent = d.projected_goal_date || "Need 2+ weigh-ins";

  const progClamped = Math.max(0, Math.min(100, d.progress_pct));
  $("bar-progress-pct").textContent = `${d.progress_pct}%`;
  $("bar-progress-fill").style.width = `${progClamped}%`;
  $("bar-time-pct").textContent = `${d.time_elapsed_pct}%`;
  $("bar-time-fill").style.width = `${Math.max(0, Math.min(100, d.time_elapsed_pct))}%`;

  // Calorie Deficit Spotlight
  const defVal = d.dynamic_daily_deficit;
  if (defVal > 0) {
    $("deficit-headline").textContent = `${defVal} kcal/day deficit`;
  } else if (defVal < 0) {
    $("deficit-headline").textContent = `${Math.abs(defVal)} kcal/day surplus`;
  } else {
    $("deficit-headline").textContent = `Maintenance (0 deficit)`;
  }
  $("def-tdee").textContent = `${d.tdee} kcal`;
  $("def-target-intake").textContent = `${d.dynamic_calorie_target} kcal/day`;
  $("def-planned").textContent = `${d.planned_daily_deficit} kcal/day`;
  $("def-today-io").textContent = `${d.today_consumed} in / ${d.today_burned} burned`;

  const remEl = $("def-today-remaining");
  const remWrap = $("def-today-remaining-wrap");
  remEl.textContent = `${d.today_remaining} kcal`;
  remWrap.classList.toggle("over", d.today_remaining < 0);

  // KPIs
  $("kpi-current-weight").textContent = formatWeight(d.current_weight_kg, state.unitSystem);
  $("kpi-weight-sub").textContent = `Total change: ${formatSignedWeight(d.total_change_kg, state.unitSystem)}`;

  $("kpi-trend-weight").textContent = d.trend_7d_kg ? formatWeight(d.trend_7d_kg, state.unitSystem) : "—";
  $("kpi-rate-sub").textContent =
    d.weekly_rate_kg !== null
      ? `Rate: ${formatSignedWeight(d.weekly_rate_kg, state.unitSystem)}/wk`
      : "Log 2+ weigh-ins for rate";

  $("kpi-remaining").textContent = formatWeight(Math.abs(d.remaining_to_goal_kg), state.unitSystem);
  $("kpi-ideal-sub").textContent = `vs Ideal today: ${formatSignedWeight(d.delta_vs_ideal_kg, state.unitSystem)}`;

  $("kpi-bmi").textContent = `${d.current_bmi} (${d.bmi_category})`;
  $("kpi-bmr-sub").textContent = `BMR ${d.bmr} kcal · Goal BMI ${d.goal_bmi}`;

  $("kpi-streak").textContent = `${d.current_streak_days}d streak`;
  $("kpi-consistency-sub").textContent = `Best ${d.longest_streak_days}d · 30d: ${d.consistency_30d_pct}%`;

  const waterTarget = p.custom_targets?.daily_water_l ?? 2.5;
  $("kpi-habits").textContent = `${d.today_water_l} / ${waterTarget} L`;
  $("kpi-habits-sub").textContent = `Steps: ${d.today_steps.toLocaleString()} · Sleep: ${d.today_sleep_hrs ?? "—"}h`;

  // Milestones
  const mGrid = $("milestones-grid");
  mGrid.innerHTML = "";
  for (const m of d.milestones) {
    const card = document.createElement("div");
    card.className = `milestone-item${m.achieved ? " done" : ""}`;
    const top = document.createElement("div");
    top.style.display = "flex";
    top.style.justifyContent = "space-between";
    top.style.alignItems = "center";
    const title = document.createElement("strong");
    title.textContent = m.title;
    const tag = document.createElement("span");
    tag.className = "pill-badge";
    tag.textContent = m.achieved ? "Unlocked" : `${m.progress_pct}%`;
    top.append(title, tag);

    const desc = document.createElement("span");
    desc.className = "muted small";
    desc.textContent = m.description;
    card.append(top, desc);
    mGrid.appendChild(card);
  }

  reRenderCharts();
}

/* ==================== LOGS & QUICK LOG MODAL ==================== */
const logDialog = $("log-dialog");
const confirmDialog = $("confirm-dialog");

function setActiveLogCategory(cat) {
  state.activeLogCat = cat;
  document.querySelectorAll("#log-cat-tabs .tab-chip").forEach((b) => {
    b.classList.toggle("active", b.dataset.cat === cat);
  });
  document.querySelectorAll(".cat-fields").forEach((el) => el.classList.add("hidden"));
  $(`log-fields-${cat}`)?.classList.remove("hidden");
}

function openLogModal(cat = "weight", existingEntry = null) {
  $("log-form").reset();
  $("log-form-error").classList.add("hidden");
  $("log-edit-id").value = existingEntry ? existingEntry.id : "";
  $("log-modal-title").textContent = existingEntry ? "Edit Health Log" : "Add Health Log";
  $("log-date").value = existingEntry ? existingEntry.date : todayLocalDate();

  const targetCat = existingEntry ? existingEntry.category : cat;
  setActiveLogCategory(targetCat);

  if (existingEntry) {
    if (existingEntry.weight_kg != null) $("lf-weight").value = weightToDisplay(existingEntry.weight_kg, state.unitSystem);
    if (existingEntry.body_fat_pct != null) $("lf-bodyfat").value = existingEntry.body_fat_pct;
    if (existingEntry.weigh_time) $("lf-weigh-time").value = existingEntry.weigh_time;
    if (existingEntry.calories_in != null) $("lf-calories-in").value = existingEntry.calories_in;
    if (existingEntry.meal_name) $("lf-meal-name").value = existingEntry.meal_name;
    if (existingEntry.protein_g != null) $("lf-protein").value = existingEntry.protein_g;
    if (existingEntry.carbs_g != null) $("lf-carbs").value = existingEntry.carbs_g;
    if (existingEntry.fat_g != null) $("lf-fat").value = existingEntry.fat_g;
    if (existingEntry.exercise_name) $("lf-ex-name").value = existingEntry.exercise_name;
    if (existingEntry.duration_min != null) $("lf-ex-dur").value = existingEntry.duration_min;
    if (existingEntry.calories_burned != null) $("lf-ex-burn").value = existingEntry.calories_burned;
    if (existingEntry.steps != null) $("lf-steps").value = existingEntry.steps;
    if (existingEntry.water_ml != null) $("lf-water-ml").value = existingEntry.water_ml;
    if (existingEntry.sleep_hours != null) $("lf-sleep-hrs").value = existingEntry.sleep_hours;
    if (existingEntry.sleep_quality != null) $("lf-sleep-qual").value = String(existingEntry.sleep_quality);
    if (existingEntry.waist_cm != null) $("lf-waist").value = existingEntry.waist_cm;
    if (existingEntry.chest_cm != null) $("lf-chest").value = existingEntry.chest_cm;
    if (existingEntry.hips_cm != null) $("lf-hips").value = existingEntry.hips_cm;
    if (existingEntry.arms_cm != null) $("lf-arms").value = existingEntry.arms_cm;
    if (existingEntry.mood_score != null) $("lf-mood").value = String(existingEntry.mood_score);
    if (existingEntry.energy_score != null) $("lf-energy").value = String(existingEntry.energy_score);
    if (existingEntry.note) $("lf-note").value = existingEntry.note;
  }

  logDialog.showModal();
}

document.querySelectorAll("#log-cat-tabs .tab-chip").forEach((b) =>
  b.addEventListener("click", () => setActiveLogCategory(b.dataset.cat))
);

["quick-log-btn-sidebar", "quick-log-btn-top", "quick-log-btn-mobile"].forEach((id) => {
  $(id)?.addEventListener("click", () => openLogModal("weight"));
});

document.querySelectorAll("[data-quick-open]").forEach((btn) =>
  btn.addEventListener("click", () => openLogModal(btn.dataset.quickOpen))
);

$("close-log-dialog").addEventListener("click", () => logDialog.close());
$("cancel-log-dialog").addEventListener("click", () => logDialog.close());
logDialog.addEventListener("click", (e) => {
  if (e.target === logDialog) logDialog.close();
});

$("water-250-btn").addEventListener("click", async () => {
  try {
    const res = await api.createLog({
      date: todayLocalDate(),
      category: "water",
      water_ml: 250,
      note: "Quick hydration",
    });
    updateSyncBadge();
    if (!res?.offline) {
      await loadDashboard();
      if (state.activeView === "logs") await loadLogs();
      showToast("+250ml water logged");
    } else {
      showToast("+250ml water queued offline");
    }
  } catch (err) {
    showToast(err.message, true);
  }
});

$("log-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  $("log-form-error").classList.add("hidden");
  const numOrNull = (id) => {
    const v = $(id).value.trim();
    return v === "" ? null : Number(v);
  };
  const strOrNull = (id) => {
    const v = $(id).value.trim();
    return v === "" ? null : v;
  };

  const cat = state.activeLogCat;
  const entry = {
    id: $("log-edit-id").value || "",
    date: $("log-date").value,
    timestamp: "",
    category: cat,
    note: strOrNull("lf-note"),
  };

  if (cat === "weight") {
    const rawW = $("lf-weight").value.trim();
    entry.weight_kg = rawW ? Number(weightFromInput(rawW, state.unitSystem).toFixed(2)) : null;
    entry.body_fat_pct = numOrNull("lf-bodyfat");
    entry.weigh_time = $("lf-weigh-time").value;
  } else if (cat === "nutrition") {
    entry.calories_in = numOrNull("lf-calories-in");
    entry.meal_name = strOrNull("lf-meal-name");
    entry.protein_g = numOrNull("lf-protein");
    entry.carbs_g = numOrNull("lf-carbs");
    entry.fat_g = numOrNull("lf-fat");
  } else if (cat === "exercise") {
    entry.exercise_name = strOrNull("lf-ex-name");
    entry.duration_min = numOrNull("lf-ex-dur");
    entry.calories_burned = numOrNull("lf-ex-burn");
    entry.steps = numOrNull("lf-steps") === null ? null : Math.round(numOrNull("lf-steps"));
  } else if (cat === "water") {
    entry.water_ml = numOrNull("lf-water-ml");
  } else if (cat === "sleep") {
    entry.sleep_hours = numOrNull("lf-sleep-hrs");
    entry.sleep_quality = Number($("lf-sleep-qual").value);
  } else if (cat === "measurement") {
    entry.waist_cm = numOrNull("lf-waist");
    entry.chest_cm = numOrNull("lf-chest");
    entry.hips_cm = numOrNull("lf-hips");
    entry.arms_cm = numOrNull("lf-arms");
  } else if (cat === "mood") {
    entry.mood_score = Number($("lf-mood").value);
    entry.energy_score = Number($("lf-energy").value);
  }

  try {
    let res;
    if (entry.id) {
      res = await api.updateLog(entry.id, entry);
      showToast(res?.offline ? "Update queued offline" : "Entry updated");
    } else {
      res = await api.createLog(entry);
      showToast(res?.offline ? "Entry queued offline" : "Entry saved");
    }
    updateSyncBadge();
    logDialog.close();
    if (!res?.offline) {
      await loadDashboard();
      if (state.activeView === "logs") await loadLogs();
    }
  } catch (err) {
    $("log-form-error").textContent = err.message;
    $("log-form-error").classList.remove("hidden");
  }
});

async function loadLogs() {
  try {
    const category = $("log-filter-cat").value;
    const search = $("log-search").value.trim();
    const { logs } = await api.getLogs({ category, search });
    state.logs = logs;
    renderLogsList();
  } catch (err) {
    showToast(err.message, true);
  }
}

function describeLog(entry) {
  switch (entry.category) {
    case "weight":
      return `${formatWeight(entry.weight_kg, state.unitSystem)}${entry.body_fat_pct ? ` · ${entry.body_fat_pct}% BF` : ""}${entry.weigh_time ? ` (${entry.weigh_time})` : ""}`;
    case "nutrition":
      return `${entry.calories_in ?? 0} kcal${entry.meal_name ? ` — ${entry.meal_name}` : ""}${entry.protein_g ? ` · P:${entry.protein_g}g` : ""}`;
    case "exercise": {
      const parts = [];
      if (entry.exercise_name) parts.push(entry.exercise_name);
      if (entry.duration_min) parts.push(`${entry.duration_min} min`);
      if (entry.calories_burned) parts.push(`${entry.calories_burned} kcal burned`);
      if (entry.steps) parts.push(`${entry.steps.toLocaleString()} steps`);
      return parts.join(" · ");
    }
    case "water":
      return `${entry.water_ml ?? 0} ml water`;
    case "sleep":
      return `${entry.sleep_hours ?? 0} hrs sleep${entry.sleep_quality ? ` · Quality ${entry.sleep_quality}/5` : ""}`;
    case "measurement": {
      const m = [];
      if (entry.waist_cm) m.push(`Waist ${entry.waist_cm}cm`);
      if (entry.chest_cm) m.push(`Chest ${entry.chest_cm}cm`);
      if (entry.hips_cm) m.push(`Hips ${entry.hips_cm}cm`);
      if (entry.arms_cm) m.push(`Arms ${entry.arms_cm}cm`);
      return m.join(" · ");
    }
    case "mood":
      return `Mood ${entry.mood_score ?? "-"}/5 · Energy ${entry.energy_score ?? "-"}/5`;
    default:
      return entry.note || "Note";
  }
}

function renderLogsList() {
  const list = $("logs-list");
  list.innerHTML = "";
  if (!state.logs.length) {
    const empty = document.createElement("p");
    empty.className = "muted";
    empty.textContent = "No logs match your current filter. Click + Log Entry to add one!";
    list.appendChild(empty);
    return;
  }

  for (const entry of state.logs) {
    const row = document.createElement("div");
    row.className = "log-row";

    const main = document.createElement("div");
    main.className = "log-main";

    const top = document.createElement("div");
    top.className = "log-top";
    const catPill = document.createElement("span");
    catPill.className = "pill-badge";
    catPill.textContent = entry.category;
    const dateSpan = document.createElement("span");
    dateSpan.className = "muted small tabular";
    dateSpan.textContent = entry.date;
    const summary = document.createElement("strong");
    summary.textContent = describeLog(entry);
    top.append(catPill, dateSpan, summary);
    main.appendChild(top);

    if (entry.note && entry.category !== "note") {
      const noteEl = document.createElement("span");
      noteEl.className = "muted small";
      noteEl.textContent = entry.note;
      main.appendChild(noteEl);
    }

    const actions = document.createElement("div");
    actions.className = "log-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn btn-ghost btn-sm";
    editBtn.textContent = "Edit";
    editBtn.addEventListener("click", () => openLogModal(entry.category, entry));

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "btn btn-ghost btn-sm danger-text";
    delBtn.textContent = "Delete";
    delBtn.addEventListener("click", () => {
      state.pendingDeleteId = entry.id;
      confirmDialog.showModal();
    });

    actions.append(editBtn, delBtn);
    row.append(main, actions);
    list.appendChild(row);
  }
}

$("log-filter-cat").addEventListener("change", loadLogs);
$("log-search").addEventListener("input", () => {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(loadLogs, 180);
});

$("confirm-cancel").addEventListener("click", () => confirmDialog.close());
$("confirm-delete").addEventListener("click", async () => {
  if (!state.pendingDeleteId) return;
  try {
    await api.deleteLog(state.pendingDeleteId);
    state.pendingDeleteId = null;
    confirmDialog.close();
    await loadDashboard();
    await loadLogs();
    showToast("Entry deleted");
  } catch (err) {
    showToast(err.message, true);
  }
});

/* ==================== ANALYTICS & SIMULATOR ==================== */
function updateSimulator() {
  const d = state.dashboard;
  if (!d) return;
  const deficit = Number($("sim-deficit-slider").value);
  $("sim-deficit-val").textContent = `${deficit} kcal/day`;
  const intake = Math.max(800, Math.round(d.tdee - deficit));
  const weeklyKg = -(deficit * 7) / 7700;
  const remKg = Math.abs(d.remaining_to_goal_kg);
  const daysNeeded = remKg < 0.05 ? 0 : Math.ceil((remKg * 7700) / deficit);
  const finishDate = addDays(d.today, daysNeeded);

  $("sim-intake").textContent = `${intake} kcal/day`;
  $("sim-weekly").textContent = `${formatSignedWeight(Number(weeklyKg.toFixed(2)), state.unitSystem)} / wk`;
  $("sim-days").textContent = `${daysNeeded} days`;
  $("sim-date").textContent = finishDate;
}

$("sim-deficit-slider").addEventListener("input", updateSimulator);

document.querySelectorAll("#weight-range-btns .seg-btn").forEach((b) =>
  b.addEventListener("click", () => {
    state.weightRange = b.dataset.range;
    document.querySelectorAll("#weight-range-btns .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
    renderWeightChart(state.dashboard, state.unitSystem, state.weightRange);
  })
);

document.querySelectorAll("#lifestyle-metric-btns .seg-btn").forEach((b) =>
  b.addEventListener("click", () => {
    state.lifestyleMetric = b.dataset.metric;
    document.querySelectorAll("#lifestyle-metric-btns .seg-btn").forEach((x) => x.classList.toggle("active", x === b));
    renderLifestyleChart(state.dashboard, state.lifestyleMetric);
  })
);

/* ==================== GOALS & SETTINGS ==================== */
function populateSettingsForm() {
  const p = state.profile;
  if (!p) return;
  $("st-name").value = p.name;
  $("st-age").value = p.age;
  $("st-sex").value = p.sex;
  $("st-activity").value = p.activity_level;
  $("st-height-cm").value = p.height_cm;
  $("st-goal-type").value = p.goal_type;
  $("st-start-weight").value = weightToDisplay(p.start_weight_kg, state.unitSystem);
  $("st-goal-weight").value = weightToDisplay(p.goal_weight_kg, state.unitSystem);
  $("st-start-date").value = p.start_date;
  $("st-target-date").value = p.target_date;
  $("st-water").value = p.custom_targets?.daily_water_l ?? "";
  $("st-steps").value = p.custom_targets?.daily_steps ?? "";
  $("st-sleep").value = p.custom_targets?.daily_sleep_hrs ?? "";
  $("st-protein").value = p.custom_targets?.daily_protein_g ?? "";
}

$("settings-profile-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const numOrNull = (id) => {
    const v = $(id).value.trim();
    if (v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const intOrNull = (id) => {
    const n = numOrNull(id);
    return n === null ? null : Math.round(n);
  };
  const updated = {
    ...state.profile,
    name: $("st-name").value.trim() || "Me",
    age: Math.round(Number($("st-age").value)),
    sex: $("st-sex").value,
    activity_level: $("st-activity").value,
    height_cm: Number($("st-height-cm").value),
    goal_type: $("st-goal-type").value,
    start_weight_kg: Number(weightFromInput($("st-start-weight").value, state.unitSystem).toFixed(2)),
    goal_weight_kg: Number(weightFromInput($("st-goal-weight").value, state.unitSystem).toFixed(2)),
    start_date: $("st-start-date").value,
    target_date: $("st-target-date").value,
    unit_system: state.unitSystem,
    custom_targets: {
      ...(state.profile?.custom_targets || {}),
      daily_water_l: numOrNull("st-water"),
      daily_steps: intOrNull("st-steps"),
      daily_sleep_hrs: numOrNull("st-sleep"),
      daily_protein_g: numOrNull("st-protein"),
    },
  };
  try {
    await api.saveProfile(updated);
    await loadDashboard();
    showToast("Targets updated");
  } catch (err) {
    showToast(err.message, true);
  }
});

async function handleImport(mode) {
  const file = $("import-file-input").files?.[0];
  if (!file) {
    showToast("Choose a .json or .ndjson backup file first", true);
    return;
  }
  const content = await file.text();
  const format = file.name.endsWith(".ndjson") ? "ndjson" : "json";
  try {
    const res = await api.importBackup({ mode, format, content });
    await loadDashboard();
    showToast(`Imported ${res.imported_count} log entries (${res.total_logs} total)`);
  } catch (err) {
    showToast(err.message, true);
  }
}

$("import-merge-btn").addEventListener("click", () => handleImport("merge"));
$("import-replace-btn").addEventListener("click", () => handleImport("replace"));

$("sync-status-btn")?.addEventListener("click", () => runSync(false));
$("manual-sync-btn")?.addEventListener("click", () => runSync(false));
$("save-server-url-btn")?.addEventListener("click", () => {
  const val = $("st-server-url").value.trim();
  const saved = api.setApiBase(val);
  showToast(`Sync server set to ${saved || window.location.origin}`);
});

document.querySelectorAll("[data-export]").forEach((btn) =>
  btn.addEventListener("click", async () => {
    try {
      await api.downloadExport(btn.dataset.export);
    } catch (err) {
      showToast(err.message, true);
    }
  })
);

window.addEventListener("online", () => {
  updateSyncBadge();
  if (!$("app-shell").classList.contains("hidden")) {
    runSync(true);
  }
});
window.addEventListener("offline", updateSyncBadge);

/* ==================== NAV, THEME & UNITS ==================== */
document.querySelectorAll(".nav-item, .mob-item").forEach((btn) =>
  btn.addEventListener("click", () => switchView(btn.dataset.view))
);

$("theme-toggle-btn").addEventListener("click", () => {
  applyTheme(state.theme === "dark" ? "light" : "dark");
});
$("mobile-theme-btn").addEventListener("click", () => {
  applyTheme(state.theme === "dark" ? "light" : "dark");
});

$("unit-toggle-btn").addEventListener("click", () => {
  const next = isImperial(state.unitSystem) ? "metric" : "imperial";
  applyUnits(next);
  populateSettingsForm();
});

document.addEventListener("keydown", (e) => {
  if (
    e.key.toLowerCase() === "l" &&
    !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName) &&
    !$("app-shell").classList.contains("hidden") &&
    !logDialog.open
  ) {
    e.preventDefault();
    openLogModal("weight");
  }
});

const updateDialog = $("update-dialog");
let pendingUpdateUrl = "";

async function initUpdaterUi() {
  const ver = await getCurrentVersion();
  if ($("app-version-badge")) {
    $("app-version-badge").textContent = `v${ver}`;
  }
  if ($("st-update-reminders")) {
    $("st-update-reminders").checked = !isDontRemindEnabled();
  }
}

function showUpdatePopup(info) {
  if (!updateDialog || !info?.updateAvailable) return;
  $("update-title").textContent = info.title || "Update Available";
  $("update-version-pill").textContent = `v${info.currentVersion} → v${info.latestVersion}`;
  $("update-notes").textContent = info.notes || "";
  $("update-dont-remind").checked = isDontRemindEnabled();
  pendingUpdateUrl = info.downloadUrl || info.releaseUrl;
  if (!updateDialog.open) {
    updateDialog.showModal();
  }
}

async function checkAndPromptUpdate(manual = false) {
  try {
    const info = await checkForUpdate({ manual });
    if (info.updateAvailable) {
      showUpdatePopup(info);
    } else if (manual) {
      showToast(`You're on the latest version (v${info.currentVersion})`);
    }
  } catch (err) {
    if (manual) {
      showToast(err.message || "Could not check for updates", true);
    }
  }
}

function persistUpdateReminderBox() {
  const dontRemind = Boolean($("update-dont-remind")?.checked);
  setDontRemind(dontRemind);
  if ($("st-update-reminders")) {
    $("st-update-reminders").checked = !dontRemind;
  }
}

$("update-later-btn")?.addEventListener("click", () => {
  persistUpdateReminderBox();
  updateDialog?.close();
});

$("update-now-btn")?.addEventListener("click", async () => {
  persistUpdateReminderBox();
  updateDialog?.close();
  await openReleaseUrl(pendingUpdateUrl);
});

updateDialog?.addEventListener("click", (e) => {
  if (e.target === updateDialog) {
    persistUpdateReminderBox();
    updateDialog.close();
  }
});

$("st-update-reminders")?.addEventListener("change", (e) => {
  setDontRemind(!e.target.checked);
  showToast(e.target.checked ? "Update reminders enabled" : "Update reminders muted");
});

$("check-updates-btn")?.addEventListener("click", () => checkAndPromptUpdate(true));

/* ==================== ANDROID HEALTH CONNECT ==================== */
function initHealthConnectUi() {
  const status = getHealthConnectStatus();
  const available = status === "available";
  const badge = $("hc-status-badge");
  if (badge) {
    const labels = {
      available: "Available",
      provider_update_required: "Update Health Connect",
      unavailable: "Unavailable",
      not_android: "Android Only",
    };
    badge.textContent = labels[status] || status;
  }
  $("hc-quick-sync-btn")?.classList.toggle("hidden", !available);
  if ($("hc-permissions-btn")) $("hc-permissions-btn").disabled = !hasHealthConnectBridge();
  if ($("hc-sync-btn")) $("hc-sync-btn").disabled = !available;
  if ($("hc-autosync-toggle")) {
    $("hc-autosync-toggle").checked = localStorage.getItem("ht_hc_autosync") !== "false";
  }
}

async function runHealthConnectSync(silent = false) {
  try {
    const res = await syncHealthConnect(7);
    await loadDashboard();
    if (state.activeView === "logs") await loadLogs();
    updateSyncBadge();
    if (!silent) {
      showToast(
        res.totalSynced > 0
          ? `Health Connect: synced ${res.syncedDays} day(s) & ${res.syncedSessions} workout(s)`
          : "No new Health Connect activity found in the last 7 days"
      );
    }
  } catch (err) {
    if (err?.needsPermission && !silent) {
      try {
        const granted = await requestHealthConnectPermissions();
        if (granted) {
          await runHealthConnectSync(false);
          return;
        }
      } catch (permErr) {
        showToast(permErr.message || "Permission denied", true);
        return;
      }
    }
    if (!silent) {
      showToast(err.message || "Health Connect sync failed", true);
    }
  }
}

$("hc-permissions-btn")?.addEventListener("click", async () => {
  try {
    const granted = await requestHealthConnectPermissions();
    showToast(granted ? "Health Connect permissions granted" : "Some Health Connect permissions were declined", !granted);
  } catch (err) {
    showToast(err.message || "Could not open Health Connect permissions", true);
  }
});

$("hc-sync-btn")?.addEventListener("click", () => runHealthConnectSync(false));
$("hc-quick-sync-btn")?.addEventListener("click", () => runHealthConnectSync(false));
$("hc-autosync-toggle")?.addEventListener("change", (e) => {
  localStorage.setItem("ht_hc_autosync", e.target.checked ? "true" : "false");
  showToast(e.target.checked ? "Health Connect auto-sync enabled" : "Health Connect auto-sync paused");
});

bootstrap();

import { api } from "./api.js";

export function hasHealthConnectBridge() {
  return Boolean(window.PulseHealthConnect);
}

export function getHealthConnectStatus() {
  if (!window.PulseHealthConnect) return "not_android";
  try {
    return window.PulseHealthConnect.getStatus();
  } catch {
    return "unavailable";
  }
}

export function requestHealthConnectPermissions() {
  return new Promise((resolve, reject) => {
    if (!window.PulseHealthConnect) {
      reject(new Error("Health Connect is only available in the Android app."));
      return;
    }
    const timer = setTimeout(() => {
      reject(new Error("Health Connect permission prompt timed out."));
    }, 60000);

    window.__onHealthConnectPermission = (raw) => {
      clearTimeout(timer);
      try {
        const res = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (res?.error) {
          reject(new Error(res.error));
        } else {
          resolve(Boolean(res?.granted));
        }
      } catch (e) {
        reject(e);
      }
    };
    window.PulseHealthConnect.requestPermissions();
  });
}

function readRawHealthConnectData(days = 7) {
  return new Promise((resolve, reject) => {
    if (!window.PulseHealthConnect) {
      reject(new Error("Health Connect is only available in the Android app."));
      return;
    }
    const timer = setTimeout(() => {
      reject(new Error("Health Connect read timed out."));
    }, 30000);

    window.__onHealthConnectSync = (raw) => {
      clearTimeout(timer);
      try {
        const res = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (!res?.ok) {
          const err = new Error(res?.error || "Health Connect sync failed");
          err.needsPermission = Boolean(res?.needsPermission);
          reject(err);
          return;
        }
        resolve(res);
      } catch (e) {
        reject(e);
      }
    };
    window.PulseHealthConnect.syncRecentDays(days);
  });
}

export async function syncHealthConnect(days = 7) {
  const data = await readRawHealthConnectData(days);
  const daily = Array.isArray(data.daily) ? data.daily : [];
  const sessions = Array.isArray(data.sessions) ? data.sessions : [];

  let syncedDays = 0;
  for (const d of daily) {
    if (!d?.date) continue;
    const steps = Number(d.steps || 0);
    const burned = Number(d.caloriesBurned || 0);
    if (steps <= 0 && burned <= 0) continue;

    await api.createLog({
      id: `hc-daily-${d.date}`,
      date: d.date,
      timestamp: `${d.date}T23:59:00Z`,
      category: "exercise",
      exercise_name: "Health Connect Activity",
      steps: steps > 0 ? Math.round(steps) : null,
      calories_burned: burned > 0 ? Math.round(burned) : null,
      note: "Synced from Android Health Connect",
    });
    syncedDays += 1;
  }

  let syncedSessions = 0;
  for (const s of sessions) {
    if (!s?.id || !s?.date) continue;
    await api.createLog({
      id: `hc-session-${s.id}`,
      date: s.date,
      timestamp: s.timestamp || `${s.date}T12:00:00Z`,
      category: "exercise",
      exercise_name: s.name || "Workout",
      duration_min: Number(s.durationMin || 1),
      note: "Workout synced from Android Health Connect",
    });
    syncedSessions += 1;
  }

  return {
    syncedDays,
    syncedSessions,
    totalSynced: syncedDays + syncedSessions,
  };
}

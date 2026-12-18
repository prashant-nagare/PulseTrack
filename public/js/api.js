import { localEngine } from "./local-engine.js";

const DEFAULT_NATIVE_SERVER = "https://mypulsetrack.netlify.app";
const KEY_STORAGE_MODE = "ht_storage_mode";
const KEY_API_BASE = "ht_api_base";
const KEY_NATIVE_TOKEN = "ht_native_token";
const KEY_OFFLINE_QUEUE = "ht_offline_queue";
const KEY_CACHE_DASHBOARD = "ht_cache_dashboard";
const KEY_CACHE_LOGS = "ht_cache_logs";

export function getStorageMode() {
  return localStorage.getItem(KEY_STORAGE_MODE) === "local" ? "local" : "cloud";
}

export function setStorageMode(mode) {
  const clean = mode === "local" ? "local" : "cloud";
  localStorage.setItem(KEY_STORAGE_MODE, clean);
  return clean;
}

export function isLocalMode() {
  return getStorageMode() === "local";
}

export function isNativeApp() {
  return Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);
}

export function normalizeBaseUrl(raw) {
  return (raw || "").trim().replace(/\/+$/, "");
}

export function getApiBase() {
  const saved = localStorage.getItem(KEY_API_BASE);
  if (saved !== null && saved.trim() !== "") {
    return normalizeBaseUrl(saved);
  }
  return isNativeApp() ? DEFAULT_NATIVE_SERVER : "";
}

export function setApiBase(url) {
  const clean = normalizeBaseUrl(url);
  if (!clean) {
    localStorage.removeItem(KEY_API_BASE);
  } else {
    localStorage.setItem(KEY_API_BASE, clean);
  }
  return getApiBase();
}

export function getNativeToken() {
  return localStorage.getItem(KEY_NATIVE_TOKEN) || "";
}

export function setNativeToken(token) {
  if (token) {
    localStorage.setItem(KEY_NATIVE_TOKEN, token);
  } else {
    localStorage.removeItem(KEY_NATIVE_TOKEN);
  }
}

function readQueue() {
  try {
    const raw = localStorage.getItem(KEY_OFFLINE_QUEUE);
    if (!raw) return { upserts: [], deletes: [] };
    const parsed = JSON.parse(raw);
    return {
      upserts: Array.isArray(parsed.upserts) ? parsed.upserts : [],
      deletes: Array.isArray(parsed.deletes) ? parsed.deletes : [],
    };
  } catch {
    return { upserts: [], deletes: [] };
  }
}

function writeQueue(q) {
  localStorage.setItem(KEY_OFFLINE_QUEUE, JSON.stringify(q));
}

export function getPendingSyncCount() {
  const q = readQueue();
  return q.upserts.length + q.deletes.length;
}

export function cacheSnapshot(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota issues
  }
}

export function readSnapshot(key) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function request(path, options = {}) {
  const base = getApiBase();
  const token = getNativeToken();
  const headers = {
    "content-type": "application/json",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
    ...(options.headers || {}),
  };

  const res = await fetch(`${base}${path}`, {
    credentials: isNativeApp() || base ? "omit" : "same-origin",
    ...options,
    headers,
  });

  const contentType = res.headers.get("content-type") || "";
  const data = contentType.includes("application/json")
    ? await res.json()
    : await res.text();

  if (!res.ok) {
    if (res.status === 401 && isNativeApp()) {
      setNativeToken("");
    }
    const msg =
      typeof data === "object" && data?.error
        ? data.error
        : typeof data === "string" && data.trim()
          ? data.trim()
          : `Request failed (${res.status})`;
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

function isNetworkError(err) {
  return !navigator.onLine || err instanceof TypeError;
}

function enqueueUpsert(entry) {
  const q = readQueue();
  if (!entry.id) entry.id = crypto.randomUUID();
  if (!entry.timestamp) entry.timestamp = new Date().toISOString();
  q.upserts = q.upserts.filter((u) => u.id !== entry.id);
  q.upserts.push(entry);
  q.deletes = q.deletes.filter((id) => id !== entry.id);
  writeQueue(q);
  return entry;
}

function enqueueDelete(id) {
  const q = readQueue();
  q.upserts = q.upserts.filter((u) => u.id !== id);
  if (!q.deletes.includes(id)) q.deletes.push(id);
  writeQueue(q);
}

export const api = {
  isNativeApp,
  getStorageMode,
  setStorageMode,
  isLocalMode,
  getApiBase,
  setApiBase,
  getPendingSyncCount,
  authStatus: () => (isLocalMode() ? localEngine.authStatus() : request("/api/auth/status")),
  login: async (username, password, remember_me) => {
    const useNative = isNativeApp() || Boolean(getApiBase());
    const data = await request("/api/auth/login", {
      method: "POST",
      headers: useNative ? { "x-client-mode": "native" } : {},
      body: JSON.stringify({ username, password, remember_me }),
    });
    if (data?.token) {
      setNativeToken(data.token);
    }
    return data;
  },
  logout: async () => {
    if (isLocalMode()) return;
    try {
      await request("/api/auth/logout", { method: "POST" });
    } catch {
      // Ignore network errors on logout
    } finally {
      setNativeToken("");
    }
  },
  getProfile: () => (isLocalMode() ? localEngine.getProfile() : request("/api/profile")),
  previewProfile: (profile) =>
    isLocalMode()
      ? localEngine.previewProfile(profile)
      : request("/api/profile/preview", {
          method: "POST",
          body: JSON.stringify(profile),
        }),
  saveProfile: (profile) =>
    isLocalMode()
      ? localEngine.saveProfile(profile)
      : request("/api/profile", {
          method: "PUT",
          body: JSON.stringify(profile),
        }),
  getDashboard: async (today) => {
    if (isLocalMode()) return localEngine.getDashboard(today);
    try {
      const data = await request(`/api/dashboard?today=${encodeURIComponent(today)}`);
      cacheSnapshot(KEY_CACHE_DASHBOARD, data);
      return data;
    } catch (err) {
      if (isNetworkError(err)) {
        const cached = readSnapshot(KEY_CACHE_DASHBOARD);
        if (cached) return { ...cached, offline_cached: true };
      }
      throw err;
    }
  },
  getLogs: async ({ category = "all", search = "" } = {}) => {
    if (isLocalMode()) return localEngine.getLogs({ category, search });
    const qs = new URLSearchParams();
    if (category) qs.set("category", category);
    if (search) qs.set("search", search);
    try {
      const data = await request(`/api/logs?${qs.toString()}`);
      if (category === "all" && !search) {
        cacheSnapshot(KEY_CACHE_LOGS, data);
      }
      return data;
    } catch (err) {
      if (isNetworkError(err)) {
        const cached = readSnapshot(KEY_CACHE_LOGS);
        if (cached) return { ...cached, offline_cached: true };
      }
      throw err;
    }
  },
  createLog: async (entry) => {
    if (isLocalMode()) return localEngine.createLog(entry);
    const payload = {
      ...entry,
      id: entry.id || crypto.randomUUID(),
      timestamp: entry.timestamp || new Date().toISOString(),
    };
    try {
      return await request("/api/logs", {
        method: "POST",
        body: JSON.stringify(payload),
      });
    } catch (err) {
      if (isNetworkError(err)) {
        const queued = enqueueUpsert(payload);
        return { entry: queued, offline: true };
      }
      throw err;
    }
  },
  updateLog: async (id, entry) => {
    if (isLocalMode()) return localEngine.updateLog(id, entry);
    const payload = {
      ...entry,
      id,
      timestamp: new Date().toISOString(),
    };
    try {
      return await request(`/api/logs/${encodeURIComponent(id)}`, {
        method: "PUT",
        body: JSON.stringify(payload),
      });
    } catch (err) {
      if (isNetworkError(err)) {
        const queued = enqueueUpsert(payload);
        return { entry: queued, offline: true };
      }
      throw err;
    }
  },
  deleteLog: async (id) => {
    if (isLocalMode()) return localEngine.deleteLog(id);
    try {
      return await request(`/api/logs/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
    } catch (err) {
      if (isNetworkError(err)) {
        enqueueDelete(id);
        return { deleted: true, offline: true };
      }
      throw err;
    }
  },
  syncOfflineQueue: async (today) => {
    if (isLocalMode()) {
      const dash = await localEngine.getDashboard(today);
      return { synced_upserts: 0, synced_deletes: 0, ...dash };
    }
    const q = readQueue();
    const res = await request("/api/sync", {
      method: "POST",
      body: JSON.stringify({
        upserts: q.upserts,
        deletes: q.deletes,
        today,
      }),
    });
    writeQueue({ upserts: [], deletes: [] });
    if (res?.profile && res?.dashboard) {
      cacheSnapshot(KEY_CACHE_DASHBOARD, {
        has_profile: true,
        profile: res.profile,
        dashboard: res.dashboard,
      });
    }
    if (Array.isArray(res?.logs)) {
      cacheSnapshot(KEY_CACHE_LOGS, { logs: res.logs });
    }
    return res;
  },
  importBackup: (payload) =>
    isLocalMode()
      ? localEngine.importBackup(payload)
      : request("/api/import", {
          method: "POST",
          body: JSON.stringify(payload),
        }),
  downloadExport: async (format) => {
    if (isLocalMode()) return localEngine.downloadExport(format);
    const base = getApiBase();
    const token = getNativeToken();
    const res = await fetch(`${base}/api/export?format=${encodeURIComponent(format)}`, {
      credentials: isNativeApp() || base ? "omit" : "same-origin",
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      throw new Error(`Export failed (${res.status})`);
    }
    const blob = await res.blob();
    const ext =
      format === "ndjson"
        ? "health-logs.ndjson"
        : format === "csv"
          ? "health-logs.csv"
          : "health-backup.json";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = ext;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  },
};

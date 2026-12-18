const KEY_LOCAL_PROFILE = "ht_local_profile";
const KEY_LOCAL_LOGS = "ht_local_logs_ndjson";

const encoder = new TextEncoder();
const decoder = new TextDecoder();
let wasmPromise = null;

async function getWasm() {
  if (!wasmPromise) {
    wasmPromise = (async () => {
      const res = await fetch("/vendor/health_core.wasm");
      if (!res.ok) {
        throw new Error(`Failed to load local Rust WASM engine (${res.status})`);
      }
      const bytes = await res.arrayBuffer();
      const { instance } = await WebAssembly.instantiate(bytes, {});
      return instance.exports;
    })();
  }
  return wasmPromise;
}

async function callWasm(op, payload) {
  const wasm = await getWasm();
  const inputBytes = encoder.encode(JSON.stringify({ op, payload }));
  const inPtr = wasm.alloc(inputBytes.length);
  if (!inPtr) throw new Error("WASM memory allocation failed");

  let packed = 0n;
  try {
    new Uint8Array(wasm.memory.buffer, inPtr, inputBytes.length).set(inputBytes);
    packed = wasm.wasm_call(inPtr, inputBytes.length);
  } finally {
    wasm.dealloc(inPtr, inputBytes.length);
  }

  const outPtr = Number(packed >> 32n);
  const outLen = Number(packed & 0xffffffffn);
  if (!outPtr || !outLen) throw new Error("WASM returned empty response");

  let respText = "";
  try {
    respText = decoder.decode(new Uint8Array(wasm.memory.buffer, outPtr, outLen));
  } finally {
    wasm.dealloc(outPtr, outLen);
  }

  const parsed = JSON.parse(respText);
  if (!parsed.ok) {
    throw new Error(parsed.error || "Local WASM error");
  }
  return parsed.data;
}

function getTauriInvoke() {
  return window.__TAURI_INTERNALS__?.invoke ?? null;
}

async function readTextFile(name) {
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      const text = await invoke("local_store_read", { name });
      return text ?? "";
    } catch {
      // Fallback to localStorage if native command is unavailable
    }
  }
  const key = name === "profile.json" ? KEY_LOCAL_PROFILE : KEY_LOCAL_LOGS;
  return localStorage.getItem(key) || "";
}

async function writeTextFile(name, content) {
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      await invoke("local_store_write", { name, content });
      return;
    } catch {
      // Fallback to localStorage if native command is unavailable
    }
  }
  const key = name === "profile.json" ? KEY_LOCAL_PROFILE : KEY_LOCAL_LOGS;
  localStorage.setItem(key, content);
}

async function readProfile() {
  const raw = await readTextFile("profile.json");
  if (!raw || !raw.trim()) return null;
  return JSON.parse(raw);
}

async function writeProfile(profile) {
  await writeTextFile("profile.json", JSON.stringify(profile, null, 2));
}

async function readLogsNdjson() {
  return await readTextFile("logs.ndjson");
}

async function writeLogsNdjson(ndjson) {
  await writeTextFile("logs.ndjson", ndjson);
}

function triggerDownload(content, mime, filename) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const localEngine = {
  authStatus: async () => {
    const profile = await readProfile();
    return {
      configured: true,
      authenticated: true,
      username: "local",
      has_profile: Boolean(profile),
      storage_mode: "local",
    };
  },
  getProfile: async () => ({ profile: await readProfile() }),
  previewProfile: async (profile) => ({
    preview: await callWasm("preview_profile", profile),
  }),
  saveProfile: async (incoming) => {
    const existing = await readProfile();
    const nowIso = new Date().toISOString();
    const profile = {
      ...incoming,
      created_at: incoming.created_at?.trim() ? incoming.created_at : (existing?.created_at || nowIso),
      updated_at: nowIso,
    };
    const validated = await callWasm("validate_profile", profile);
    const preview = await callWasm("preview_profile", validated);
    await writeProfile(validated);

    const ndjson = await readLogsNdjson();
    const logs = await callWasm("parse_ndjson", { text: ndjson });
    if (!logs.some((l) => l.category === "weight")) {
      const seedEntry = {
        id: crypto.randomUUID(),
        date: validated.start_date,
        timestamp: `${validated.start_date}T08:00:00Z`,
        category: "weight",
        weight_kg: validated.start_weight_kg,
        weigh_time: "morning",
        note: "Starting weight",
      };
      const updatedNdjson = await callWasm("upsert_log", {
        logs_ndjson: ndjson,
        entry: seedEntry,
      });
      await writeLogsNdjson(updatedNdjson);
    }
    return { profile: validated, preview };
  },
  getDashboard: async (today) => {
    const profile = await readProfile();
    if (!profile) {
      return { has_profile: false, profile: null, dashboard: null };
    }
    const logsNdjson = await readLogsNdjson();
    const dashboard = await callWasm("dashboard", {
      profile,
      logs_ndjson: logsNdjson,
      today,
    });
    return { has_profile: true, profile, dashboard };
  },
  getLogs: async ({ category = "all", search = "" } = {}) => {
    const ndjson = await readLogsNdjson();
    let logs = await callWasm("parse_ndjson", { text: ndjson });
    if (category && category !== "all") {
      logs = logs.filter((l) => l.category === category);
    }
    const q = (search || "").trim().toLowerCase();
    if (q) {
      logs = logs.filter((l) =>
        [l.note, l.meal_name, l.exercise_name, l.date]
          .filter(Boolean)
          .some((v) => String(v).toLowerCase().includes(q))
      );
    }
    logs.reverse();
    return { logs };
  },
  createLog: async (entry) => {
    const payload = {
      ...entry,
      id: entry.id?.trim() ? entry.id : crypto.randomUUID(),
      timestamp: entry.timestamp?.trim() ? entry.timestamp : new Date().toISOString(),
    };
    const ndjson = await readLogsNdjson();
    const updated = await callWasm("upsert_log", {
      logs_ndjson: ndjson,
      entry: payload,
    });
    await writeLogsNdjson(updated);
    return { entry: payload };
  },
  updateLog: async (id, entry) => {
    const payload = {
      ...entry,
      id,
      timestamp: entry.timestamp?.trim() ? entry.timestamp : new Date().toISOString(),
    };
    const ndjson = await readLogsNdjson();
    const updated = await callWasm("upsert_log", {
      logs_ndjson: ndjson,
      entry: payload,
    });
    await writeLogsNdjson(updated);
    return { entry: payload };
  },
  deleteLog: async (id) => {
    const ndjson = await readLogsNdjson();
    const res = await callWasm("delete_log", { logs_ndjson: ndjson, id });
    if (!res.deleted) throw new Error("Log entry not found");
    await writeLogsNdjson(res.logs_ndjson);
    return { deleted: true };
  },
  importBackup: async ({ mode = "merge", format = "json", content = "" }) => {
    let incomingLogs = [];
    let incomingProfile = null;
    if (format === "ndjson") {
      incomingLogs = await callWasm("parse_ndjson", { text: content });
    } else {
      const parsed = JSON.parse(content);
      if (parsed.profile) incomingProfile = parsed.profile;
      incomingLogs = parsed.logs ?? [];
    }
    if (incomingProfile) {
      const validated = await callWasm("validate_profile", incomingProfile);
      await writeProfile(validated);
    }
    let currentNdjson = mode === "replace" ? "" : await readLogsNdjson();
    let importedCount = 0;
    for (const entry of incomingLogs) {
      if (!entry.id || String(entry.id).trim() === "") entry.id = crypto.randomUUID();
      if (!entry.timestamp || String(entry.timestamp).trim() === "") {
        entry.timestamp = new Date().toISOString();
      }
      try {
        currentNdjson = await callWasm("upsert_log", {
          logs_ndjson: currentNdjson,
          entry,
        });
        importedCount += 1;
      } catch {
        // Skip invalid entry
      }
    }
    await writeLogsNdjson(currentNdjson);
    const totalLogs = await callWasm("parse_ndjson", { text: currentNdjson });
    return { imported_count: importedCount, total_logs: totalLogs.length };
  },
  downloadExport: async (format) => {
    const profile = await readProfile();
    const ndjson = await readLogsNdjson();
    if (format === "ndjson") {
      triggerDownload(ndjson, "application/x-ndjson; charset=utf-8", "health-logs.ndjson");
      return;
    }
    if (format === "csv") {
      const csv = await callWasm("export_csv", { logs_ndjson: ndjson });
      triggerDownload(csv, "text/csv; charset=utf-8", "health-logs.csv");
      return;
    }
    const logs = await callWasm("parse_ndjson", { text: ndjson });
    const jsonText = JSON.stringify(
      { exported_at: new Date().toISOString(), profile, logs },
      null,
      2
    );
    triggerDownload(jsonText, "application/json; charset=utf-8", "health-backup.json");
  },
};

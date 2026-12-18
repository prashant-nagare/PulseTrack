import { getStore } from "@netlify/blobs";
import type { Config, Context } from "@netlify/functions";
import { readFile } from "node:fs/promises";

interface WasmExports {
  memory: WebAssembly.Memory;
  alloc: (len: number) => number;
  dealloc: (ptr: number, len: number) => void;
  wasm_call: (ptr: number, len: number) => bigint;
}

let wasmInstancePromise: Promise<WasmExports> | null = null;

async function getWasm(): Promise<WasmExports> {
  if (!wasmInstancePromise) {
    wasmInstancePromise = (async () => {
      const wasmPath = new URL("./wasm/health_core.wasm", import.meta.url);
      const bytes = await readFile(wasmPath);
      const { instance } = await WebAssembly.instantiate(bytes, {});
      return instance.exports as unknown as WasmExports;
    })();
  }
  return wasmInstancePromise;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function callWasm<T = unknown>(op: string, payload: unknown): Promise<T> {
  const wasm = await getWasm();
  const inputBytes = encoder.encode(JSON.stringify({ op, payload }));
  const inPtr = wasm.alloc(inputBytes.length);
  if (inPtr === 0) {
    throw new Error("WASM allocation failed");
  }

  let packed = 0n;
  try {
    new Uint8Array(wasm.memory.buffer, inPtr, inputBytes.length).set(inputBytes);
    packed = wasm.wasm_call(inPtr, inputBytes.length);
  } finally {
    wasm.dealloc(inPtr, inputBytes.length);
  }

  const outPtr = Number(packed >> 32n);
  const outLen = Number(packed & 0xffffffffn);
  if (outPtr === 0 || outLen === 0) {
    throw new Error("WASM call returned empty pointer");
  }

  let respText = "";
  try {
    const outBytes = new Uint8Array(wasm.memory.buffer, outPtr, outLen);
    respText = decoder.decode(outBytes);
  } finally {
    wasm.dealloc(outPtr, outLen);
  }

  const parsed = JSON.parse(respText) as { ok: boolean; data?: T; error?: string };
  if (!parsed.ok) {
    throw new Error(parsed.error || "WASM operation failed");
  }
  return parsed.data as T;
}

const SESSION_COOKIE = "ht_session";
const RATE_WINDOW_MS = 15 * 60 * 1000;
const RATE_MAX_FAILS = 5;
const failedAttempts = new Map<string, number[]>();

function getAuthEnv() {
  const username = Netlify.env.get("HEALTH_USER") ?? "";
  const passwordHash = Netlify.env.get("HEALTH_PASSWORD_HASH") ?? "";
  const sessionSecret = Netlify.env.get("SESSION_SECRET") ?? "";
  const dataEncKey = Netlify.env.get("DATA_ENCRYPTION_KEY") ?? "";
  const configured =
    username.trim().length > 0 &&
    passwordHash.trim().length > 0 &&
    sessionSecret.trim().length > 0;
  return { username, passwordHash, sessionSecret, dataEncKey, configured };
}

function getBlobStore(context: Context) {
  const ctxName = context.deploy?.context || "dev";
  const storeName =
    ctxName === "production"
      ? "health-tracker-prod"
      : `health-tracker-${ctxName.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
  return getStore({ name: storeName, consistency: "strong" });
}

function jsonResponse(body: unknown, status = 200, extraHeaders?: Record<string, string>) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

function randomBase64Nonce(): string {
  const nonce = new Uint8Array(12);
  crypto.getRandomValues(nonce);
  let bin = "";
  for (const b of nonce) bin += String.fromCharCode(b);
  return btoa(bin);
}

async function readProfile(context: Context, keySecret: string): Promise<Record<string, unknown> | null> {
  const store = getBlobStore(context);
  const raw = await store.get("profile.json", { consistency: "strong", type: "text" });
  if (!raw || !raw.trim()) return null;
  const plain = await callWasm<string>("decrypt_envelope", { data: raw, key_secret: keySecret });
  return JSON.parse(plain) as Record<string, unknown>;
}

async function writeProfile(context: Context, profile: unknown, keySecret: string): Promise<void> {
  const store = getBlobStore(context);
  const plain = JSON.stringify(profile, null, 2);
  const payload =
    keySecret.trim().length > 0
      ? await callWasm<string>("encrypt_envelope", {
          plaintext: plain,
          key_secret: keySecret,
          nonce_b64: randomBase64Nonce(),
        })
      : plain;
  await store.set("profile.json", payload);
}

async function readLogsNdjson(context: Context, keySecret: string): Promise<string> {
  const store = getBlobStore(context);
  const raw = await store.get("logs.ndjson", { consistency: "strong", type: "text" });
  if (!raw || !raw.trim()) return "";
  return await callWasm<string>("decrypt_envelope", { data: raw, key_secret: keySecret });
}

async function writeLogsNdjson(context: Context, ndjson: string, keySecret: string): Promise<void> {
  const store = getBlobStore(context);
  const payload =
    keySecret.trim().length > 0
      ? await callWasm<string>("encrypt_envelope", {
          plaintext: ndjson,
          key_secret: keySecret,
          nonce_b64: randomBase64Nonce(),
        })
      : ndjson;
  await store.set("logs.ndjson", payload);
}

const ALLOWED_NATIVE_ORIGINS = new Set([
  "tauri://localhost",
  "http://tauri.localhost",
  "https://tauri.localhost",
  "http://localhost:1420",
]);

function getAllowedOrigin(req: Request): string | null {
  const origin = req.headers.get("origin");
  if (!origin) return null;
  if (ALLOWED_NATIVE_ORIGINS.has(origin)) return origin;
  const extra = (Netlify.env.get("ALLOWED_ORIGINS") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return extra.includes(origin) ? origin : null;
}

function withCors(res: Response, req: Request): Response {
  const allowed = getAllowedOrigin(req);
  if (!allowed) return res;
  const headers = new Headers(res.headers);
  headers.set("access-control-allow-origin", allowed);
  headers.set("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
  headers.set("access-control-allow-headers", "Content-Type, Authorization, X-Client-Mode");
  headers.set("vary", "Origin");
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

function extractToken(req: Request, context: Context): string | null {
  const cookieToken = context.cookies.get(SESSION_COOKIE);
  if (cookieToken) return cookieToken;
  const authHdr = req.headers.get("authorization") ?? "";
  if (authHdr.toLowerCase().startsWith("bearer ")) {
    return authHdr.slice(7).trim() || null;
  }
  return null;
}

async function requireAuth(req: Request, context: Context) {
  const env = getAuthEnv();
  if (!env.configured) {
    return { ok: false as const, resp: jsonResponse({ error: "Server authentication env vars not configured" }, 503) };
  }
  const token = extractToken(req, context);
  if (!token) {
    return { ok: false as const, resp: jsonResponse({ error: "Authentication required" }, 401) };
  }
  const claims = await callWasm<{ sub: string; exp: number } | null>("verify_session", {
    token,
    secret: env.sessionSecret,
    now_unix: Math.floor(Date.now() / 1000),
  });
  if (!claims) {
    return { ok: false as const, resp: jsonResponse({ error: "Session expired or invalid" }, 401) };
  }
  return { ok: true as const, env, username: claims.sub };
}

function checkRateLimit(ip: string): number | null {
  const now = Date.now();
  const list = (failedAttempts.get(ip) ?? []).filter((ts) => now - ts < RATE_WINDOW_MS);
  failedAttempts.set(ip, list);
  if (list.length >= RATE_MAX_FAILS) {
    const oldest = list[0];
    return Math.max(1, Math.ceil((RATE_WINDOW_MS - (now - oldest)) / 1000));
  }
  return null;
}

export default async (req: Request, context: Context) => {
  if (req.method.toUpperCase() === "OPTIONS") {
    return withCors(new Response(null, { status: 204 }), req);
  }
  const resp = await handleRequest(req, context);
  return withCors(resp, req);
};

async function handleRequest(req: Request, context: Context): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const method = req.method.toUpperCase();

  try {
    if (path === "/api/health" && method === "GET") {
      return jsonResponse({ status: "ok", runtime: "netlify-wasm" });
    }

    if (path === "/api/auth/status" && method === "GET") {
      const env = getAuthEnv();
      const token = extractToken(req, context);
      const claims =
        env.configured && token
          ? await callWasm<{ sub: string; exp: number } | null>("verify_session", {
              token,
              secret: env.sessionSecret,
              now_unix: Math.floor(Date.now() / 1000),
            })
          : null;
      const hasProfile = claims ? (await readProfile(context, env.dataEncKey)) !== null : false;
      return jsonResponse({
        configured: env.configured,
        authenticated: Boolean(claims),
        username: claims?.sub ?? null,
        has_profile: hasProfile,
      });
    }

    if (path === "/api/auth/login" && method === "POST") {
      const env = getAuthEnv();
      if (!env.configured) {
        return jsonResponse({ error: "Authentication env vars are not configured on Netlify" }, 503);
      }
      const clientIp = context.ip || "unknown";
      const waitSecs = checkRateLimit(clientIp);
      if (waitSecs !== null) {
        return jsonResponse(
          { error: `Too many failed attempts. Try again in ${waitSecs}s.`, retry_after: waitSecs },
          429,
          { "retry-after": String(waitSecs) }
        );
      }

      const body = (await req.json()) as { username?: string; password?: string; remember_me?: boolean };
      const userOk = (body.username ?? "").trim() === env.username.trim();
      const passOk = await callWasm<boolean>("verify_password", {
        password: body.password ?? "",
        stored_hash: env.passwordHash,
      });

      if (!userOk || !passOk) {
        const list = failedAttempts.get(clientIp) ?? [];
        list.push(Date.now());
        failedAttempts.set(clientIp, list);
        return jsonResponse({ error: "Invalid username or password" }, 401);
      }

      failedAttempts.delete(clientIp);
      const ttl = body.remember_me ? 30 * 24 * 3600 : 24 * 3600;
      const exp = Math.floor(Date.now() / 1000) + ttl;
      const token = await callWasm<string>("sign_session", {
        username: env.username,
        exp_unix: exp,
        secret: env.sessionSecret,
      });

      const isHttps = url.protocol === "https:";
      context.cookies.set({
        name: SESSION_COOKIE,
        value: token,
        httpOnly: true,
        secure: isHttps,
        sameSite: "Strict",
        path: "/",
        maxAge: ttl,
      });

      const hasProfile = (await readProfile(context, env.dataEncKey)) !== null;
      const isNative = (req.headers.get("x-client-mode") ?? "").trim().toLowerCase() === "native";
      const payload: Record<string, unknown> = {
        authenticated: true,
        username: env.username,
        has_profile: hasProfile,
      };
      if (isNative) {
        payload.token = token;
      }
      return jsonResponse(payload);
    }

    if (path === "/api/auth/logout" && method === "POST") {
      context.cookies.delete({ name: SESSION_COOKIE, path: "/" });
      return jsonResponse({ authenticated: false });
    }

    // All endpoints below require authentication
    const auth = await requireAuth(req, context);
    if (!auth.ok) return auth.resp;
    const { dataEncKey } = auth.env;

    if (path === "/api/profile" && method === "GET") {
      const profile = await readProfile(context, dataEncKey);
      return jsonResponse({ profile });
    }

    if (path === "/api/profile/preview" && method === "POST") {
      const profile = await req.json();
      const preview = await callWasm("preview_profile", profile);
      return jsonResponse({ preview });
    }

    if (path === "/api/profile" && method === "PUT") {
      const incoming = (await req.json()) as Record<string, unknown>;
      const existing = await readProfile(context, dataEncKey);
      const nowIso = new Date().toISOString();
      if (!incoming.created_at) {
        incoming.created_at = existing?.created_at ?? nowIso;
      }
      incoming.updated_at = nowIso;

      const validated = await callWasm<Record<string, unknown>>("validate_profile", incoming);
      const preview = await callWasm("preview_profile", validated);
      await writeProfile(context, validated, dataEncKey);

      const ndjson = await readLogsNdjson(context, dataEncKey);
      const logs = await callWasm<Array<{ category: string }>>("parse_ndjson", { text: ndjson });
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
        const updatedNdjson = await callWasm<string>("upsert_log", {
          logs_ndjson: ndjson,
          entry: seedEntry,
        });
        await writeLogsNdjson(context, updatedNdjson, dataEncKey);
      }

      return jsonResponse({ profile: validated, preview });
    }

    if (path === "/api/dashboard" && method === "GET") {
      const profile = await readProfile(context, dataEncKey);
      if (!profile) {
        return jsonResponse({ has_profile: false, profile: null, dashboard: null });
      }
      const logsNdjson = await readLogsNdjson(context, dataEncKey);
      const today = url.searchParams.get("today")?.trim() || new Date().toISOString().slice(0, 10);
      const dashboard = await callWasm("dashboard", {
        profile,
        logs_ndjson: logsNdjson,
        today,
      });
      return jsonResponse({ has_profile: true, profile, dashboard });
    }

    if (path === "/api/logs" && method === "GET") {
      const logsNdjson = await readLogsNdjson(context, dataEncKey);
      let logs = await callWasm<Array<Record<string, unknown>>>("parse_ndjson", { text: logsNdjson });
      const category = url.searchParams.get("category");
      const from = url.searchParams.get("from");
      const to = url.searchParams.get("to");
      const search = url.searchParams.get("search")?.trim().toLowerCase();

      if (category && category !== "all") {
        logs = logs.filter((l) => l.category === category);
      }
      if (from) {
        logs = logs.filter((l) => String(l.date) >= from);
      }
      if (to) {
        logs = logs.filter((l) => String(l.date) <= to);
      }
      if (search) {
        logs = logs.filter((l) =>
          [l.note, l.meal_name, l.exercise_name, l.date]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(search))
        );
      }
      logs.reverse();
      return jsonResponse({ logs });
    }

    if (path === "/api/logs" && method === "POST") {
      const entry = (await req.json()) as Record<string, unknown>;
      if (!entry.id || String(entry.id).trim() === "") {
        entry.id = crypto.randomUUID();
      }
      if (!entry.timestamp || String(entry.timestamp).trim() === "") {
        entry.timestamp = new Date().toISOString();
      }
      const logsNdjson = await readLogsNdjson(context, dataEncKey);
      const updated = await callWasm<string>("upsert_log", {
        logs_ndjson: logsNdjson,
        entry,
      });
      await writeLogsNdjson(context, updated, dataEncKey);
      return jsonResponse({ entry }, 201);
    }

    if (path.startsWith("/api/logs/") && method === "PUT") {
      const id = decodeURIComponent(path.slice("/api/logs/".length));
      const entry = (await req.json()) as Record<string, unknown>;
      entry.id = id;
      if (!entry.timestamp || String(entry.timestamp).trim() === "") {
        entry.timestamp = new Date().toISOString();
      }
      const logsNdjson = await readLogsNdjson(context, dataEncKey);
      const updated = await callWasm<string>("upsert_log", {
        logs_ndjson: logsNdjson,
        entry,
      });
      await writeLogsNdjson(context, updated, dataEncKey);
      return jsonResponse({ entry });
    }

    if (path.startsWith("/api/logs/") && method === "DELETE") {
      const id = decodeURIComponent(path.slice("/api/logs/".length));
      const logsNdjson = await readLogsNdjson(context, dataEncKey);
      const res = await callWasm<{ deleted: boolean; logs_ndjson: string }>("delete_log", {
        logs_ndjson: logsNdjson,
        id,
      });
      if (!res.deleted) {
        return jsonResponse({ error: "Log entry not found" }, 404);
      }
      await writeLogsNdjson(context, res.logs_ndjson, dataEncKey);
      return jsonResponse({ deleted: true });
    }

    if (path === "/api/export" && method === "GET") {
      const format = url.searchParams.get("format") || "json";
      const profile = await readProfile(context, dataEncKey);
      const logsNdjson = await readLogsNdjson(context, dataEncKey);

      if (format === "ndjson") {
        return new Response(logsNdjson, {
          status: 200,
          headers: {
            "content-type": "application/x-ndjson; charset=utf-8",
            "content-disposition": 'attachment; filename="health-logs.ndjson"',
            "cache-control": "no-store",
          },
        });
      }
      if (format === "csv") {
        const csv = await callWasm<string>("export_csv", { logs_ndjson: logsNdjson });
        return new Response(csv, {
          status: 200,
          headers: {
            "content-type": "text/csv; charset=utf-8",
            "content-disposition": 'attachment; filename="health-logs.csv"',
            "cache-control": "no-store",
          },
        });
      }

      const logs = await callWasm("parse_ndjson", { text: logsNdjson });
      return new Response(
        JSON.stringify(
          {
            exported_at: new Date().toISOString(),
            profile,
            logs,
          },
          null,
          2
        ),
        {
          status: 200,
          headers: {
            "content-type": "application/json; charset=utf-8",
            "content-disposition": 'attachment; filename="health-backup.json"',
            "cache-control": "no-store",
          },
        }
      );
    }

    if (path === "/api/import" && method === "POST") {
      const body = (await req.json()) as { mode?: string; format?: string; content?: string };
      const mode = body.mode || "merge";
      const format = body.format || "json";
      const content = body.content || "";

      let incomingLogs: Array<Record<string, unknown>> = [];
      let incomingProfile: Record<string, unknown> | null = null;

      if (format === "ndjson") {
        incomingLogs = await callWasm("parse_ndjson", { text: content });
      } else {
        const parsed = JSON.parse(content) as {
          profile?: Record<string, unknown>;
          logs?: Array<Record<string, unknown>>;
        };
        if (parsed.profile) incomingProfile = parsed.profile;
        incomingLogs = parsed.logs ?? [];
      }

      if (incomingProfile) {
        const validated = await callWasm("validate_profile", incomingProfile);
        await writeProfile(context, validated, dataEncKey);
      }

      let currentNdjson = mode === "replace" ? "" : await readLogsNdjson(context, dataEncKey);
      let importedCount = 0;
      for (const entry of incomingLogs) {
        if (!entry.id || String(entry.id).trim() === "") {
          entry.id = crypto.randomUUID();
        }
        if (!entry.timestamp || String(entry.timestamp).trim() === "") {
          entry.timestamp = new Date().toISOString();
        }
        try {
          currentNdjson = await callWasm<string>("upsert_log", {
            logs_ndjson: currentNdjson,
            entry,
          });
          importedCount += 1;
        } catch {
          // Skip invalid entries during bulk import
        }
      }

      await writeLogsNdjson(context, currentNdjson, dataEncKey);
      const totalLogs = await callWasm<Array<unknown>>("parse_ndjson", { text: currentNdjson });
      return jsonResponse({ imported_count: importedCount, total_logs: totalLogs.length });
    }

    if (path === "/api/sync" && method === "POST") {
      const body = (await req.json()) as {
        upserts?: Array<Record<string, unknown>>;
        deletes?: string[];
        today?: string;
      };
      let currentNdjson = await readLogsNdjson(context, dataEncKey);
      const existingLogs = await callWasm<Array<Record<string, unknown>>>("parse_ndjson", {
        text: currentNdjson,
      });
      const existingMap = new Map<string, string>();
      for (const item of existingLogs) {
        if (item.id && item.timestamp) {
          existingMap.set(String(item.id), String(item.timestamp));
        }
      }

      let syncedUpserts = 0;
      for (const entry of body.upserts ?? []) {
        if (!entry.id || String(entry.id).trim() === "") {
          entry.id = crypto.randomUUID();
        }
        if (!entry.timestamp || String(entry.timestamp).trim() === "") {
          entry.timestamp = new Date().toISOString();
        }
        const prevTs = existingMap.get(String(entry.id));
        if (prevTs && prevTs > String(entry.timestamp)) {
          continue;
        }
        try {
          currentNdjson = await callWasm<string>("upsert_log", {
            logs_ndjson: currentNdjson,
            entry,
          });
          syncedUpserts += 1;
        } catch {
          // Skip invalid entry
        }
      }

      let syncedDeletes = 0;
      for (const delId of body.deletes ?? []) {
        const res = await callWasm<{ deleted: boolean; logs_ndjson: string }>("delete_log", {
          logs_ndjson: currentNdjson,
          id: delId,
        });
        if (res.deleted) {
          currentNdjson = res.logs_ndjson;
          syncedDeletes += 1;
        }
      }

      await writeLogsNdjson(context, currentNdjson, dataEncKey);
      const profile = await readProfile(context, dataEncKey);
      const today = body.today?.trim() || new Date().toISOString().slice(0, 10);
      const dashboard = profile
        ? await callWasm("dashboard", { profile, logs_ndjson: currentNdjson, today })
        : null;
      const logs = await callWasm<Array<Record<string, unknown>>>("parse_ndjson", {
        text: currentNdjson,
      });
      logs.reverse();

      return jsonResponse({
        synced_upserts: syncedUpserts,
        synced_deletes: syncedDeletes,
        total_logs: logs.length,
        profile,
        dashboard,
        logs,
      });
    }

    return jsonResponse({ error: "Not found" }, 404);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Internal server error";
    const status = message.startsWith("Invalid") || message.includes("must be") || message.includes("requires") ? 400 : 500;
    return jsonResponse({ error: message }, status);
  }
}

export const config: Config = {
  path: ["/api/*"],
};

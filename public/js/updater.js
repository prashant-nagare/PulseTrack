export const FALLBACK_VERSION = "0.4.0";
const REPO_URL = "https://github.com/prashant-nagare/PulseTrack";
const LATEST_RELEASE_API = "https://api.github.com/repos/prashant-nagare/PulseTrack/releases/latest";
const KEY_DONT_REMIND = "ht_update_dont_remind";

function getTauriInvoke() {
  return window.__TAURI_INTERNALS__?.invoke ?? null;
}

export async function getCurrentVersion() {
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      const v = await invoke("get_app_version");
      if (v && typeof v === "string") return v.trim();
    } catch {
      // Fallback to static version
    }
  }
  return FALLBACK_VERSION;
}

export function compareSemver(a, b) {
  const parse = (v) =>
    String(v || "")
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => parseInt(n, 10) || 0);
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const da = pa[i] ?? 0;
    const db = pb[i] ?? 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

export function isDontRemindEnabled() {
  return localStorage.getItem(KEY_DONT_REMIND) === "true";
}

export function setDontRemind(val) {
  if (val) {
    localStorage.setItem(KEY_DONT_REMIND, "true");
  } else {
    localStorage.removeItem(KEY_DONT_REMIND);
  }
}

export function pickDownloadUrl(release) {
  const fallback = release?.html_url || `${REPO_URL}/releases/latest`;
  const isAndroid = /android/i.test(navigator.userAgent || "");
  if (isAndroid && Array.isArray(release?.assets)) {
    const apk = release.assets.find((a) =>
      String(a?.name || "").toLowerCase().endsWith(".apk")
    );
    if (apk?.browser_download_url) {
      return apk.browser_download_url;
    }
  }
  return fallback;
}

export async function openReleaseUrl(url) {
  const target =
    typeof url === "string" && url.startsWith(REPO_URL)
      ? url
      : `${REPO_URL}/releases/latest`;
  const invoke = getTauriInvoke();
  if (invoke) {
    try {
      await invoke("open_release_url", { url: target });
      return;
    } catch {
      // Fall back to browser window.open
    }
  }
  window.open(target, "_blank", "noopener,noreferrer");
}

function summarizeNotes(raw) {
  const clean = String(raw || "")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/[`*_>]/g, "")
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 5)
    .join("\n");
  return clean || "New version includes improvements and fixes.";
}

export async function checkForUpdate({ manual = false } = {}) {
  const currentVersion = await getCurrentVersion();
  if (!manual && isDontRemindEnabled()) {
    return { skipped: true, updateAvailable: false, currentVersion };
  }

  const res = await fetch(LATEST_RELEASE_API, {
    headers: { accept: "application/vnd.github+json" },
  });
  if (!res.ok) {
    throw new Error(`Update check failed (${res.status})`);
  }
  const release = await res.json();
  const latestTag = String(release?.tag_name || "").trim();
  const latestVersion = latestTag.replace(/^v/i, "");
  const updateAvailable = Boolean(latestVersion) && compareSemver(latestVersion, currentVersion) > 0;

  return {
    skipped: false,
    updateAvailable,
    currentVersion,
    latestVersion: latestVersion || currentVersion,
    latestTag: latestTag || `v${currentVersion}`,
    title: String(release?.name || `PulseTrack ${latestTag}`),
    notes: summarizeNotes(release?.body),
    downloadUrl: pickDownloadUrl(release),
    releaseUrl: String(release?.html_url || `${REPO_URL}/releases/latest`),
  };
}

async function request(path, options = {}) {
  const res = await fetch(path, {
    credentials: "same-origin",
    headers: {
      "content-type": "application/json",
      ...(options.headers || {}),
    },
    ...options,
  });

  const contentType = res.headers.get("content-type") || "";
  const data = contentType.includes("application/json")
    ? await res.json()
    : await res.text();

  if (!res.ok) {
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

export const api = {
  authStatus: () => request("/api/auth/status"),
  login: (username, password, remember_me) =>
    request("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password, remember_me }),
    }),
  logout: () => request("/api/auth/logout", { method: "POST" }),
  getProfile: () => request("/api/profile"),
  previewProfile: (profile) =>
    request("/api/profile/preview", {
      method: "POST",
      body: JSON.stringify(profile),
    }),
  saveProfile: (profile) =>
    request("/api/profile", {
      method: "PUT",
      body: JSON.stringify(profile),
    }),
  getDashboard: (today) =>
    request(`/api/dashboard?today=${encodeURIComponent(today)}`),
  getLogs: ({ category = "all", search = "" } = {}) => {
    const qs = new URLSearchParams();
    if (category) qs.set("category", category);
    if (search) qs.set("search", search);
    return request(`/api/logs?${qs.toString()}`);
  },
  createLog: (entry) =>
    request("/api/logs", {
      method: "POST",
      body: JSON.stringify(entry),
    }),
  updateLog: (id, entry) =>
    request(`/api/logs/${encodeURIComponent(id)}`, {
      method: "PUT",
      body: JSON.stringify(entry),
    }),
  deleteLog: (id) =>
    request(`/api/logs/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  importBackup: (payload) =>
    request("/api/import", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
};

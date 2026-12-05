import { reportDiagnostic } from "../lib/diagnostics.js";
const base = (import.meta.env?.VITE_API_ORIGIN || "").replace(/\/+$/, "");
const safeMethods = new Set(["GET", "HEAD"]);
let refreshing;
let sessionEpoch = 0;
export function clearLocalSession() {
  sessionEpoch++;
  window.dispatchEvent(
    new CustomEvent("smartstation-session", { detail: null }),
  );
}

export class ApiError extends Error {
  constructor(status, message, errors = []) {
    super(message);
    this.status = status;
    this.errors = errors;
  }
}

async function request(path, { method = "GET", body, signal, binary } = {}) {
  const headers = { Accept: binary ? "*/*" : "application/json" };
  if (!safeMethods.has(method)) headers["X-CSRF-Protection"] = "1";
  if (body !== undefined) headers["Content-Type"] = "application/json";
  let response;
  try {
    response = await fetch(`${base}/api${path}`, {
      method,
      headers,
      signal,
      credentials: "include",
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (error.name === "AbortError") throw error;
    throw new ApiError(
      0,
      "Could not reach the server. Check the connection and try again.",
    );
  }
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    const requestId = response.headers?.get("X-Request-ID");
    if (response.status >= 500)
      reportDiagnostic("api.request.failed", {
        status: response.status,
        requestId,
      });
    const failure = new ApiError(
      response.status,
      payload?.message || `Request failed (${response.status}).`,
      Array.isArray(payload?.errors) ? payload.errors : [],
    );
    if (typeof requestId === "string" && /^[0-9a-f-]{36}$/i.test(requestId))
      failure.requestId = requestId;
    throw failure;
  }
  if (response.status === 204) return undefined;
  return binary ? response.blob() : response.json();
}

function refresh() {
  if (!refreshing) {
    const epoch = sessionEpoch;
    async function renew() {
      // Another tab may have rotated the cookie while this tab waited.
      const session = await request("/auth/me").catch((error) => {
        if (error.status !== 401) throw error;
      });
      const result =
        session || (await request("/auth/refresh", { method: "POST" }));
      if (epoch !== sessionEpoch) throw new ApiError(401, "Sign in again.");
      return result;
    }
    refreshing = (
      navigator.locks
        ? navigator.locks.request("smartstation-session", renew)
        : renew()
    ).finally(() => {
      refreshing = undefined;
    });
  }
  return refreshing;
}

export async function api(path, options = {}) {
  const epoch = sessionEpoch;
  try {
    return await request(path, options);
  } catch (error) {
    if (error.status !== 401 || options.public) throw error;
    try {
      const { user } = await refresh();
      if (epoch !== sessionEpoch) throw new ApiError(401, "Sign in again.");
      window.dispatchEvent(
        new CustomEvent("smartstation-session", { detail: user }),
      );
    } catch (refreshError) {
      if (refreshError.status === 401 && epoch === sessionEpoch) {
        window.dispatchEvent(
          new CustomEvent("smartstation-session", { detail: null }),
        );
      }
      throw refreshError;
    }
    return request(path, options);
  }
}

export async function restoreSession() {
  const epoch = sessionEpoch;
  try {
    const { user } = await request("/auth/me");
    return epoch === sessionEpoch ? user : null;
  } catch (error) {
    if (error.status !== 401) throw error;
  }
  try {
    const { user } = await refresh();
    return epoch === sessionEpoch ? user : null;
  } catch (error) {
    if (error.status !== 401) throw error;
    return null;
  }
}

export async function signOut() {
  if (refreshing) await refreshing.catch(() => {});
  await request("/auth/logout", { method: "POST" });
}

export function query(path, values) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value !== "" && value != null) params.set(key, String(value));
  }
  return params.size ? `${path}?${params}` : path;
}

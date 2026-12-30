import axios, { AxiosError } from "axios";
import { isDesktopRuntime } from "./runtime.js";
import { cancelDesktopRequest, desktopRequest } from "./http.js";

function createRequestId() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return crypto.randomUUID();
  }
  return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function normalizeHeaders(headers) {
  const result = {};
  if (!headers) return result;
  const plain = typeof headers.toJSON === "function" ? headers.toJSON() : headers;
  for (const [key, value] of Object.entries(plain)) {
    if (value == null) continue;
    const name = key.toLowerCase();
    // Native code adds Miniflux credentials itself. Never forward them from JS.
    if (name === "authorization" || name === "x-auth-token" || name === "cookie") {
      continue;
    }
    result[name] = Array.isArray(value) ? value.join(", ") : String(value);
  }
  return result;
}

function normalizeBody(data) {
  if (data == null) return null;
  if (typeof data === "string") return data;
  if (data instanceof URLSearchParams) return data.toString();
  if (data instanceof ArrayBuffer) {
    return new TextDecoder().decode(new Uint8Array(data));
  }
  if (ArrayBuffer.isView(data)) {
    return new TextDecoder().decode(
      new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    );
  }
  return String(data);
}

function parseNativeError(error) {
  const raw =
    typeof error === "string"
      ? error
      : String(error?.message || error || "Desktop request failed");
  const separator = raw.indexOf(":");
  const code = separator > 0 ? raw.slice(0, separator).trim() : raw;
  const message =
    separator > 0 ? raw.slice(separator + 1).trim() || raw : raw;
  if (code === "credential_unavailable" || code === "credential_decrypt_failed" || code === "credential_corrupt") {
    return { code, message, status: 401, statusText: "Unauthorized" };
  }
  if (
    code === "invalid_url" ||
    code === "invalid_method" ||
    code === "request_too_large" ||
    code === "invalid_header" ||
    code === "invalid_request" ||
    code === "duplicate_request"
  ) {
    return { code, message, status: 400, statusText: "Bad Request" };
  }
  if (code === "request_too_large" || code === "response_too_large") {
    return { code, message, status: 413, statusText: "Payload Too Large" };
  }
  return { code, message, status: 0, statusText: "" };
}

export async function desktopAdapter(config) {
  if (!isDesktopRuntime()) {
    throw new AxiosError("Desktop runtime is unavailable", "ERR_NOT_SUPPORT", config);
  }
  if (config.signal?.aborted) {
    throw new AxiosError("canceled", "ERR_CANCELED", config);
  }
  if (!config.accountId) {
    throw new AxiosError("Missing desktop account id", "ERR_BAD_REQUEST", config);
  }

  const requestId = createRequestId();
  const url = axios.getUri(config);
  const method = (config.method || "get").toUpperCase();
  const headers = normalizeHeaders(config.headers);
  const body = normalizeBody(config.data);
  const timeoutMs =
    Number.isFinite(config.timeout) && config.timeout > 0
      ? Math.min(Math.max(config.timeout, 1000), 180000)
      : null;
  let aborted = false;
  const onAbort = () => {
    aborted = true;
    void cancelDesktopRequest(requestId);
  };
  config.signal?.addEventListener?.("abort", onAbort, { once: true });

  try {
    const response = await desktopRequest({
      requestId,
      accountId: config.accountId,
      method,
      url,
      headers,
      body,
      timeoutMs,
    });
    if (aborted) {
      throw new AxiosError("canceled", "ERR_CANCELED", config);
    }
    const result = {
      data: response.body,
      status: response.status,
      statusText: response.statusText || "",
      headers: Object.fromEntries(
        (response.headers || []).map(([key, value]) => [key.toLowerCase(), value]),
      ),
      config,
      request: { responseUrl: response.url || url },
    };
    const accepted = config.validateStatus
      ? config.validateStatus(response.status)
      : response.status >= 200 && response.status < 300;
    if (!accepted) {
      throw new AxiosError(
        `Request failed with status code ${response.status}`,
        response.status >= 500 ? "ERR_BAD_RESPONSE" : "ERR_BAD_REQUEST",
        config,
        result.request,
        result,
      );
    }
    return result;
  } catch (error) {
    if (error instanceof AxiosError) throw error;
    if (aborted) {
      throw new AxiosError("canceled", "ERR_CANCELED", config);
    }
    const parsed = parseNativeError(error);
    if (parsed.code === "request_cancelled") {
      throw new AxiosError("canceled", "ERR_CANCELED", config);
    }
    if (parsed.status) {
      const response = {
        data: { error_message: parsed.message },
        status: parsed.status,
        statusText: parsed.statusText,
        headers: {},
        config,
        request: {},
      };
      throw new AxiosError(
        parsed.message,
        parsed.status >= 500 ? "ERR_BAD_RESPONSE" : "ERR_BAD_REQUEST",
        config,
        {},
        response,
      );
    }
    throw new AxiosError(parsed.message, "ERR_NETWORK", config);
  } finally {
    config.signal?.removeEventListener?.("abort", onAbort);
  }
}


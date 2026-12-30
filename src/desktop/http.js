import { invokeDesktop } from "./runtime.js";

export async function desktopLogin({ serverUrl, username, password, token }) {
  return invokeDesktop("miniflux_login", {
    args: {
      serverUrl,
      authType: token ? "token" : "basic",
      username: username || "",
      password: password || "",
      token: token || "",
    },
  });
}

export async function desktopRequest(args) {
  return invokeDesktop("miniflux_request", { args });
}

export async function cancelDesktopRequest(requestId) {
  try {
    await invokeDesktop("miniflux_cancel", { args: { requestId } });
  } catch {
    // Cancellation is best-effort; the caller already ignores the result.
  }
}

export async function removeDesktopCredential(accountId) {
  return invokeDesktop("credential_remove", { args: { accountId } });
}


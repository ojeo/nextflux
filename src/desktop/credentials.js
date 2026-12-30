import { invokeDesktop, DESKTOP_NOTICES_KEY } from "./runtime.js";
import {
  emptyAccounts,
  migrateLegacyAuth,
} from "../domain/auth/accounts.js";

const ACCOUNTS_KEY = "accounts:v1";
const SETTINGS_KEY = "settings";
const LEGACY_AUTH_KEY = "auth";

function readAccounts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || "null");
    return Array.isArray(parsed?.accounts) ? parsed : emptyAccounts;
  } catch {
    return emptyAccounts;
  }
}

export function queueDesktopNotice(key) {
  if (!key) return;
  try {
    const current = JSON.parse(
      sessionStorage.getItem(DESKTOP_NOTICES_KEY) || "[]",
    );
    const notices = Array.isArray(current) ? current : [];
    if (!notices.includes(key)) notices.push(key);
    sessionStorage.setItem(DESKTOP_NOTICES_KEY, JSON.stringify(notices));
  } catch {
    // A missing sessionStorage must not prevent the app from starting.
  }
}

export function consumeDesktopNotices() {
  try {
    const raw = sessionStorage.getItem(DESKTOP_NOTICES_KEY);
    if (!raw) return [];
    sessionStorage.removeItem(DESKTOP_NOTICES_KEY);
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((key) => typeof key === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Runs before any application module loads in desktop mode.
 *
 * 1. Converts legacy LocalStorage plaintext credentials into DPAPI files via
 *    the native layer, verifies them, and only then strips the plaintext.
 * 2. Refreshes hasCredentials from the native credential files so a copied
 *    portable folder on another user/PC shows the login page instead of
 *    silently breaking the session.
 * 3. Moves the optional AI provider key into DPAPI storage and returns it in
 *    memory only for the current session.
 */
export async function prepareDesktop() {
  const notices = [];
  let state = readAccounts();
  let changed = false;

  if (!localStorage.getItem(ACCOUNTS_KEY) && localStorage.getItem(LEGACY_AUTH_KEY)) {
    try {
      const legacy = JSON.parse(localStorage.getItem(LEGACY_AUTH_KEY));
      state = migrateLegacyAuth(legacy);
    } catch {
      state = emptyAccounts;
    }
    changed = true;
  }

  const accounts = [];
  for (const raw of state.accounts || []) {
    const account = { ...raw };
    const secret =
      account.authType === "token" ? account.token : account.password;
    if (typeof secret === "string" && secret.length > 0) {
      await invokeDesktop("credential_import", {
        args: {
          accountId: account.id,
          serverUrl: account.serverUrl,
          authType: account.authType,
          username: account.username,
          secret,
          userId:
            account.userId == null ? null : String(account.userId),
        },
      });
      account.hasCredentials = true;
      changed = true;
    }
    delete account.password;
    delete account.token;
    if (account.hasCredentials !== true) {
      account.hasCredentials = false;
    }
    accounts.push(account);
  }

  const candidates = accounts.filter((account) => account.hasCredentials);
  if (candidates.length > 0) {
    const statuses = await invokeDesktop("credentials_status", {
      args: { accountIds: candidates.map((account) => account.id) },
    });
    const byId = new Map(statuses.map((item) => [item.id, item.status]));
    for (const account of accounts) {
      if (!account.hasCredentials) continue;
      if (byId.get(account.id) !== "ok") {
        account.hasCredentials = false;
        changed = true;
        notices.push("desktop.credentialReauth");
      }
    }
  }

  const sanitized = {
    accounts,
    activeAccountId: state.activeAccountId ?? null,
  };
  if (changed || !localStorage.getItem(ACCOUNTS_KEY)) {
    localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(sanitized));
  }
  if (localStorage.getItem(LEGACY_AUTH_KEY) !== null) {
    localStorage.removeItem(LEGACY_AUTH_KEY);
  }

  let aiApiKey = "";
  try {
    const rawSettings = localStorage.getItem(SETTINGS_KEY);
    let settings = null;
    if (rawSettings) {
      try {
        settings = JSON.parse(rawSettings);
      } catch {
        settings = null;
      }
    }
    const embedded =
      typeof settings?.aiApiKey === "string" ? settings.aiApiKey.trim() : "";
    if (embedded) {
      await invokeDesktop("ai_credential_save", { args: { apiKey: embedded } });
      settings.aiApiKey = "";
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      aiApiKey = embedded;
    } else {
      const loaded = await invokeDesktop("ai_credential_load");
      aiApiKey = typeof loaded === "string" ? loaded : "";
    }
  } catch {
    notices.push("desktop.aiCredentialUnavailable");
    aiApiKey = "";
  }

  for (const key of notices) queueDesktopNotice(key);
  return { aiApiKey };
}

export async function saveAiCredential(apiKey) {
  await invokeDesktop("ai_credential_save", { args: { apiKey } });
}


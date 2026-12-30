import { invokeDesktop, isDesktopRuntime } from "./runtime.js";

// Native AI commands return errors as "code: message" strings. Strip the
// transport code so the settings page / toast shows the provider message.
function toErrorMessage(raw) {
  const text =
    typeof raw === "string"
      ? raw
      : String(raw?.message || raw || "AI request failed");
  const separator = text.indexOf(":");
  if (separator > 0) {
    const code = text.slice(0, separator).trim();
    if (/^[a-z][a-z0-9_]*$/.test(code)) {
      return text.slice(separator + 1).trim() || text;
    }
  }
  return text;
}

/**
 * Connection test for the AI settings form (non-streaming, minimal request).
 * The candidate API key from the form is sent only for this check; chat
 * requests never receive a key from JavaScript and use the DPAPI copy instead.
 */
export async function testDesktopAiConnection(args) {
  try {
    await invokeDesktop("ai_chat_test", { args });
  } catch (error) {
    throw new Error(toErrorMessage(error));
  }
}

/**
 * Streams a chat completion through the native Rust transport. `onChunk`
 * receives decoded response text fragments (SSE lines or full JSON), in order.
 * Resolves only after the native "done" event so no chunk arrives after it.
 */
export async function streamDesktopAiChat(args, { onChunk } = {}) {
  if (!isDesktopRuntime()) {
    throw new Error("Desktop runtime is unavailable");
  }
  const { Channel, invoke } = await import("@tauri-apps/api/core");
  return new Promise((resolve, reject) => {
    let settled = false;
    const succeed = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const channel = new Channel();
    channel.onmessage = (message) => {
      if (settled) return;
      if (message?.kind === "chunk" && typeof message.text === "string") {
        try {
          onChunk?.(message.text);
        } catch (error) {
          fail(error);
        }
      } else if (message?.kind === "done") {
        succeed();
      }
    };
    invoke("ai_chat_stream", { args, onEvent: channel }).catch((error) => {
      fail(new Error(toErrorMessage(error)));
    });
  });
}

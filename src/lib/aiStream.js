// Pure helpers for OpenAI-compatible streaming chat responses.
// Kept framework-free so they can be unit-tested with node --test.

// Models such as DeepSeek-R1 / QwQ wrap their reasoning in tags. The tags may
// be split across network chunks, so partial tag prefixes are buffered.
const THINK_OPEN = "\u003cthink\u003e";
const THINK_CLOSE = "\u003c/think\u003e";

// Length of the longest prefix of `str` that could still be the start of a
// trailing `tag`; everything before it can be emitted safely.
export function safeEmitLength(str, tag) {
  for (let i = Math.min(tag.length - 1, str.length); i > 0; i -= 1) {
    if (tag.startsWith(str.slice(str.length - i))) {
      return str.length - i;
    }
  }
  return str.length;
}

// Stateful filter that drops reasoning blocks and emits only visible answer
// text. Returns a `push(delta)` function.
export function createThinkFilter(onChunk) {
  let inThinking = false;
  let pending = "";

  return function push(delta) {
    pending += delta;
    while (pending) {
      if (inThinking) {
        const closeIdx = pending.indexOf(THINK_CLOSE);
        if (closeIdx >= 0) {
          inThinking = false;
          // Skip whitespace directly after the closing tag to avoid blank lines.
          pending = pending.slice(closeIdx + THINK_CLOSE.length).replace(/^\s+/, "");
        } else {
          pending = pending.slice(safeEmitLength(pending, THINK_CLOSE));
          break;
        }
      } else {
        const openIdx = pending.indexOf(THINK_OPEN);
        if (openIdx >= 0) {
          if (openIdx > 0) onChunk(pending.slice(0, openIdx));
          inThinking = true;
          pending = pending.slice(openIdx + THINK_OPEN.length);
        } else {
          const safe = safeEmitLength(pending, THINK_OPEN);
          if (safe > 0) {
            onChunk(pending.slice(0, safe));
            pending = pending.slice(safe);
          }
          break;
        }
      }
    }
  };
}

/**
 * Parses an OpenAI-compatible SSE response, or a complete JSON response for
 * providers that ignore `stream: true`. `push` accepts decoded text chunks in
 * arrival order; `finish` flushes the remaining buffer.
 */
export function createAiStreamParser(onChunk) {
  const pushChunk = createThinkFilter(onChunk);
  let sseBuffer = "";
  let rawBuffer = "";
  let sawEvent = false;

  const processLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed === "data: [DONE]") return;
    if (!trimmed.startsWith("data:")) return;
    const payload = trimmed.slice(5).trim();
    sawEvent = true;
    rawBuffer = "";
    if (!payload || payload === "[DONE]") return;
    try {
      const json = JSON.parse(payload);
      // reasoning_content is ignored on purpose (DeepSeek native API field).
      const delta = json.choices?.[0]?.delta?.content;
      if (typeof delta === "string" && delta) pushChunk(delta);
    } catch {
      // Skip malformed lines, matching the upstream implementation.
    }
  };

  return {
    push(text) {
      if (!text) return;
      if (!sawEvent) rawBuffer += text;
      sseBuffer += text;
      const lines = sseBuffer.split("\n");
      sseBuffer = lines.pop() ?? "";
      for (const line of lines) processLine(line);
    },
    finish() {
      const rest = sseBuffer.trim();
      if (rest) processLine(rest);
      sseBuffer = "";
      if (!sawEvent && rawBuffer.trim()) {
        try {
          const json = JSON.parse(rawBuffer.trim());
          const content =
            json.choices?.[0]?.message?.content ??
            json.choices?.[0]?.delta?.content ??
            json.choices?.[0]?.text;
          if (typeof content === "string" && content) pushChunk(content);
        } catch {
          // Non-JSON and non-SSE responses produce no summary text.
        }
      }
      rawBuffer = "";
    },
  };
}

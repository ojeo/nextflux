import { settingsState } from "@/stores/settingsStore.js";
import { isDesktopRuntime } from "@/desktop/runtime.js";
import { createAiStreamParser } from "@/lib/aiStream.js";

const getPlainText = (html) => {
  try {
    const doc = new DOMParser().parseFromString(html, "text/html");
    return doc.body.innerText.replace(/\s+/g, " ").trim();
  } catch {
    return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }
};

function buildSummaryRequest(baseUrl, aiModel, aiPrompt, title, plainText) {
  return {
    url: `${baseUrl}/chat/completions`,
    body: {
      model: aiModel,
      stream: true,
      messages: [
        {
          role: "system",
          content: aiPrompt,
        },
        {
          role: "user",
          content: `Please summarize this article:\n\nTitle: ${title}\n\n${plainText.slice(0, 8000)}`,
        },
      ],
      max_tokens: 2000,
      temperature: 0.3,
    },
  };
}

export const summarizeArticleStream = async (article, { onChunk, onDone, onError }) => {
  const { aiApiKey, aiBaseUrl, aiModel, aiPrompt } = settingsState.get();

  if (!aiApiKey) {
    onError(new Error("AI API Key not configured"));
    return;
  }

  const plainText = getPlainText(article.content || "");
  const title = article.title || "";
  const baseUrl = aiBaseUrl.replace(/\/+$/, "");
  const { url, body } = buildSummaryRequest(
    baseUrl,
    aiModel,
    aiPrompt,
    title,
    plainText,
  );
  const parser = createAiStreamParser(onChunk);

  // Desktop: Rust reads the API key from DPAPI and performs the request outside
  // the WebView, so the provider does not need CORS headers. The Web build keeps
  // the upstream fetch implementation.
  if (isDesktopRuntime()) {
    try {
      const { streamDesktopAiChat } = await import("@/desktop/ai.js");
      await streamDesktopAiChat(
        {
          baseUrl,
          model: aiModel,
          messages: body.messages,
          maxTokens: body.max_tokens,
          temperature: body.temperature,
        },
        { onChunk: (text) => parser.push(text) },
      );
      parser.finish();
      onDone();
    } catch (err) {
      onError(err);
    }
    return;
  }

  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${aiApiKey}`,
      },
      body: JSON.stringify(body),
    });
  } catch (err) {
    onError(err);
    return;
  }

  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    onError(new Error(error?.error?.message || `API error: ${response.status}`));
    return;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (value) parser.push(decoder.decode(value, { stream: true }));
      if (done) {
        const tail = decoder.decode();
        if (tail) parser.push(tail);
        parser.finish();
        break;
      }
    }
    onDone();
  } catch (err) {
    onError(err);
  }
};

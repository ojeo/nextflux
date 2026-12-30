import http from "node:http";

export const AI_E2E_KEY = "sk-ai-e2e-secret";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const lt = String.fromCharCode(60);
const gt = String.fromCharCode(62);
const THINK_OPEN = lt + "think" + gt;
const THINK_CLOSE = lt + "/think" + gt;
export const AI_SUMMARY_TEXT = "AI summary: 测试文章总结完成。";

/**
 * Minimal OpenAI-compatible gateway that mirrors the local WorkBuddy gateway:
 * no Access-Control-* response headers, OPTIONS preflight answered with 403.
 * A WebView fetch therefore always fails with a CORS error, while the native
 * Rust transport reaches it normally.
 */
export async function startMockAiGateway({ port = 18091, apiKey = AI_E2E_KEY } = {}) {
  const requests = [];

  const sendJson = (res, status, payload) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify(payload));
  };

  const handle = async (req, res, bodyText) => {
    let body = null;
    try {
      body = JSON.parse(bodyText);
    } catch {
      body = null;
    }
    const messages = Array.isArray(body?.messages) ? body.messages : [];
    requests.push({
      method: req.method,
      path: req.url,
      origin: req.headers.origin ?? null,
      authorizationPresent: typeof req.headers.authorization === "string",
      authValid: req.headers.authorization === `Bearer ${apiKey}`,
      contentType: req.headers["content-type"] ?? null,
      body: {
        model: body?.model ?? null,
        stream: body?.stream === true,
        messageCount: messages.length,
        roles: messages.map((message) => message.role),
        maxTokens: body?.max_tokens ?? null,
        hasArticleTitle: messages.some(
          (message) =>
            typeof message?.content === "string" &&
            message.content.includes("Security Test Article"),
        ),
      },
    });

    // No CORS headers on any response; preflight is rejected outright.
    if (req.method === "OPTIONS") {
      sendJson(res, 403, { error: { message: "preflight blocked" } });
      return;
    }
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      sendJson(res, 404, { error: { message: "not found" } });
      return;
    }
    if (req.headers.authorization !== `Bearer ${apiKey}`) {
      sendJson(res, 401, {
        error: {
          message:
            "invalid gateway api key: copy the key\u2019s secret with the Copy button in Settings \u2192 WorkBuddy \u6a21\u578b\u7f51\u5173",
          type: "invalid_request_error",
          code: "invalid_api_key",
        },
      });
      return;
    }
    if (!body || !Array.isArray(body.messages) || messages.length === 0) {
      sendJson(res, 400, { error: { message: "messages are required" } });
      return;
    }

    if (body.stream === true) {
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      const frame = (delta) =>
        `data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`;
      const head = Buffer.from(
        frame("<thi") +
          frame("nk>" + "内部推理过程" + THINK_CLOSE) +
          frame("AI summary: ") +
          frame("测试文章") +
          frame("总结完成。"),
        "utf8",
      );
      const cut = head.indexOf(Buffer.from("测", "utf8")) + 1;
      res.write(head.subarray(0, cut));
      await sleep(25);
      res.write(head.subarray(cut));
      await sleep(25);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    sendJson(res, 200, {
      id: "chatcmpl-mock",
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: body.model || "mock-model",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: "pong" },
          finish_reason: "stop",
        },
      ],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
  };

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      handle(req, res, Buffer.concat(chunks).toString("utf8")).catch((error) => {
        if (!res.headersSent) sendJson(res, 500, { error: { message: String(error) } });
        else res.end();
      });
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    baseUrl: `${origin}/v1`,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

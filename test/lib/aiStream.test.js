import test from "node:test";
import assert from "node:assert/strict";
import {
  createAiStreamParser,
  createThinkFilter,
  safeEmitLength,
} from "../../src/lib/aiStream.js";

const tag = (name) => String.fromCharCode(60) + name + String.fromCharCode(62);
const THINK_OPEN = tag("think");
const THINK_CLOSE = tag("/think");

function collect() {
  const chunks = [];
  return { chunks, onChunk: (chunk) => chunks.push(chunk), text: () => chunks.join("") };
}

function sseLine(delta) {
  return `data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`;
}

test("safeEmitLength keeps possible trailing tag prefixes buffered", () => {
  assert.equal(safeEmitLength("hello <thi", THINK_OPEN), 6);
  assert.equal(safeEmitLength("hello <think", THINK_OPEN), 6);
  assert.equal(safeEmitLength("hello", THINK_OPEN), 5);
  assert.equal(safeEmitLength("abc</", THINK_CLOSE), 3);
});

test("think filter drops reasoning even when tags split across chunks", () => {
  const out = collect();
  const push = createThinkFilter(out.onChunk);
  push("<thi");
  push("nk>内部推理过程" + THINK_CLOSE.slice(0, 3));
  push(THINK_CLOSE.slice(3) + "\n\n摘要：");
  push("你好");
  assert.equal(out.text(), "摘要：你好");
  assert.ok(!out.text().includes("内部推理"));
});

test("think filter keeps ordinary angle brackets that are not think tags", () => {
  const out = collect();
  const push = createThinkFilter(out.onChunk);
  push("1 <");
  push(" 2 and <b>bold</b>");
  assert.equal(out.text(), "1 < 2 and <b>bold</b>");
});

test("SSE parser emits visible text across arbitrary chunk boundaries", () => {
  const out = collect();
  const parser = createAiStreamParser(out.onChunk);
  const payload =
    sseLine("<thi") +
    sseLine("nk>reasoning" + THINK_CLOSE) +
    sseLine("正文：") +
    `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "hidden" } }] })}\n\n` +
    sseLine("测试完成。") +
    "data: [DONE]\n\n";
  for (let i = 0; i < payload.length; i += 5) {
    parser.push(payload.slice(i, i + 5));
  }
  parser.finish();
  assert.equal(out.text(), "正文：测试完成。");
});

test("SSE parser accepts data lines without a space and CRLF endings", () => {
  const out = collect();
  const parser = createAiStreamParser(out.onChunk);
  parser.push(`data:{"choices":[{"delta":{"content":"A"}}]}\r\n\r\n`);
  parser.push(`data: {"choices":[{"delta":{"content":"B"}}]}\r\n`);
  parser.finish();
  assert.equal(out.text(), "AB");
});

test("JSON fallback handles providers that ignore stream:true", () => {
  const out = collect();
  const parser = createAiStreamParser(out.onChunk);
  const body = JSON.stringify({
    choices: [
      {
        message: {
          role: "assistant",
          content: THINK_OPEN + "hidden reasoning" + THINK_CLOSE + "\n最终回答",
        },
      },
    ],
  }, null, 2);
  for (let i = 0; i < body.length; i += 7) {
    parser.push(body.slice(i, i + 7));
  }
  parser.finish();
  assert.equal(out.text(), "最终回答");
});

test("JSON error bodies and malformed SSE lines do not emit text", () => {
  const out = collect();
  const parser = createAiStreamParser(out.onChunk);
  parser.push(`{"error":{"message":"invalid key"}}`);
  parser.finish();
  const out2 = collect();
  const parser2 = createAiStreamParser(out2.onChunk);
  parser2.push("data: {not json}\n\n");
  parser2.finish();
  assert.equal(out.text(), "");
  assert.equal(out2.text(), "");
});

test("trailing data without newline is processed on finish", () => {
  const out = collect();
  const parser = createAiStreamParser(out.onChunk);
  parser.push(`data: {"choices":[{"delta":{"content":"tail"}}]}`);
  parser.finish();
  assert.equal(out.text(), "tail");
});

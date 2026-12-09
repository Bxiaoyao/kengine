import { expect, it } from "vitest";
import { readRun, readSse } from "./sse";

function chunks(items: Uint8Array[]): Response {
  return new Response(new ReadableStream({
    start(controller) {
      items.forEach(item => controller.enqueue(item));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream; charset=UTF-8" } });
}

it("reads CRLF event blocks across arbitrary byte boundaries", async () => {
  const data = new TextEncoder().encode("event: stage\r\ndata: 正文\r\ndata: 清洗\r\n\r\n");
  const events: unknown[] = [];
  await readSse(chunks([...data].map(value => Uint8Array.of(value))), event => events.push(event));
  expect(events).toEqual([{ event: "stage", data: "正文\n清洗" }]);
});

it("exposes terminal SSE errors and does not interpret them as completed results", async () => {
  const bytes = new TextEncoder().encode('event: error\ndata: {"message":"来源不可用"}\n\n');
  await expect(readRun(chunks([bytes]), () => undefined)).rejects.toThrow("来源不可用");
});

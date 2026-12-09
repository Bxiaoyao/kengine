import type { LiveStage, RunAudit } from "../types/api";

type Message = { event: string; data: string };

export async function readSse(response: Response, onMessage: (message: Message) => void): Promise<void> {
  if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream")) {
    throw new Error("服务未返回流式进度");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  let event = "message";
  let data: string[] = [];
  function line(text: string) {
    if (text === "") {
      if (data.length) onMessage({ event, data: data.join("\n") });
      event = "message";
      data = [];
    } else if (text.startsWith("event:")) {
      event = text.slice(6).replace(/^ /u, "");
    } else if (text.startsWith("data:")) {
      data.push(text.slice(5).replace(/^ /u, ""));
    }
  }
  try {
    for (;;) {
      const chunk = await reader.read();
      pending += decoder.decode(chunk.value, { stream: !chunk.done });
      const lines = pending.split("\n");
      pending = lines.pop() ?? "";
      for (const received of lines) line(received.replace(/\r$/u, ""));
      if (chunk.done) break;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

export async function readRun(response: Response, onStage: (stage: LiveStage) => void): Promise<RunAudit> {
  let result: RunAudit | undefined;
  await readSse(response, ({ event, data }) => {
    if (event === "stage") onStage(JSON.parse(data) as LiveStage);
    if (event === "result") result = JSON.parse(data) as RunAudit;
    if (event === "error") {
      const { message } = JSON.parse(data) as { message?: string };
      throw new Error(message ?? "这轮采集未完成");
    }
  });
  if (!result) throw new Error("连接已断开，可在“查看筛选详情”中查看这次检索的记录");
  return result;
}

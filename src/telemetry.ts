import type { ApiCallTelemetry, RunTotals } from "./db/index.js";

export interface ApiCall {
  kind: "search" | "reader" | "fetch" | "chat" | "embedding";
  provider: string;
  stage: string;
  model?: string;
  cnyPerThousandRequests?: number;
  inputCnyPerMillionTokens?: number;
  outputCnyPerMillionTokens?: number;
}

interface Usage {
  promptTokens?: number;
  completionTokens?: number;
}

export interface StageProgress {
  stage: string;
  state: "started" | "completed" | "failed";
  cost_cny: number | null;
  duration_ms: number;
}

function tokenCount(count: number | undefined): number | null {
  return typeof count === "number" && Number.isSafeInteger(count) && count >= 0 ? count : null;
}

function tokenCost(tokens: number | null, rate: number | undefined): number | null {
  if (tokens === 0 || rate === 0) return 0;
  if (tokens === null || rate === undefined) return null;
  const amount = tokens / 1_000_000 * rate;
  return Number.isFinite(amount) ? amount : null;
}

export class Telemetry {
  private readonly started = performance.now();
  private readonly calls: ApiCallTelemetry[] = [];
  private readonly stageTimes = new Map<string, number>();
  private readonly notices = new Set<string>();

  constructor(private readonly onProgress?: (progress: StageProgress) => void) {}

  private progress(stage: string, state: StageProgress["state"]): void {
    if (!this.onProgress) return;
    const { estimated_cost_cny, duration_ms } = this.totals(0, 0);
    try {
      this.onProgress({ stage, state, cost_cny: estimated_cost_cny, duration_ms });
    } catch { /* Observers cannot change a pipeline outcome. */ }
  }

  notice(message: string): void {
    this.notices.add(message);
  }

  async track<T>(call: ApiCall, operation: (recordUsage: (usage: Usage) => void) => Promise<T>): Promise<T> {
    const started = performance.now();
    let usage: Usage = {};
    let ok = false;
    try {
      const result = await operation((value) => { usage = value; });
      ok = true;
      return result;
    } finally {
      const promptTokens = tokenCount(usage.promptTokens);
      const completionTokens = tokenCount(usage.completionTokens);
      let cost: number | null;
      if (call.kind === "chat" || call.kind === "embedding") {
        const input = tokenCost(promptTokens, call.inputCnyPerMillionTokens);
        const output = call.kind === "chat" ? tokenCost(completionTokens, call.outputCnyPerMillionTokens) : 0;
        cost = input === null || output === null || !Number.isFinite(input + output) ? null : input + output;
      } else if (call.kind === "fetch" && call.cnyPerThousandRequests === undefined) {
        cost = 0;
      } else if (!ok && (call.kind === "search" || call.kind === "reader")) {
        // Timeouts / connection failures never produced a billable response.
        cost = 0;
      } else {
        cost = call.cnyPerThousandRequests === undefined ? null : call.cnyPerThousandRequests / 1_000;
      }
      this.calls.push({
        kind: call.kind,
        provider: call.provider,
        stage: call.stage,
        model: call.model ?? null,
        ok,
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        estimated_cost_cny: cost,
        duration_ms: Math.round(performance.now() - started),
      });
    }
  }

  async stage<T>(name: string, operation: () => Promise<T>): Promise<T> {
    const started = performance.now();
    let state: StageProgress["state"] = "failed";
    this.progress(name, "started");
    try {
      const result = await operation();
      state = "completed";
      return result;
    } finally {
      this.stageTimes.set(name, (this.stageTimes.get(name) ?? 0) + performance.now() - started);
      this.progress(name, state);
    }
  }

  totals(fetched: number, passed: number): RunTotals {
    let total = 0;
    let known = true;
    let searches = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    for (const call of this.calls) {
      if (typeof call.estimated_cost_cny === "number") total += call.estimated_cost_cny;
      else known = false;
      if (call.kind === "search") searches++;
      if (typeof call.prompt_tokens === "number") promptTokens += call.prompt_tokens;
      if (typeof call.completion_tokens === "number") completionTokens += call.completion_tokens;
    }

    return {
      total_fetched: fetched,
      total_passed: passed,
      search_api_calls: searches,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      estimated_cost_cny: known && Number.isFinite(total) ? total : null,
      duration_ms: Math.round(performance.now() - this.started),
      api_calls: [...this.calls],
      stage_timings_ms: Object.fromEntries([...this.stageTimes].map(([name, ms]) => [name, Math.round(ms)])),
      notices: [...this.notices],
    };
  }
}

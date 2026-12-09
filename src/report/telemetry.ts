import type { PipelineRun } from "../db/index.js";
import { displayTime, escapeHtml, formatCost, formatNumber, textList } from "./html.js";

const stages: Readonly<Record<string, string>> = {
  stage0: "路线锚定",
  stage1: "检索规划",
  stage1_discovery: "检索失败",
  "stage1.query_plan": "查询规划模型",
  stage2_search: "搜索",
  stage2_fetch: "正文采集",
  stage2_routing_fetch: "剪藏路由正文采集",
  discovery: "检索批次",
  acquisition: "采集",
  stage3_l0_l1: "L0 粗筛与 L1 物理防重",
  stage3_l2_embedding: "L2 向量生成",
  stage3_l2_fold: "L2 语义折叠",
  stage3_l2: "L2 向量处理",
  stage3_l3: "L3 增量裁判",
  "stage3.l3_judge": "L3 裁判模型",
  stage4: "结构化抽取",
  "stage4.extraction": "结构化抽取模型",
  stage5_report: "报告数据准备",
};

export function stageLabel(stage: string): string {
  return escapeHtml(Object.hasOwn(stages, stage) ? stages[stage] : stage);
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function duration(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  if (ms < 1000) return `${formatNumber(ms)} ms`;
  return `${formatNumber(Math.round(ms / 10) / 100)} 秒`;
}

const kindNames: Readonly<Record<string, string>> = {
  search: "搜索", reader: "Reader", fetch: "正文获取", chat: "模型推理", embedding: "向量嵌入",
};

function kindName(kind: string): string {
  return Object.hasOwn(kindNames, kind) ? kindNames[kind] : kind;
}

interface CostSum { known: number; unknown: number }

function sumCosts(costs: readonly (number | null)[]): CostSum {
  return costs.reduce<CostSum>((sum, cost) => {
    if (cost === null) sum.unknown++;
    else sum.known += cost;
    return sum;
  }, { known: 0, unknown: 0 });
}

function tokenSummary(values: readonly (number | null)[]): string {
  const { known, unknown } = sumCosts(values);
  if (values.length > 0 && unknown === values.length) return "未知";
  return `${formatNumber(known)}${unknown ? `（${unknown} 次未知）` : ""}`;
}

export function renderTelemetry(run: PipelineRun, audit: { rejectedCount: number; quotaCount: number; failureCount: number }, runItemCount: number): string {
  const calls = run.api_calls.map((call) => ({
    stage: asText(call.stage) || "—",
    provider: asText(call.provider) || "—",
    kind: asText(call.kind) || "—",
    model: asText(call.model),
    input: asNumber(call.prompt_tokens),
    output: asNumber(call.completion_tokens),
    cost: asNumber(call.estimated_cost_cny),
    elapsed: asNumber(call.duration_ms),
    result: call.ok === true ? "成功" : call.ok === false ? "失败" : "未知",
  }));
  const knownSpending = sumCosts(calls.map(({ cost }) => cost));
  const subtotal = calls.length ? knownSpending.known : run.estimated_cost_cny;
  const modelGroups = new Map<string, typeof calls>();
  for (const call of calls) {
    if (call.kind !== "chat" && call.kind !== "embedding") continue;
    const key = JSON.stringify([call.kind, call.provider, call.model]);
    const group = modelGroups.get(key) ?? [];
    group.push(call);
    modelGroups.set(key, group);
  }
  const models = [...modelGroups.values()].map((group) => {
    const { model, provider, kind } = group[0];
    const cost = sumCosts(group.map((call) => call.cost));
    return `<tr><th scope="row">${escapeHtml(model || "未记录模型")}<br><span class="meta">${escapeHtml(provider)} · ${escapeHtml(kindName(kind))}</span></th>
      <td>${group.length}</td><td>${tokenSummary(group.map(({ input }) => input))}</td>
      <td>${kind === "embedding" ? "—" : tokenSummary(group.map(({ output }) => output))}</td>
      <td>${formatCost(cost.known)}</td><td>${cost.unknown}</td></tr>`;
  }).join("");
  const requests = calls.map((call) => `<tr><th scope="row">${stageLabel(call.stage)}</th>
    <td>${escapeHtml(kindName(call.kind))}</td><td>${escapeHtml(call.provider)}</td><td>${escapeHtml(call.model || "—")}</td>
    <td>${call.result}</td><td>${formatNumber(call.input)}</td><td>${formatNumber(call.output)}</td>
    <td>${formatCost(call.cost)}</td><td>${duration(call.elapsed)}</td></tr>`).join("");
  const timings = Object.entries(run.stage_timings_ms).flatMap(([stage, value]) => {
    const time = asNumber(value);
    return time === null ? [] : [{ stage, time }];
  });
  const totalTime = asNumber(run.duration_ms) ?? 0;
  const timingList = timings.map(({ stage, time }) => {
    const part = Math.min(time, totalTime);
    const proportion = totalTime > 0 ? ` · ${formatNumber(Math.round(part / totalTime * 1000) / 10)}%` : "";
    return `<li><span>${stageLabel(stage)}</span><meter min="0" max="${totalTime || 1}" value="${part}" aria-hidden="true"></meter>
      <span>${duration(time)}${proportion}</span></li>`;
  }).join("");
  const notices = run.notices.filter((notice) => notice.trim());
  const unknownCost = calls.length || run.estimated_cost_cny !== null ? formatNumber(knownSpending.unknown) : "—";

  return `<div class="stack">
    <p class="meta telemetry-period">开始于 ${displayTime(run.created_at)}${run.finished_at ? ` · 完成于 ${displayTime(run.finished_at)}` : ""}</p>
    <dl class="run-kpis" aria-label="运行指标">
      <div><dt>本轮采集</dt><dd>${formatNumber(run.total_fetched)}</dd></div>
      <div><dt>本轮提纯通过</dt><dd>${formatNumber(runItemCount)}</dd></div>
      <div><dt>内容拒绝</dt><dd>${formatNumber(audit.rejectedCount)}</dd><dd class="kpi-note">系统异常 ${formatNumber(audit.failureCount)}</dd></div>
      ${audit.quotaCount ? `<div><dt>来源配额跳过</dt><dd>${formatNumber(audit.quotaCount)}</dd></div>` : ""}
      <div><dt>搜索 API 调用</dt><dd>${formatNumber(run.search_api_calls)}</dd><dd class="kpi-note">已记录全部请求 ${formatNumber(calls.length)}</dd></div>
      <div><dt>估算总费用</dt><dd>${formatCost(run.estimated_cost_cny)}</dd></div>
      <div><dt>已知费用小计</dt><dd>${formatCost(subtotal)}</dd><dd class="kpi-note">费用未知请求 ${unknownCost}</dd></div>
      <div><dt>管道及报告准备耗时</dt><dd>${duration(run.duration_ms)}</dd></div>
      <div><dt>已记录输入 / 输出令牌</dt><dd>${formatNumber(run.prompt_tokens)} / ${formatNumber(run.completion_tokens)}</dd></div>
    </dl>
    ${notices.length ? `<section class="surface notices"><h3>运行提示</h3>${textList(notices)}</section>` : ""}
    <section class="surface"><h3>阶段耗时</h3>
      ${timingList ? `<ul class="stage-list">${timingList}</ul>` : '<p class="muted">本轮没有阶段耗时记录。</p>'}
    </section>
    <section class="surface"><h3>模型消耗</h3>
      ${models ? `<div class="table-wrap"><table aria-label="模型消耗"><thead><tr>
        <th scope="col">模型</th><th scope="col">请求</th><th scope="col">输入令牌</th><th scope="col">输出令牌</th>
        <th scope="col">已知费用</th><th scope="col">费用未知</th></tr></thead><tbody>${models}</tbody></table></div>`
        : '<p class="muted">本轮没有模型调用记录。</p>'}
    </section>
    <section class="surface"><h3>逐次请求</h3>
      ${requests ? `<div class="table-wrap"><table aria-label="逐次请求"><thead><tr>
        <th scope="col">阶段</th><th scope="col">类型</th><th scope="col">服务</th><th scope="col">模型</th><th scope="col">结果</th>
        <th scope="col">输入令牌</th><th scope="col">输出令牌</th><th scope="col">费用</th><th scope="col">耗时</th>
      </tr></thead><tbody>${requests}</tbody></table></div>`
        : '<p class="muted">本轮没有请求明细。</p>'}
    </section>
  </div>`;
}

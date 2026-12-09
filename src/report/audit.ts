import type { DeadLetter, RawDocumentAttempt } from "../db/index.js";
import { sourceQuotaLabel, sourceQuotaReason } from "../source-quota.js";
import { displayTime, escapeHtml, formatNumber, sourceLink } from "./html.js";
import { stageLabel } from "./telemetry.js";

const rejectionLabels: Readonly<Partial<Record<NonNullable<RawDocumentAttempt["funnel_status"]>, string>>> = {
  REJECT_L0_SPAM: "L0 · 内容粗筛",
  REJECT_L1_DUPLICATE: "L1 · 物理防重",
  REJECT_L2_SIMILAR: "L2 · 语义折叠",
  REJECT_L3_LOW_DELTA: "L3 · 增量不足",
};

const failureLabels: Readonly<Partial<Record<NonNullable<RawDocumentAttempt["funnel_status"]>, string>>> = {
  FETCH_FAILED: "采集 · 正文获取失败",
  PROCESSING_FAILED: "Stage 3 · 处理失败",
  EXTRACTION_FAILED: "Stage 4 · 抽取失败",
};

function currentLabel(attempt: RawDocumentAttempt): string | undefined {
  if (attempt.funnel_status === "REJECT_L0_SPAM" && attempt.raw_markdown === null) return "L0 · 抓取前预过滤";
  return attempt.funnel_status ? rejectionLabels[attempt.funnel_status] : undefined;
}

function auditText(message: string): string {
  const text = escapeHtml(message);
  if (message.length <= 220 && message.split("\n", 4).length < 4) return `<p class="audit-text">${text}</p>`;
  return `<details class="audit-detail"><summary><span class="audit-text">${text}</span></summary></details>`;
}

function layerCell(label: string, status?: RawDocumentAttempt["funnel_status"]): string {
  return `<td><span class="audit-layer">${label}</span>${status ? `<br><code>${escapeHtml(status)}</code>` : ""}</td>`;
}

function sourceCells(attempt: RawDocumentAttempt | undefined): string {
  if (!attempt) return '<th scope="row">无关联文档</th><td>—</td>';
  return `<th scope="row">${escapeHtml(attempt.title ?? "未命名来源")}</th>
    <td><p>${sourceLink(attempt.canonical_url)}</p>
      ${attempt.source_adapter ? `<p class="meta">${escapeHtml(attempt.source_adapter)}</p>` : ""}</td>`;
}

function rejectionRow(attempt: RawDocumentAttempt, label: string, quotaReason?: string): string {
  return `<tr>
    ${layerCell(label, quotaReason ? undefined : attempt.funnel_status)}${sourceCells(attempt)}
    <td>${auditText(quotaReason ?? attempt.reject_reason ?? "未记录原因")}
    ${attempt.folded_into_item_id ? `<p class="meta">已折叠至 <code>${escapeHtml(attempt.folded_into_item_id)}</code></p>` : ""}
    </td></tr>`;
}

function failureErrors(letters: readonly DeadLetter[], attempt?: RawDocumentAttempt): string {
  const errors = letters.map((letter) => `<div>
    ${auditText(letter.error)}
    <p class="meta">${stageLabel(letter.stage)} · ${formatNumber(letter.attempts)} 次尝试 · ${displayTime(letter.created_at)}</p>
  </div>`);
  const reason = attempt?.reject_reason;
  if (reason?.trim() && !letters.some(({ error }) => error.trim() === reason.trim())) {
    errors.unshift(auditText(reason));
  }
  if (errors.length) return errors.join("");
  return auditText(attempt?.funnel_status === null ? "本条采集尚未完成处理。" : "未记录失败原因。");
}

function failureRow(label: string, attempt: RawDocumentAttempt | undefined, errors: string, status?: RawDocumentAttempt["funnel_status"]): string {
  return `<tr>${layerCell(label, status)}${sourceCells(attempt)}<td class="audit-errors">${errors}</td></tr>`;
}

function auditSection(
  id: string, title: string, rows: readonly string[], columnLabels: readonly string[], empty: string,
): string {
  return `<section class="audit-section" aria-labelledby="${id}">
    <h3 id="${id}">${title} <span class="section-count">${formatNumber(rows.length)}</span></h3>
    ${rows.length ? `<div class="table-wrap audit-table-wrap" tabindex="0" role="region" aria-labelledby="${id}">
      <table class="audit-table" aria-labelledby="${id}">
        <thead><tr>${columnLabels.map((label) => `<th scope="col">${label}</th>`).join("")}</tr></thead>
        <tbody>${rows.join("")}</tbody>
      </table>
    </div>` : `<p class="empty muted">${empty}</p>`}
  </section>`;
}

export function buildAudit(
  runId: string,
  attempts: readonly RawDocumentAttempt[],
  deadLetters: readonly DeadLetter[],
): { html: string; rejectedCount: number; quotaCount: number; failureCount: number } {
  const currentAttempts = attempts.filter(({ run_id }) => run_id === runId);
  const failures = new Map<number, { attempt: RawDocumentAttempt; letters: DeadLetter[] }>();
  const rejected: string[] = [];
  const quotaSkipped: string[] = [];
  for (const attempt of currentAttempts) {
    if (attempt.funnel_status === "PASSED") continue;
    const quotaReason = sourceQuotaReason(attempt);
    if (quotaReason) {
      quotaSkipped.push(rejectionRow(attempt, sourceQuotaLabel, quotaReason));
      continue;
    }
    const label = currentLabel(attempt);
    if (label) rejected.push(rejectionRow(attempt, label));
    else failures.set(attempt.id, { attempt, letters: [] });
  }
  const detached = new Map<string, DeadLetter[]>();
  for (const letter of deadLetters) {
    if (letter.run_id !== runId) continue;
    const joined = letter.raw_attempt_id === null ? undefined : failures.get(letter.raw_attempt_id);
    if (joined) {
      joined.letters.push(letter);
      continue;
    }
    const key = letter.raw_attempt_id === null ? `letter:${letter.id}` : `attempt:${letter.raw_attempt_id}`;
    const group = detached.get(key) ?? [];
    group.push(letter);
    detached.set(key, group);
  }
  const system = Array.from(failures.values(), ({ attempt, letters }) => {
    const label = attempt.funnel_status ? failureLabels[attempt.funnel_status] ?? "状态未记录" : "处理中断或待处理";
    return failureRow(label, attempt, failureErrors(letters, attempt), attempt.funnel_status);
  });
  const attemptsById = new Map(currentAttempts.map((attempt) => [attempt.id, attempt]));
  for (const letters of detached.values()) {
    const first = letters[0];
    const attempt = first.raw_attempt_id === null ? undefined : attemptsById.get(first.raw_attempt_id);
    system.push(failureRow(stageLabel(first.stage), attempt, failureErrors(letters)));
  }
  return {
    html: `<div class="stack">
      ${auditSection("audit-rejections", "内容拒绝", rejected, ["层级", "标题", "来源 / URL", "拒因"], "本轮没有内容被滤除。")}
      ${quotaSkipped.length ? auditSection("audit-quota", sourceQuotaLabel, quotaSkipped, ["类型", "标题", "来源 / URL", "原因"], "") : ""}
      ${auditSection("audit-failures", "系统异常", system, ["阶段", "标题", "来源 / URL", "异常原因"], "本轮没有报告系统异常。")}
    </div>`,
    rejectedCount: rejected.length,
    quotaCount: quotaSkipped.length,
    failureCount: system.length,
  };
}

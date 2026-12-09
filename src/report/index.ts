import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  CurriculumNode, DeadLetter, KnowledgeItem, KnownClaim, PipelineRun, RawDocumentAttempt, Topic,
} from "../db/index.js";
import { l3NoveltyThreshold, l3TotalThreshold, type ItemType, type UserRating } from "../schemas/index.js";
import { buildAudit } from "./audit.js";
import { scoreDimensions, scoreRadar, workflowDiagram } from "./charts.js";
import { displayPublishedDate, displayTime, escapeHtml, formatNumber, reportDate, safeItemId, safeSource, sourceLink, textList } from "./html.js";
import { digestStyle } from "./style.js";
import { renderTelemetry } from "./telemetry.js";

export interface DigestData {
  topic: Topic;
  node: CurriculumNode;
  run: PipelineRun;
  items: KnowledgeItem[];
  nodeItemCount?: number;
  attempts: RawDocumentAttempt[];
  claims: KnownClaim[];
  deadLetters: DeadLetter[];
}

const itemTypes: Record<ItemType, string> = { TUTORIAL: "进阶教程", BLOG: "深度文章", CASE_STUDY: "实战案例" };
const ratings: Record<UserRating, string> = { useful: "有用", meh: "一般", trash: "无用", unrated: "未评分" };

function payloadDetails(item: KnowledgeItem, stepQuotes: ReadonlySet<string>): string {
  switch (item.item_type) {
    case "TUTORIAL": {
      const payload = item.payload;
      const concepts = payload.core_concepts.map(({ term, plain_explanation }) =>
        `<li><strong>${escapeHtml(term)}</strong> · ${escapeHtml(plain_explanation)}</li>`).join("");
      const steps = payload.actionable_steps.map(({ step_no, action, pitfall_warning }) => `<li value="${escapeHtml(step_no)}">
        ${escapeHtml(action)}${stepQuotes.has(action) ? ' <span class="step-evidence" title="与正文逐字匹配的引文">步骤依据</span>' : ""}
        ${pitfall_warning ? `<br><span class="meta">注意 · ${escapeHtml(pitfall_warning)}</span>` : ""}</li>`).join("");
      return `<p class="meta">${escapeHtml(payload.target_stage)} · 约 ${formatNumber(payload.estimated_read_mins)} 分钟</p>
        ${payload.prerequisites.length ? `<h4>前置准备</h4>${textList(payload.prerequisites)}` : ""}
        ${concepts ? `<h4>核心概念</h4><ul>${concepts}</ul>` : ""}
        <h4>操作步骤</h4><ol>${steps}</ol>
        <h4>验收任务</h4><p>${escapeHtml(payload.verification_task)}</p>`;
    }
    case "BLOG": {
      const payload = item.payload;
      const comparisons = payload.key_tradeoffs.map(({ option_a, option_b, verdict }) =>
        `<li><strong>${escapeHtml(option_a)} / ${escapeHtml(option_b)}</strong><br>${escapeHtml(verdict)}</li>`).join("");
      return `<h4>核心论点</h4><p>${escapeHtml(payload.core_thesis)}</p>
        ${comparisons ? `<h4>关键权衡</h4><ul>${comparisons}</ul>` : ""}
        ${payload.counter_intuitive_points.length ? `<h4>反直觉发现</h4>${textList(payload.counter_intuitive_points)}` : ""}
        ${payload.applicable_scenarios.length ? `<h4>适用场景</h4>${textList(payload.applicable_scenarios)}` : ""}
        <h4>局限与偏差</h4><p>${escapeHtml(payload.limitations_or_bias)}</p>`;
    }
    case "CASE_STUDY": {
      const payload = item.payload;
      const tools = payload.tools_and_stack.map((tool) => `<li>${escapeHtml(tool)}</li>`).join("");
      const steps = payload.workflow_steps.map(({ phase, detail, key_param }) => `<li>
        <strong>${escapeHtml(phase)}</strong> · ${escapeHtml(detail)}${key_param ? ` <code>${escapeHtml(key_param)}</code>` : ""}</li>`).join("");
      return `<h4>案例背景</h4><p>${escapeHtml(payload.background_context)}</p>
        ${tools ? `<h4>工具与技术栈</h4><ul class="tags">${tools}</ul>` : ""}
        <h4>量化结果</h4>${textList(payload.quantified_metrics)}
        ${workflowDiagram(payload)}
        <h4>复现步骤</h4><ol>${steps}</ol>
        <h4>最小复现建议</h4><p>${escapeHtml(payload.adaptation_hint)}</p>`;
    }
  }
}

function rateCommands(item: KnowledgeItem): string {
  if (!safeItemId(item.id)) return `<p class="meta">人工评分 · ${ratings[item.user_rating]}</p>`;
  return `<details><summary>人工评分 · ${ratings[item.user_rating]}</summary>
    <ul class="commands">${(["useful", "meh", "trash"] as const).map((rating) =>
      `<li>${ratings[rating]} · <code>kengine feedback --rate ${escapeHtml(item.id)}=${rating}</code></li>`).join("")}</ul>
  </details>`;
}

function itemCard(item: KnowledgeItem, attempt: RawDocumentAttempt | undefined, noRecordedFetch: boolean): string {
  const manual = attempt?.source_adapter === "manual";
  const clipReference = manual && (/^clip:sha256:[\da-f]{64}$/iu.test(item.source_url) || noRecordedFetch);
  const source = clipReference
    ? `手动剪藏${safeSource(item.source_url) ? ` · 参考页面 ${sourceLink(item.source_url)}` : ""}`
    : `${manual ? "剪藏来源" : "来源"} ${sourceLink(item.source_url)}`;
  const evidenceLabel = manual ? "剪藏证据" : "正文证据";
  const evidenceOrigin = manual ? "引文逐字摘自本次入库的剪藏正文。" : "引文逐字摘自本次入库的正文。";
  const related = item.related_urls.map((url) => `<li>${sourceLink(url)}</li>`).join("");
  const quotes = new Set(item.evidence_quotes);
  const stepQuotes = new Set(item.item_type === "TUTORIAL"
    ? item.payload.actionable_steps.map(({ action }) => action).filter((action) => quotes.has(action)) : []);
  const additionalQuotes = [...quotes].filter((quote) => !stepQuotes.has(quote));
  const evidence = additionalQuotes.length
    ? `<details class="evidence"><summary>${evidenceLabel}（${stepQuotes.size ? "另 " : ""}${additionalQuotes.length} 条）</summary>
        <p class="meta">${evidenceOrigin}${stepQuotes.size ? `另有 ${stepQuotes.size} 条已在步骤中标注。` : ""}</p>
        ${additionalQuotes.map((quote) => `<blockquote>${escapeHtml(quote)}</blockquote>`).join("")}</details>`
    : stepQuotes.size ? `<p class="meta">${evidenceLabel}（${stepQuotes.size} 条，见步骤依据）</p>` : "";
  return `<article class="card" data-item-type="${escapeHtml(item.item_type)}">
    <header><p class="eyebrow">${itemTypes[item.item_type]} · ${formatNumber(item.scores.total)}/10</p>
      <h3>${escapeHtml(item.title)}</h3><div class="meta">${source} · ${displayPublishedDate(attempt?.published_at)} · 入库 ${displayTime(item.created_at)}</div>
      <p class="meta">L3 通过门槛 · 总分 ≥ ${l3TotalThreshold.toFixed(1)} · 认知增量 ≥ ${l3NoveltyThreshold.toFixed(1)}</p>
      ${scoreDimensions(item.scores)}
      <details class="score-details"><summary>评分雷达图</summary>${scoreRadar(item.scores)}</details></header>
    <p class="item-summary">${escapeHtml(item.one_line_summary)}</p>
    <p class="delta"><strong>新增知识</strong>${escapeHtml(item.knowledge_delta)}</p>
    ${payloadDetails(item, stepQuotes)}
    ${evidence}
    ${related ? `<details class="evidence"><summary>折叠来源（${item.related_urls.length}）</summary><ul>${related}</ul></details>` : ""}
    <footer>${rateCommands(item)}</footer>
  </article>`;
}

function renderClaims(data: DigestData): string {
  if (!data.claims.length) return '<p class="empty muted">本轮没有认知论断候选。</p>';
  const items = new Map(data.items.map((item) => [item.id, item]));
  const groups = new Map<string | null, KnownClaim[]>();
  for (const claim of data.claims) {
    const group = groups.get(claim.source_item_id) ?? [];
    group.push(claim);
    groups.set(claim.source_item_id, group);
  }
  return `<div class="stack">${[...groups].map(([itemId, claims]) => {
    const source = itemId ? items.get(itemId) : undefined;
    const origin = escapeHtml(source?.title ?? itemId ?? "暂无来源卡片");
    const pending = claims.filter((claim) => !claim.confirmed_by_user).length;
    const approval = pending && itemId && safeItemId(itemId)
      ? `<p class="claim-approval">批量确认此卡片的全部 ${formatNumber(pending)} 条待确认论断<br><code>kengine feedback --approve-claims ${escapeHtml(itemId)}</code></p>` : "";
    return `<article class="surface claim-group">
      <h3>${origin}</h3>
      <ul class="claim-list">${claims.map((claim) => `<li><span class="meta" data-confirmed="${claim.confirmed_by_user}">${claim.confirmed_by_user ? "已确认" : "待确认"}</span> ${escapeHtml(claim.claim_text)}</li>`).join("")}</ul>
      ${approval}
    </article>`;
  }).join("")}</div>`;
}

const tabs = [
  { id: "feed", title: "知识卡片" },
  { id: "audit", title: "审计记录" },
  { id: "claims", title: "认知账本" },
  { id: "telemetry", title: "成本与耗时" },
] as const;

/** Keep digest cards strictly scoped to the current run (never mix node cumulative). */
export function itemsForCurrentRun(data: DigestData): DigestData["items"] {
  const runAttemptIds = new Set(
    data.attempts.filter((attempt) => attempt.run_id === data.run.id).map((attempt) => attempt.id),
  );
  return data.items.filter((item) => runAttemptIds.has(item.raw_attempt_id));
}

export function renderDigest(data: DigestData): string {
  const { topic, node, run } = data;
  const attempts = new Map(data.attempts.filter((attempt) => attempt.run_id === run.id).map((attempt) => [attempt.id, attempt]));
  const items = itemsForCurrentRun(data);
  const noRecordedFetch = run.api_calls.length > 0 && !run.api_calls.some((call) => call.kind === "fetch" || call.kind === "reader");
  const manualCount = [...attempts.values()].filter((attempt) => attempt.source_adapter === "manual").length;
  const allSourcesKnown = attempts.size === run.total_fetched && [...attempts.values()].every((attempt) => attempt.source_adapter);
  const coverage = [
    allSourcesKnown || manualCount ? `${allSourcesKnown ? "" : "已记录"}手动剪藏 ${formatNumber(manualCount)} 篇` : "",
    run.search_api_calls === null ? "搜索 API 次数未记录" : `搜索 API ${formatNumber(run.search_api_calls)} 次`,
    run.notices.some((notice) => notice.startsWith("L2 使用本地词法向量")) ? "L2 本地词法向量" : "",
    data.nodeItemCount === undefined ? "" : `节点累计入库 ${formatNumber(data.nodeItemCount)} 篇`,
  ].filter(Boolean).join(" · ");
  const audit = buildAudit(run.id, data.attempts, data.deadLetters);
  const auditCount = audit.rejectedCount + audit.quotaCount + audit.failureCount;
  const selected = items.length === 0 && auditCount > 0 ? "audit" : "feed";
  const counts = {
    feed: items.length,
    audit: auditCount,
    claims: data.claims.filter((claim) => !claim.confirmed_by_user).length,
    telemetry: run.api_calls.length,
  };
  const auditHint = auditCount ? '<label class="audit-shortcut" for="view-audit">查看审计记录</label>' : "";
  const content = {
    feed: `<p class="meta report-deliverable">节点交付物 · ${escapeHtml(node.deliverable)}</p>
      ${items.length ? `<div class="cards">${items.map((item) => itemCard(item, attempts.get(item.raw_attempt_id), noRecordedFetch)).join("")}</div>`
        : `<p class="empty muted">本轮没有保留知识卡片。${auditHint}</p>`}`,
    audit: audit.html,
    claims: renderClaims({ ...data, items }),
    telemetry: renderTelemetry(run, audit, items.length),
  };
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
  <meta name="referrer" content="no-referrer"><title>${escapeHtml(topic.name)} · 知识发现报告</title>
  <style>${digestStyle}</style></head><body>
  <header class="hero"><div class="container">
    <div><h1>${escapeHtml(topic.name)}</h1>
      <p class="subline">${escapeHtml(node.code)} · ${escapeHtml(node.title)}</p>
      <p class="meta">${displayTime(run.created_at)}</p>
      <p class="meta run-coverage">${coverage}</p>
    </div>
    <dl class="hero-count"><div><dt>本轮采集</dt><dd>${formatNumber(run.total_fetched)}</dd></div>
      <div><dt>本轮保留</dt><dd>${formatNumber(items.length)}</dd></div></dl>
  </div></header>
  <main class="container"><fieldset class="tabset"><legend class="sr-only">报告页签</legend>
    ${tabs.map(({ id }) => `<input class="sr-only" type="radio" name="report-tab" id="view-${id}" aria-controls="${id}" aria-labelledby="tab-${id}"${id === selected ? " checked" : ""}>`).join("")}
    <div class="tab-list">${tabs.map(({ id, title }) => `<label for="view-${id}" id="tab-${id}">
      <span>${title}</span> <span class="tab-count">${formatNumber(counts[id])}</span>
      ${id === "audit" ? `<span class="tab-note">拒绝 ${formatNumber(audit.rejectedCount)}${audit.quotaCount ? ` · 配额跳过 ${formatNumber(audit.quotaCount)}` : ""} · 异常 ${formatNumber(audit.failureCount)}</span>` : ""}
      ${id === "claims" ? '<span class="tab-note">待确认</span>' : ""}
    </label>`).join("")}</div>
    <div class="panels">${tabs.map(({ id, title }) =>
      `<section class="panel" id="${id}" aria-labelledby="heading-${id}"><h2 id="heading-${id}">${title}</h2>${content[id]}</section>`).join("")}</div>
  </fieldset></main></body></html>`;
}

export async function writeDigest(outputDir: string, data: DigestData): Promise<string> {
  await mkdir(outputDir, { recursive: true });
  const original = data.topic.name.normalize("NFKC").replace(/[^\p{L}\p{N}\p{M}._-]+/gu, "-");
  const topic = [...original].slice(0, 48).join("").replace(/^[.\-_]+|[.\-_]+$/gu, "") || "topic";
  const timestamp = reportDate(data.run.created_at);
  const stamp = (Number.isNaN(timestamp.valueOf()) ? new Date() : timestamp).toISOString().replace(/[-:.]/gu, "");
  const body = renderDigest(data);
  for (let sequence = 1; sequence <= 100; sequence++) {
    const suffix = sequence > 1 ? `-${sequence}` : "";
    const output = resolve(outputDir, `digest-${topic}-${stamp}${suffix}.html`);
    try {
      await writeFile(output, body, { encoding: "utf8", flag: "wx" });
      return output;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  }
  throw new Error("同一时间的报告文件过多");
}

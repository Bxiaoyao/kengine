import { Fragment, useEffect, useState } from "react";
import { sourceQuotaLabel, sourceQuotaReason } from "../../../src/source-quota.js";
import { api } from "../api/client";
import type { AuditAttempt, RunAudit, RunHistoryEntry, RunKind } from "../types/api";
import { costLabel, dateTimeLabel } from "../views/IssueView";
import { Dialog } from "./Dialog";
import "./audit-drawer.css";

const kindLabels: Record<RunKind, string> = {
  route_build: "路线生成",
  route_preview: "路线预览",
  radar: "雷达巡检",
  clip: "导入资料",
  rescue: "人工捞回",
  unknown: "历史运行",
};

const categoryLabels = {
  PREFILTER: "抓取前过滤",
  SOURCE_QUOTA: sourceQuotaLabel,
  FETCH_FAILED: "正文获取失败",
  REJECT_L0_SPAM: "L0 粗筛",
  REJECT_L1_DUPLICATE: "L1 重复",
  REJECT_L2_SIMILAR: "L2 折叠",
  REJECT_L3_LOW_DELTA: "L3 增量不足",
  ERROR: "处理异常",
  PENDING: "结果未记录",
  PASSED: "收录",
};
type Category = keyof typeof categoryLabels;
type Filter = "ALL" | Category;
type AuditLetter = RunAudit["deadLetters"][number];
type CandidateRow = { attempt: AuditAttempt; category: Category; reason: string; itemId?: string; failures: AuditLetter[] };
const categories = Object.keys(categoryLabels) as Category[];

const stageLabels: Record<string, string> = {
  "stage0.search": "事实锚点检索",
  "stage0.curriculum": "路线规划",
  "stage0.persist": "路线保存",
  "stage0.preview.search": "事实锚点检索",
  "stage0.preview.curriculum": "预览规划",
  "stage0.preview.persist": "预览保存",
  stage1: "检索规划",
  stage1_discovery: "检索阶段",
  stage2_search: "检索请求",
  stage2_fetch: "正文获取",
  stage3_l0_l1: "L0/L1 筛选",
  stage3_l2: "L2 相似度处理",
  stage3_l2_embedding: "L2 向量化",
  stage3_l2_fold: "L2 折叠",
  stage3_l3: "L3 增量判断",
  stage4: "卡片抽取",
  stage5_report: "报告生成",
};
const stageLabel = (stage: string) => stageLabels[stage] ?? stage;

function runOption(run: RunHistoryEntry): string {
  const parts = [kindLabels[run.kind]];
  const nodeName = run.node?.title || run.node?.code || run.node_id?.split("/").at(-1);
  if (nodeName) parts.push(run.node?.archived ? nodeName + "（已归档）" : nodeName);
  parts.push(dateTimeLabel(run.created_at));
  if (!run.finished_at) parts.push("未结束");
  else if (run.kind === "route_build" || run.kind === "route_preview") {
    if (run.total_passed !== null) parts.push(`锚点 ${run.total_passed}`);
  } else if (run.kind !== "unknown") {
    if (run.total_fetched !== null && (run.kind === "radar" || run.kind === "clip")) {
      parts.push(`候选 ${run.total_fetched}`);
    }
    if (run.total_passed !== null) parts.push(`收录 ${run.total_passed}`);
  }
  return parts.join(" · ");
}

function categorize(attempt: AuditAttempt, quotaReason: string | null): Category {
  if (quotaReason) return "SOURCE_QUOTA";
  const status = attempt.funnel_status;
  if (status === "REJECT_L0_SPAM" && !attempt.has_body) return "PREFILTER";
  if (status === "PROCESSING_FAILED" || status === "EXTRACTION_FAILED") return "ERROR";
  return status ?? "PENDING";
}

function outcomeReason(attempt: AuditAttempt, category: Category, finished: boolean): string {
  if (attempt.reject_reason === "Canonical URL has already been recorded") return "已处理过相同链接";
  if (attempt.reject_reason) return attempt.reject_reason;
  if (category === "PASSED") return "已生成知识卡片";
  return finished ? "本轮没有记录判定原因" : "等待本轮处理";
}

function splitAudit(audit: RunAudit) {
  const itemIds = new Map(audit.items.map(item => [item.raw_attempt_id, item.id]));
  const attemptIds = new Set(audit.attempts.map(attempt => attempt.id));
  const attached = new Map<number, AuditLetter[]>();
  const detached = [];
  for (const failure of audit.deadLetters) {
    if (failure.raw_attempt_id === null || !attemptIds.has(failure.raw_attempt_id)) {
      detached.push(failure);
      continue;
    }
    const list = attached.get(failure.raw_attempt_id) ?? [];
    list.push(failure);
    attached.set(failure.raw_attempt_id, list);
  }
  const rows: CandidateRow[] = audit.attempts.map(attempt => {
    const quotaReason = sourceQuotaReason(attempt);
    const category = categorize(attempt, quotaReason);
    return {
      attempt, category, reason: quotaReason ?? outcomeReason(attempt, category, audit.run.finished_at !== null),
      itemId: itemIds.get(attempt.id), failures: attached.get(attempt.id) ?? [],
    };
  });
  return { rows, detached };
}

function topRecordedReason(rows: CandidateRow[], eligible: (row: CandidateRow) => boolean): string {
  const winner = categories.map(category => ({
    category, count: rows.filter(row => row.category === category && eligible(row)).length,
  })).sort((left, right) => right.count - left.count)[0];
  return winner.count ? `，已记录数最多的是「${categoryLabels[winner.category]}」${winner.count} 条` : "";
}

function zeroOutcome(audit: RunAudit, rows: CandidateRow[], detached: AuditLetter[]) {
  if (!audit.run.finished_at) return { title: "本轮尚未结束", description: "当前显示已记录的结果。" };
  const { raw_search_hits: hits, selected_candidates: selected, acquired_bodies: bodies,
    knowledge_cards: cards, matched_anchors: anchors } = audit.funnel;
  if (audit.run.kind === "route_build" || audit.run.kind === "route_preview") {
    if (detached.length) return {
      title: `${kindLabels[audit.run.kind]}未完成`,
      description: `${stageLabel(detached[0].stage)}出现异常，可在运行明细中查看。`,
    };
    if (anchors === 0) return { title: "未找到可用的事实锚点", description: "可在运行明细中查看基准检索。" };
    return null;
  }
  if (cards !== 0) return null;
  const failureCount = audit.queries.filter(query => query.failure_reason).length;
  if (failureCount > 0 && failureCount === audit.queries.length) return {
    title: "零收录 · 所有检索请求失败",
    description: `${failureCount} 次请求均失败。运行明细列出了检索源和失败原因。`,
  };
  if (detached.some(failure => failure.stage === "stage1_discovery")) return {
    title: "零收录 · 检索阶段未完成",
    description: "在运行明细中查看失败原因。",
  };
  if (hits === 0) return {
    title: "零收录 · 检索未返回结果",
    description: `记录了 ${audit.queries.length} 次检索请求${failureCount > 0 ? `，其中 ${failureCount} 次失败` : ""}。`,
  };
  const losses = [
    {
      count: hits !== null && selected !== null ? hits - selected : 0,
      title: "搜索命中 → 入选候选",
      description: `${hits} 条命中仅有 ${selected} 条入选，差额包含检索结果去重、预过滤和抓取名额限制${topRecordedReason(rows, row => row.category === "PREFILTER" || row.category === "SOURCE_QUOTA")}。`,
    },
    {
      count: selected !== null && bodies !== null ? selected - bodies : 0,
      title: "入选候选 → 获得正文",
      description: `${selected} 条入选候选中有 ${bodies} 条获得正文${topRecordedReason(rows, ({ attempt, category }) => !attempt.has_body && (category === "FETCH_FAILED" || category === "REJECT_L1_DUPLICATE"))}。`,
    },
    {
      count: bodies ?? 0,
      title: "获得正文 → 知识卡片",
      description: `已获得 ${bodies} 份正文${topRecordedReason(rows, ({ attempt, category }) => attempt.has_body && category !== "PASSED")}。`,
    },
  ].sort((left, right) => right.count - left.count);
  const largest = losses[0];
  if (largest.count > 0) return { title: `零收录 · 最大差额在「${largest.title}」`, description: largest.description };
  if (audit.run.kind === "rescue") return { title: "本轮捞回未生成卡片", description: "展开候选记录可查看判定原因。" };
  return {
    title: "本轮未生成知识卡片",
    description: rows.length ? "查看候选记录中的判定结果。" : "这条运行记录没有候选判定明细。",
  };
}

function Funnel({ audit, rows, detached }: { audit: RunAudit; rows: CandidateRow[]; detached: AuditLetter[] }) {
  const { raw_search_hits: hits, selected_candidates: selected, acquired_bodies: bodies,
    knowledge_cards: cards, reused_bodies: reused, matched_anchors: anchors } = audit.funnel;
  const route = audit.run.kind === "route_build" || audit.run.kind === "route_preview";
  const metrics = route ? [
    { title: "搜索命中", count: hits, note: "各检索源返回条数之和" },
    { title: "事实锚点", count: anchors, note: "去重后可用于路线规划" },
  ] : [
    ...(audit.run.kind === "radar" && hits !== null ? [{ title: "搜索命中", count: hits, note: "各次检索之和，含重复" }] : []),
    ...(audit.run.kind === "clip" || audit.run.kind === "radar" ? [
      { title: "入选候选", count: selected, note: audit.run.kind === "clip" ? "交给导入流程处理" : "占用本轮抓取名额" },
      { title: "获得正文", count: bodies, note: "已留存正文" },
    ] : []),
    ...(audit.run.kind === "rescue" ? [{ title: "复用正文", count: reused, note: "来自先前的采集记录" }] : []),
    { title: "知识卡片", count: cards, note: "本轮实际收录" },
  ];
  const outcome = zeroOutcome(audit, rows, detached);
  return <section className="audit-summary" aria-label={route ? "路线锚定结果" : "采集漏斗"}>
    <dl className="audit-funnel" data-steps={metrics.length}>
      {metrics.map(({ title, count, note }) => <div key={title}>
        <dt>{title}</dt><dd><strong aria-label={count === null ? "未记录" : undefined}>{count ?? "—"}</strong><span>{note}</span></dd>
      </div>)}
    </dl>
    {outcome && <div className="audit-outcome" data-finished={audit.run.finished_at !== null}>
      <strong>{outcome.title}</strong>
      <p>{outcome.description}</p>
    </div>}
  </section>;
}

function safeSource(value: string): URL | null {
  try {
    const url = new URL(value);
    if (["http:", "https:"].includes(url.protocol) && !url.username && !url.password) return url;
  } catch { /* Local clips and malformed historical paths do not have an external source. */ }
  return null;
}

const formatDuration = (value: number | null) => value === null ? "未记录" : value < 1_000 ? `${value} ms` : `${(value / 1000).toFixed(2)} 秒`;
const formatNumber = (value: number | null) => value === null ? "未记录" : value.toLocaleString("zh-CN");

function FailureList({ failures, coveredReason }: { failures: AuditLetter[]; coveredReason?: string }) {
  return <ul className="audit-failures">{failures.map(failure => <li key={failure.id}>
    <strong>{stageLabel(failure.stage)}</strong> <span className="meta">尝试 {failure.attempts} 次</span>
    {failure.error !== coveredReason && <p>{failure.error}</p>}
  </li>)}</ul>;
}

function TechnicalDetails({ audit, detached }: { audit: RunAudit; detached: AuditLetter[] }) {
  const { run, queries } = audit;
  const failed = queries.filter(query => query.failure_reason).length;
  const timings = Object.entries(run.stage_timings_ms);
  const kinds: Record<string, string> = { search: "搜索", reader: "阅读器", fetch: "抓取", chat: "模型", embedding: "向量" };
  return <details className="audit-technical">
    <summary><span>运行明细</span><span className="meta">{formatDuration(run.duration_ms)} · {costLabel(run.estimated_cost_cny)}</span></summary>
    <div className="audit-technical-body">
      <dl className="audit-usage">
        <div><dt>输入 tokens</dt><dd>{formatNumber(run.prompt_tokens)}</dd></div>
        <div><dt>输出 tokens</dt><dd>{formatNumber(run.completion_tokens)}</dd></div>
        <div><dt>检索请求</dt><dd>{formatNumber(run.search_api_calls)}</dd></div>
        <div><dt>估算费用</dt><dd>{costLabel(run.estimated_cost_cny)}</dd></div>
      </dl>
      {queries.length > 0 && <section>
        <h3>检索请求 <span className="meta">{queries.length} 次 · {failed} 次失败</span></h3>
        <ul className="audit-queries">{queries.map(query => <li key={query.id}>
          <div><strong>{query.query_text}</strong><span>{query.adapter_name} · {query.failure_reason ? "失败" : `命中 ${query.results_fetched} · 收录 ${query.results_passed}`}</span></div>
          {query.failure_reason && <p className="tone-risk">{query.failure_reason}</p>}
        </li>)}</ul>
      </section>}
      {detached.length > 0 && <section><h3>运行异常</h3><FailureList failures={detached} /></section>}
      {timings.length > 0 && <section>
        <h3>阶段耗时</h3>
        <dl className="audit-timings">{timings.map(([stage, milliseconds]) => <div key={stage}>
          <dt>{stageLabel(stage)}</dt><dd>{formatDuration(milliseconds)}</dd>
        </div>)}</dl>
      </section>}
      {run.api_calls.length > 0 && <section>
        <h3>服务调用</h3>
        <ul className="audit-calls">{run.api_calls.map((call, index) => <li key={index}>
          <span>{[
            typeof call.kind === "string" ? kinds[call.kind] ?? call.kind : undefined,
            typeof call.provider === "string" ? call.provider : undefined,
            typeof call.model === "string" && call.model !== call.provider ? call.model : undefined,
            typeof call.stage === "string" ? stageLabel(call.stage) : undefined,
          ].filter(Boolean).join(" · ")}</span>
          <span className={call.ok === false ? "tone-risk" : undefined}>{call.ok === false ? "失败 · " : ""}{costLabel(typeof call.estimated_cost_cny === "number" ? call.estimated_cost_cny : null)}</span>
        </li>)}</ul>
      </section>}
      {run.notices.length > 0 && <section><h3>运行提示</h3><ul className="audit-notices">
        {run.notices.map((notice, index) => <li key={index}>{notice}</li>)}
      </ul></section>}
    </div>
  </details>;
}

function AuditContents({ audit, busy, banned, onRead, onRescue, onBan }: {
  audit: RunAudit;
  busy: boolean;
  banned: Set<string>;
  onRead: (id: string) => void;
  onRescue: (attempt: AuditAttempt) => void;
  onBan: (domain: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>("ALL");
  const [expanded, setExpanded] = useState<number | null>(null);
  const [confirmBan, setConfirmBan] = useState<number | null>(null);
  const { rows, detached } = splitAudit(audit);
  const shown = filter === "ALL" ? rows : rows.filter(row => row.category === filter);
  return <>
    <Funnel audit={audit} rows={rows} detached={detached} />
    {rows.length > 0 && <section className="audit-waterfall" aria-label="候选判定与筛选">
      <h3>候选判定 <span className="meta">{rows.length} 条记录</span></h3>
      <div className="audit-filters" role="group" aria-label="按判定结果筛选">
        {(["ALL", ...categories] as Filter[]).map(key => {
          const count = key === "ALL" ? rows.length : rows.filter(row => row.category === key).length;
          if (count === 0 && key !== filter) return null;
          return <button type="button" key={key} aria-pressed={key === filter} onClick={() => {
            setFilter(key); setExpanded(null); setConfirmBan(null);
          }}>{key === "ALL" ? "全部" : categoryLabels[key]} <span>{count}</span></button>;
        })}
      </div>
      {shown.length === 0 ? <p className="meta">本筛选范围内没有记录。</p> :
        <table className="audit-table">
          <caption className="sr-only">候选资料及处理结果</caption>
          <thead><tr><th scope="col">资料</th><th scope="col">判定</th><th scope="col" className="audit-body-column">正文</th><th scope="col"><span className="sr-only">操作</span></th></tr></thead>
          <tbody>{shown.map(({ attempt, category, reason, itemId, failures }) => {
            const title = attempt.title?.trim() || "未命名资料";
            const source = safeSource(attempt.canonical_url);
            const host = source?.hostname ?? "";
            const expandedRow = expanded === attempt.id;
            const detailId = `audit-attempt-${attempt.id}`;
            const bodyLabel = attempt.has_body ? "已留存" : "无正文";
            return <Fragment key={attempt.id}>
              <tr className="audit-candidate" data-expanded={expandedRow}>
                <th scope="row">
                  <span className="audit-candidate-title">{title}</span>
                  {(host || attempt.source_adapter) && <span className="audit-source meta">{host || (attempt.source_adapter === "manual" ? "手动导入" : attempt.source_adapter)}</span>}
                </th>
                <td><span className="audit-category" data-category={category}>{categoryLabels[category]}</span></td>
                <td className="audit-body-column meta">{bodyLabel}</td>
                <td><button type="button" className="audit-expand" aria-label={`${expandedRow ? "收起" : "展开"}「${title}」详情`}
                  aria-expanded={expandedRow} aria-controls={expandedRow ? detailId : undefined} onClick={() => {
                    setExpanded(expandedRow ? null : attempt.id); setConfirmBan(null);
                  }}>{expandedRow ? "收起" : "详情"}</button></td>
              </tr>
              {expandedRow && <tr className="audit-record" id={detailId}><td colSpan={4}>
                <p className="audit-record-reason">{reason}</p>
                <p className="meta">{[
                  `正文${bodyLabel}`,
                  attempt.source_adapter && `来源 ${attempt.source_adapter === "manual" ? "手动导入" : attempt.source_adapter}`,
                  attempt.published_at && `发布于 ${attempt.published_at}`,
                ].filter(Boolean).join(" · ")}</p>
                {failures.length > 0 && <FailureList failures={failures} coveredReason={reason} />}
                <div className="audit-actions">
                  {source && <a className="button secondary" href={source.href} target="_blank" rel="noopener noreferrer">打开来源</a>}
                  {itemId && <button type="button" className="button secondary" onClick={() => onRead(itemId)}>阅读卡片</button>}
                  {attempt.folded_into_item_id && <button type="button" className="button secondary" onClick={() => onRead(attempt.folded_into_item_id!)}>查看折叠到的卡片</button>}
                  {attempt.can_rescue && <button type="button" className="button secondary" disabled={busy} onClick={() => onRescue(attempt)}>误杀捞回</button>}
                  {attempt.rescued_item_id && <button type="button" className="button secondary" onClick={() => onRead(attempt.rescued_item_id!)}>阅读捞回卡片</button>}
                  {host && <button type="button" className="quiet" disabled={busy || banned.has(host)} onClick={() => setConfirmBan(attempt.id)}>
                    {banned.has(host) ? "已拉黑" : "拉黑域名"}
                  </button>}
                </div>
                {host && confirmBan === attempt.id && !banned.has(host) && <div className="audit-ban">
                  <p>将 <strong>{host}</strong> 加入本地黑名单，后续巡检会跳过该域名。</p>
                  <div className="audit-actions">
                    <button type="button" className="button secondary" disabled={busy} onClick={() => setConfirmBan(null)}>取消</button>
                    <button type="button" className="button" disabled={busy} onClick={() => onBan(host)}>确认拉黑</button>
                  </div>
                </div>}
              </td></tr>}
            </Fragment>;
          })}</tbody>
        </table>}
    </section>}
    <TechnicalDetails audit={audit} detached={detached} />
  </>;
}

export function AuditDrawer({ topicId, initialRunId, onClose, onRead, onChanged }: {
  topicId: string; initialRunId?: string; onClose: () => void; onRead: (id: string) => void; onChanged: () => void;
}) {
  const [runs, setRuns] = useState<RunHistoryEntry[] | null>(null);
  const [runId, setRunId] = useState("");
  const [audit, setAudit] = useState<RunAudit | null>(null);
  const [busy, setBusy] = useState(false);
  const [banned, setBanned] = useState(new Set<string>());
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setRuns(null);
    setRunId("");
    setError("");
    api.runs(topicId, controller.signal).then(({ runs }) => {
      if (controller.signal.aborted) return;
      setRuns(runs);
      setRunId(runs.find(run => run.id === initialRunId)?.id ?? runs[0]?.id ?? "");
    }).catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [topicId, initialRunId]);
  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    setAudit(null);
    setError("");
    setMessage("");
    api.audit(runId, controller.signal).then(result => {
      if (!controller.signal.aborted) setAudit(result);
    }).catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [runId]);

  async function rescue(attempt: AuditAttempt) {
    setBusy(true); setError(""); setMessage("");
    try {
      await api.rescue(attempt.raw_doc_id, attempt.id);
      setMessage("原文已捞回并收录。");
    } catch (error) { setError((error as Error).message); }
    finally {
      const updates = await Promise.allSettled([api.audit(runId), api.runs(topicId)]);
      const [refreshedAudit, refreshedHistory] = updates;
      if (refreshedAudit.status === "fulfilled") setAudit(refreshedAudit.value);
      if (refreshedHistory.status === "fulfilled") setRuns(refreshedHistory.value.runs);
      if (updates.some(update => update.status === "rejected")) setError(previous => previous || "审计记录刷新失败。");
      setBusy(false);
      onChanged();
    }
  }

  async function ban(domain: string) {
    setBusy(true); setError(""); setMessage("");
    try {
      await api.blacklist(domain);
      setBanned(previous => new Set(previous).add(domain));
      setMessage(`${domain} 已加入本地域名黑名单。`);
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); }
  }

  function openItem(id: string) {
    onClose();
    onRead(id);
  }
  const current = audit?.run.id === runId ? audit : null;
  return <Dialog drawer title="运行审计" onClose={onClose}>
    <div className="audit-panel">
      {runs === null && !error && <p role="status">正在读取运行记录</p>}
      {runs?.length === 0 && <p className="meta">该主题尚无运行记录。</p>}
      {!!runs?.length && <label className="audit-selector">运行记录<select value={runId} disabled={busy} onChange={event => setRunId(event.target.value)}>
        {runs.map(run => <option value={run.id} key={run.id}>{runOption(run)}</option>)}
      </select></label>}
      {message && <p className="tone-good" role="status">{message}</p>}
      {error && <p className="inline-error" role="alert">{error}</p>}
      {runId && !current && !error && <p className="meta" role="status">正在读取审计详情</p>}
      {current && <AuditContents key={current.run.id} audit={current} busy={busy} banned={banned} onRead={openItem}
        onRescue={attempt => void rescue(attempt)} onBan={domain => void ban(domain)} />}
    </div>
  </Dialog>;
}

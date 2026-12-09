import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { canCompleteNode } from "../../../src/db/roadmap";
import { learningReferences, type LearningReference } from "../../../src/pipeline/learning-references";
import { api } from "../api/client";
import type { CurriculumNode, LearningEntry, RoadmapData } from "../types/api";
import { dateLabel, dateTimeLabel, itemTypes } from "./IssueView";
import "./roadmap.css";

const stages = [
  ["L1", "认知破冰"],
  ["L2", "最小闭环"],
  ["L3", "变量调优"],
  ["L4", "体系复利"],
] as const;
const stageNames = Object.fromEntries(stages) as Record<CurriculumNode["stage"], string>;
const stateLabels = { ready: "可学习", completed: "已完成", blocked: "待解锁" } as const;
const entryLabels = { note: "学习笔记", completed: "完成节点", reopened: "重新打开", read: "资料已入账" } as const;

type StepState = keyof typeof stateLabels;
type RoadmapStep = { node: CurriculumNode; state: StepState };
type Material = RoadmapData["items"][number];
export type ScanOutcome = { nodeId: string; runId: string; title: string; detail: string };

interface RoadmapViewProps {
  roadmap: RoadmapData;
  nodeId: string;
  onSelect: (nodeId: string) => void;
  onRead: (itemId: string, nodeId: string) => void;
  onScan: (nodeId: string) => void;
  onClip: (nodeId: string, url?: string) => void;
  onAudit: (runId: string) => void;
  onChanged: () => void;
  notify: (message: string) => void;
  scanProgress?: { nodeId: string; message: string };
  scanOutcome?: ScanOutcome;
  scanBusy: boolean;
}

function StepMarker({ state }: { state: StepState }) {
  return <span className={`roadmap-step-marker roadmap-state-${state}`} aria-hidden="true" />;
}

function RoadmapIndex({ steps, selected, next, onSelect }: {
  steps: RoadmapStep[];
  selected: string;
  next?: string;
  onSelect: RoadmapViewProps["onSelect"];
}) {
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const listId = useId();
  function select(id: string) {
    onSelect(id);
    setExpanded(false);
    if (toggle.current?.offsetParent) toggle.current.focus();
  }

  return <nav className="roadmap-index" aria-label="路线目录">
    <h2 className="roadmap-index-title">路线目录</h2>
    <button className="roadmap-index-toggle" type="button" ref={toggle}
      aria-controls={listId} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      路线目录 <span className="roadmap-chevron" aria-hidden="true" />
    </button>
    <div className="roadmap-index-list" id={listId} data-expanded={expanded}>
      {stages.map(([stage, name]) => {
        const group = steps.filter(({ node }) => node.stage === stage);
        if (!group.length) return null;
        const completed = group.filter(({ state }) => state === "completed").length;
        return <section className="roadmap-index-stage" key={stage}>
          <h3 className="roadmap-stage-heading"><span className="roadmap-stage-code">{stage}</span> {name}
            <span className="roadmap-stage-count metric"><span className="sr-only">已完成 </span>{completed}/{group.length}</span>
          </h3>
          <ol className="roadmap-stage-steps" role="list">
            {group.map(({ node, state }) => <li key={node.id}>
              <button type="button" className="roadmap-index-step" aria-current={node.id === selected ? "step" : undefined}
                onClick={() => select(node.id)}>
                <StepMarker state={state} />
                <span className="roadmap-step-name">{node.title}</span>
                <span className="roadmap-index-state">{node.id === next && node.id !== selected ? "下一步" : stateLabels[state]}</span>
              </button>
            </li>)}
          </ol>
        </section>;
      })}
    </div>
  </nav>;
}

function RoadmapMaterials({ items, references, nodeId, onRead, onScan, onClip, onAudit, scanBusy, scanProgress, scanOutcome }: Pick<RoadmapViewProps,
  "nodeId" | "onRead" | "onScan" | "onClip" | "onAudit" | "scanBusy" | "scanProgress" | "scanOutcome"> & {
    items: Material[];
    references: readonly LearningReference[];
  }) {
  const id = useId();
  const readCount = items.filter(({ is_read }) => is_read).length;
  const scanMessage = scanProgress?.nodeId === nodeId ? scanProgress.message : undefined;
  const outcome = scanOutcome?.nodeId === nodeId ? scanOutcome : undefined;
  return <section className="roadmap-panel" aria-labelledby={id}>
    <div className="roadmap-panel-heading">
      <h3 id={id}>节点资料</h3>
      {items.length > 0 && <p className="roadmap-panel-summary">已入账 {readCount} / {items.length} 篇</p>}
    </div>
    <div className="roadmap-material-actions">
      <button type="button" className="button secondary roadmap-control" onClick={() => onScan(nodeId)} disabled={scanBusy}>
        {scanMessage ? "检索中" : "检索资料"}
      </button>
      <button type="button" className="button secondary roadmap-control" onClick={() => onClip(nodeId)}>导入资料</button>
    </div>
    {scanMessage && <p className="roadmap-panel-summary" role="status">{scanMessage}</p>}
    {outcome && <div className="roadmap-scan-result">
      <div><p><strong>{outcome.title}</strong></p><p className="roadmap-panel-summary">{outcome.detail}</p></div>
      <button type="button" className="quiet roadmap-control" onClick={() => onAudit(outcome.runId)}>查看本轮审计</button>
    </div>}
    {items.length ? <ul className="roadmap-material-list" role="list">
      {items.map(item => <li key={item.id}>
        <button type="button" className="roadmap-material" onClick={() => onRead(item.id, nodeId)}>
          <span className="roadmap-material-type">{itemTypes[item.item_type]}{item.is_read && <span>已入账</span>}</span>
          <span className="roadmap-material-name">{item.title}</span>
          <span className="roadmap-material-arrow" aria-hidden="true">↗</span>
        </button>
      </li>)}
    </ul> : !outcome && !references.length && <p className="roadmap-panel-empty">还没有资料。可以检索，或导入已有原文。</p>}
    {references.length > 0 && <section className="roadmap-references" aria-labelledby={`${id}-references`}>
      <h4 id={`${id}-references`}>可直接阅读的参考</h4>
      <ul role="list">
        {references.map(reference => <li key={reference.url}>
          <a href={reference.url} target="_blank" rel="noopener noreferrer">{reference.title}</a>
          <p className="roadmap-panel-summary">{reference.publisher} · {reference.use}</p>
          {reference.clippable && <button type="button" className="quiet" onClick={() => onClip(nodeId, reference.url)}
            aria-label={`导入 ${reference.title}`}>导入这篇</button>}
        </li>)}
      </ul>
    </section>}
  </section>;
}

function RoadmapJournal({ topicId, nodeId, items, entries, onChanged, notify, textareaRef }: Pick<RoadmapViewProps,
  "nodeId" | "onChanged" | "notify"> & { topicId: string; items: Material[]; entries: LearningEntry[]; textareaRef: RefObject<HTMLTextAreaElement> }) {
  const id = useId();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [recent, setRecent] = useState<LearningEntry[]>([]);
  const entryIds = new Set(entries.map(entry => entry.id));
  const history = [
    ...recent.filter(entry => !entryIds.has(entry.id)).reverse(),
    ...entries,
    ...items.flatMap(item => item.is_read && item.read_at
      ? [{ id: `read-${item.id}`, created_at: item.read_at, kind: "read" as const, text: item.title }]
      : []),
  ].sort((left, right) => right.created_at.localeCompare(left.created_at));

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || saving) return;
    setSaving(true);
    setError("");
    try {
      const { entry } = await api.addRoadmapNote(topicId, nodeId, { text });
      setRecent(previous => [...previous, entry]);
      setDraft("");
      onChanged();
      notify("学习笔记已保存。");
    } catch (error) {
      setError(error instanceof Error ? error.message : "保存笔记失败。");
    } finally {
      setSaving(false);
    }
  }

  return <section className="roadmap-panel" aria-labelledby={id}>
    <div className="roadmap-panel-heading">
      <h3 id={id}>学习记录</h3>
      {history.length > 0 && <p className="roadmap-panel-summary">{history.length} 条记录</p>}
    </div>
    <form className="roadmap-note-form" onSubmit={save}>
      <label className="sr-only" htmlFor={`${id}-note`}>添加学习笔记</label>
      <textarea id={`${id}-note`} ref={textareaRef} value={draft} onChange={event => setDraft(event.currentTarget.value)} readOnly={saving}
        placeholder="记下本步的发现、验证结果或待解决的问题。" required rows={3} maxLength={12000} />
      {error && <p className="inline-error" role="alert">{error}</p>}
      <button className="button secondary roadmap-control" disabled={!draft.trim() || saving}>
        {saving ? "正在保存" : "保存笔记"}
      </button>
    </form>
    {history.length ? <ol className="roadmap-history" aria-label="学习记录时间线" role="list">
      {history.map(entry => <li key={entry.id}>
        <div className="roadmap-entry-heading">
          <span>{entryLabels[entry.kind]}</span>
          <time dateTime={entry.created_at}>{dateTimeLabel(entry.created_at)}</time>
        </div>
        {entry.text && <p>{entry.text}</p>}
      </li>)}
    </ol> : <p className="roadmap-panel-empty">还没有学习记录。</p>}
  </section>;
}

function RoadmapDetail({ roadmap, step, next, onSelect, onRead, onScan, onClip, onAudit, onChanged, notify, scanProgress, scanOutcome, scanBusy }:
  Omit<RoadmapViewProps, "nodeId"> & { step: RoadmapStep; next?: RoadmapStep }) {
  const { node, state } = step;
  const { topic } = roadmap;
  const items = roadmap.items.filter(item => item.node_id === node.id);
  const entries = roadmap.entries.filter(entry => entry.node_id === node.id);
  const prerequisites = node.prerequisite_ids.map(reference => ({
    reference,
    step: roadmap.nodes.find(candidate => candidate.id === reference) ?? roadmap.nodes.find(candidate => candidate.code === reference),
  }));
  const headingId = useId();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState("");

  async function changeCompletion() {
    if (changing || state === "blocked") return;
    const completed = state !== "completed";
    onSelect(node.id);
    setChanging(true);
    setError("");
    try {
      await api.setRoadmapCompletion(topic.id, node.id, { completed });
      onChanged();
      notify(completed ? "已完成此学习节点。" : "已重新打开此学习节点。");
    } catch (error) {
      setError(error instanceof Error ? error.message : "更新节点失败。");
    } finally {
      setChanging(false);
    }
  }

  return <div className="roadmap-detail">
    <section className="roadmap-current" aria-labelledby={headingId}>
      <header className="roadmap-current-header">
        <p className="roadmap-current-path"><span className="metric">{node.code}</span> {stageNames[node.stage]}</p>
        <p className={`roadmap-status roadmap-status-${state}`}><StepMarker state={state} />{stateLabels[state]}</p>
      </header>
      <h2 id={headingId}>{node.title}</h2>
      <div className="roadmap-deliverable">
        <h3>本步交付物</h3>
        <p>{node.deliverable}</p>
      </div>
      {prerequisites.length > 0 && <section className="roadmap-prerequisites" aria-labelledby={`${headingId}-dependencies`}>
        <h3 id={`${headingId}-dependencies`}>前置节点</h3>
        <ul role="list">
          {prerequisites.map(({ reference, step }) => <li key={reference}>
            {step ? <button type="button" onClick={() => onSelect(step.id)}>
              <StepMarker state={step.status === "mastered" ? "completed" : "blocked"} />
              <span>{step.title}</span>
              <span className="roadmap-prerequisite-status">{step.status === "mastered" ? "已完成" : "未完成"}</span>
            </button> : <span className="roadmap-missing-prerequisite">{reference} · 未找到</span>}
          </li>)}
        </ul>
      </section>}
      <footer className="roadmap-current-actions">
        {state === "blocked" ? <p className="roadmap-panel-summary">
          {prerequisites.length ? "完成前置节点后即可标记完成。" : "此节点暂未解锁。"}
        </p> : <>
          <button type="button" className={`button roadmap-control ${state === "completed" ? "secondary" : "roadmap-primary"}`}
            onClick={() => void changeCompletion()} disabled={changing}>
            {changing ? "正在更新" : state === "completed" ? "重新打开节点" : "标记完成"}
          </button>
          {state === "completed" && next && <button type="button" className="button roadmap-control roadmap-primary"
            onClick={() => onSelect(next.node.id)}>继续学习 <span aria-hidden="true">→</span></button>}
        </>}
        <button type="button" className="quiet roadmap-control roadmap-note-shortcut" onClick={() => textarea.current?.focus()}>
          写学习笔记
        </button>
        {error && <p className="inline-error" role="alert">{error}</p>}
      </footer>
    </section>
    <div className="roadmap-support">
      <RoadmapMaterials nodeId={node.id} items={items} references={learningReferences(topic, node)}
        onRead={onRead} onScan={onScan} onClip={onClip}
        onAudit={onAudit} scanProgress={scanProgress} scanOutcome={scanOutcome} scanBusy={scanBusy} />
      <RoadmapJournal topicId={topic.id} nodeId={node.id} items={items} entries={entries}
        onChanged={onChanged} notify={notify} textareaRef={textarea} />
    </div>
  </div>;
}

export function RoadmapView({ nodeId, ...props }: RoadmapViewProps) {
  const { topic, nodes, anchors = [], archived_entries: archivedEntries = [] } = props.roadmap;
  const sources = anchors.flatMap(anchor => {
    try {
      const url = new URL(anchor.url);
      return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password
        ? [{ ...anchor, host: url.hostname }] : [];
    } catch {
      return [];
    }
  });
  const steps = [...nodes].sort((left, right) => left.stage.localeCompare(right.stage)
    || left.order_index - right.order_index || left.code.localeCompare(right.code)).map((node): RoadmapStep => ({
    node,
    state: node.status === "mastered" ? "completed" : canCompleteNode(node, nodes) ? "ready" : "blocked",
  }));
  const completed = steps.filter(({ state }) => state === "completed").length;
  const next = steps.find(({ state }) => state === "ready");
  const selected = steps.find(({ node }) => node.id === nodeId) ?? steps.find(({ node }) => node.code === nodeId)
    ?? next ?? steps.find(({ state }) => state === "blocked") ?? steps.at(-1);
  const percent = steps.length ? Math.round(100 * completed / steps.length) : 0;

  return <main className="page roadmap">
    <header className="roadmap-header">
      <div>
        <p className="section-label">学习路线</p>
        <h1>{topic.name}</h1>
        {topic.user_background && <details className="roadmap-background">
          <summary>学习背景与目标</summary>
          <p>{topic.user_background}</p>
        </details>}
        {sources.length > 0 && <details className="roadmap-background roadmap-sources">
          <summary>整条路线的生成参考 <span className="metric">· {sources.length}</span></summary>
          <ul role="list">{sources.map(source => <li key={source.url}>
            <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
            <span>{source.host}{source.published_at ? ` · ${dateLabel(source.published_at)}` : ""}</span>
          </li>)}</ul>
        </details>}
      </div>
      <section className="roadmap-progress" aria-label="路线进度">
        <p className="roadmap-progress-heading"><span>路线进度</span><span className="roadmap-percentage metric">{percent}%</span></p>
        <progress value={completed} max={Math.max(1, steps.length)} aria-label="已完成节点" />
        <p className="roadmap-progress-count">已完成 <strong>{completed}</strong> / {steps.length} 个节点</p>
      </section>
    </header>
    {selected ? <div className="roadmap-workspace">
      <RoadmapIndex key={topic.id} steps={steps} selected={selected.node.id} next={next?.node.id} onSelect={props.onSelect} />
      <RoadmapDetail key={selected.node.id} {...props} step={selected} next={next} />
    </div> : <section className="roadmap-panel roadmap-empty">
      <h2>这个主题还没有路线节点</h2>
    </section>}
    {archivedEntries.length > 0 && <details className="roadmap-panel roadmap-archived-journal">
      <summary>已移出路线的学习记录 <span className="metric">· {archivedEntries.length}</span></summary>
      <ol className="roadmap-history" role="list">
        {archivedEntries.map(entry => <li key={entry.id}>
          <div className="roadmap-entry-heading">
            <span>{entry.node_code} · {entry.node_title} · {entryLabels[entry.kind]}</span>
            <time dateTime={entry.created_at}>{dateTimeLabel(entry.created_at)}</time>
          </div>
          {entry.text && <p>{entry.text}</p>}
        </li>)}
      </ol>
    </details>}
  </main>;
}

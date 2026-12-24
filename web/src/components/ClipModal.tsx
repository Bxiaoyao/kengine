import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { AuditAttempt, LiveStage, MapNode, RunAudit } from "../types/api";
import { costLabel } from "../views/IssueView";
import { Dialog } from "./Dialog";
import { FormActions, FormField } from "./FormField";

const phases = [
  { ids: ["stage2_fetch"], name: "清洗正文" },
  { ids: ["stage3_l0_l1"], name: "去广告和重复" },
  { ids: ["stage3_l2_embedding", "stage3_l2_fold"], name: "合并相似内容" },
  { ids: ["stage3_l3"], name: "判断新知识" },
  { ids: ["stage4"], name: "结构化抽取" },
];
const labels: Record<string, string> = {
  REJECT_L0_SPAM: "广告或低质", REJECT_L1_DUPLICATE: "重复内容", REJECT_L2_SIMILAR: "内容相似",
  REJECT_L3_LOW_DELTA: "没有新知识", FETCH_FAILED: "抓取失败", PROCESSING_FAILED: "处理失败", EXTRACTION_FAILED: "抽取失败",
};
export function auditLabel(attempt: AuditAttempt): string {
  return labels[attempt.funnel_status ?? ""] ?? "待处理";
}

export function ClipModal({ topicId, initialNodeId, initialUrl, onClose, onRead, onChanged }: {
  topicId: string; initialNodeId?: string; initialUrl?: string; onClose: () => void;
  onRead: (id: string, nodeId: string) => void; onChanged: () => void;
}) {
  const [nodes, setNodes] = useState<MapNode[] | null>(null);
  const [nodeId, setNodeId] = useState(initialNodeId ?? "");
  const [busy, setBusy] = useState(false);
  const [events, setEvents] = useState<Record<string, LiveStage>>({});
  const [latest, setLatest] = useState<LiveStage | null>(null);
  const [result, setResult] = useState<RunAudit | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api.map(topicId, controller.signal).then(({ nodes }) => {
      const available = nodes.filter(node => node.node_kind === "CURRICULUM");
      if (controller.signal.aborted) return;
      setNodes(available);
      setNodeId(current => available.some(node => node.id === current) ? current : "");
    })
      .catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [topicId]);
  async function clip(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    const optional = (key: string) => String(form.get(key) ?? "").trim() || undefined;
    const url = optional("url"), content = optional("content");
    if (!url && !content) { setError("请提供正文或链接"); return; }
    setError(""); setEvents({}); setLatest(null); setResult(null); setBusy(true);
    try {
      const audit = await api.clip(topicId, {
        nodeId: String(form.get("nodeId")), title: optional("title"), url, content, publishedAt: optional("publishedAt"),
      }, stage => { setLatest(stage); setEvents(previous => ({ ...previous, [stage.stage]: stage })); });
      setResult(audit);
    } catch (error) { setError((error as Error).message); }
    finally { setBusy(false); onChanged(); }
  }
  return <Dialog title="导入资料" description="粘贴全文或填写公开链接。提交后会去重、筛选和提纯，符合条件的资料会生成知识卡片。" onClose={onClose} wide>
    <form className="form-stack" onSubmit={clip}>
      <FormField label="归入路线节点"><select name="nodeId" required disabled={!nodes?.length || busy}
        value={nodes ? nodeId : ""} onChange={event => setNodeId(event.target.value)}>
        <option value="" disabled>{nodes?.length ? "选择路线节点" : nodes ? "主题没有路线节点" : "正在读取路线"}</option>
        {nodes?.map(node => <option value={node.id} key={node.id}>{node.stage} · {node.title}</option>)}
      </select></FormField>
      <FormField label="公开链接（可选）"><input name="url" type="url" maxLength={4096} placeholder="https://" defaultValue={initialUrl} /></FormField>
      <FormField label="粘贴正文" hint="同时填写链接和正文时，优先使用正文。"><textarea className="clip-body" name="content" placeholder="在这里粘贴文章、Markdown 或字幕全文" rows={5} /></FormField>
      <details className="form-disclosure">
        <summary>标题与发布日期 <span>可选</span></summary>
        <div className="clip-optional">
          <FormField label="标题"><input name="title" maxLength={500} placeholder="原文标题" /></FormField>
          <FormField label="发布日期"><input name="publishedAt" type="date" /></FormField>
        </div>
      </details>
      <FormActions onCancel={onClose}><button className="button" disabled={busy || !nodes?.length}>{busy ? "正在处理" : "导入并提纯"}</button></FormActions>
    </form>
    {(latest || result) && <section className="clip-progress" aria-label="剪藏进度">
      <progress value={result ? 100 : latest?.progress ?? 0} max={100} aria-label="剪藏阶段进度" />
      <ol>{phases.map(({ ids, name }) => {
        const last = ids.map(id => events[id]).filter(Boolean).at(-1);
        const status = last?.state === "completed" ? "完成" : last?.state === "failed" ? "失败" : last ? "处理中" : result ? "未进入" : "等待";
        return <li key={name} className={status === "完成" ? "tone-good" : status === "失败" ? "tone-risk" : ""}>{name}<span>{status}</span></li>;
      })}</ol>
      <p className="meta metric">估算 {costLabel(result ? result.run.estimated_cost_cny : latest?.cost_cny ?? null)}</p>
      {result?.items.map(item => <button key={item.id} className="button secondary" onClick={() => { onClose(); onRead(item.id, item.node_id); }}>打开已收录原文</button>)}
      {result?.attempts.filter(attempt => attempt.reject_reason).map(attempt => <p className="inline-error" key={attempt.id}>{auditLabel(attempt)} · {attempt.reject_reason}</p>)}
    </section>}
    {error && <p className="inline-error" role="alert">{error}</p>}
  </Dialog>;
}

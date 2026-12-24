import { useEffect, useState, type FormEvent } from "react";
import { canCompleteNode } from "../../../src/db/roadmap";
import { api } from "../api/client";
import { Dialog } from "../components/Dialog";
import { FormActions, FormField } from "../components/FormField";
import { SpatialMapCanvas } from "../components/SpatialMapCanvas";
import { SynthesisPanel } from "../components/SynthesisPanel";
import type { MapNode, UserHighlight } from "../types/api";
import { dateLabel, itemTypes } from "./IssueView";

function NoteDialog({ node, stage, onClose, onSave }: {
  node: MapNode | null; stage: MapNode["stage"]; onClose: () => void;
  onSave: (title: string, note: string, stage: MapNode["stage"]) => Promise<void>;
}) {
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setSaving(true);
    try { await onSave(String(data.get("title")), String(data.get("note")), data.get("stage") as MapNode["stage"]); onClose(); }
    catch (error) { setError((error as Error).message); }
    finally { setSaving(false); }
  }
  return <Dialog title={node ? "编辑便签" : "贴一张个人便签"} onClose={onClose}>
    <form className="form-stack" onSubmit={save}>
      <FormField label="标题"><input name="title" required maxLength={300} defaultValue={node?.title} /></FormField>
      {!node && <FormField label="放在哪一阶"><select name="stage" defaultValue={stage}>
        {["L1", "L2", "L3", "L4"].map(stage => <option key={stage}>{stage}</option>)}
      </select></FormField>}
      {node && <input type="hidden" name="stage" value={node.stage} />}
      <FormField label="便签内容"><textarea name="note" rows={5} maxLength={12000} defaultValue={node?.note_text} /></FormField>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <FormActions onCancel={onClose}><button className="button" disabled={saving}>保存便签</button></FormActions>
    </form>
  </Dialog>;
}

export function MapSynthesisView({ topicId, onRead, onOpenNode, onReview, notify, embedded = false }: {
  topicId: string; onRead: (id: string) => void; onOpenNode: (nodeId: string) => void; onReview: () => void; notify: (message: string) => void;
  embedded?: boolean;
}) {
  const [graph, setGraph] = useState<Awaited<ReturnType<typeof api.map>> | null>(null);
  const [highlights, setHighlights] = useState<UserHighlight[]>([]);
  const [tab, setTab] = useState<"map" | "highlights">("map");
  const [selected, setSelected] = useState("");
  const [note, setNote] = useState<MapNode | "new" | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    api.map(topicId, controller.signal).then(setGraph)
      .catch((error: Error) => { if (!controller.signal.aborted) setError(error.message); });
    api.highlights(topicId, controller.signal).then(result => setHighlights(result.highlights))
      .catch((error: Error) => { if (!controller.signal.aborted) notify(error.message); });
    return () => controller.abort();
  }, [topicId, notify]);
  const node = graph?.nodes.find(({ id }) => id === selected) ?? graph?.nodes[0];
  async function move(id: string, x: number, y: number) {
    try {
      const { node: updated } = await api.updateNode(id, { pos_x: x, pos_y: y });
      setGraph(previous => previous && ({ ...previous, nodes: previous.nodes.map(node => node.id === id ? updated : node) }));
    } catch (error) { notify((error as Error).message); }
  }
  async function saveNote(title: string, noteText: string, stage: MapNode["stage"]) {
    if (!note) return;
    const saved = note === "new" ? await api.addNote(topicId, { title, note_text: noteText, stage })
      : await api.updateNode(note.id, { title, note_text: noteText });
    setGraph(await api.map(topicId));
    setSelected(saved.node.id);
  }
  if (error || !graph) return <main className="page notice" role="status">{error || "正在打开路线图谱"}</main>;
  const linked = node ? graph.items.filter(item => item.node_id === node.id) : [];
  const nodes = graph.nodes.filter(entry => entry.node_kind === "CURRICULUM");
  const nodeStatus = !node ? "" : node.status === "mastered" ? "已完成" : canCompleteNode(node, nodes) ? "可学习" : "待解锁";
  const workspace = <section className="map-workspace">
    <div className="map-toolbar">
      {embedded
        ? <p className="meta">拖动节点调整位置，点击查看资料。</p>
        : <div className="segmented" role="group" aria-label="图谱视图">
          <button aria-pressed={tab === "map"} onClick={() => setTab("map")}>知识图谱</button>
          <button aria-pressed={tab === "highlights"} onClick={() => setTab("highlights")}>我的高亮笔记</button>
        </div>}
      {(embedded || tab === "map") && <button className="quiet" onClick={() => setNote("new")}>＋ 贴便签</button>}
    </div>
    {(embedded || tab === "map") ? <>
      <SpatialMapCanvas nodes={graph.nodes} edges={graph.edges} selected={node?.id} onSelect={setSelected} onMove={move} />
      {node && <section className="map-node-detail">
        <div><h2>{node.title}</h2><p>{node.node_kind === "NOTE" ? node.note_text : node.deliverable}</p></div>
        {node.node_kind === "NOTE" ?
          <div className="actions"><button className="quiet" onClick={() => setNote(node)}>编辑便签</button><button className="quiet" onClick={async () => {
            try { await api.deleteNote(node.id); setGraph(await api.map(topicId)); setSelected(""); }
            catch (error) { notify((error as Error).message); }
          }}>删除便签</button></div> :
          <div className="actions">
            <p className="meta">{nodeStatus}</p>
            <button className="button secondary" onClick={() => onOpenNode(node.id)}>在学习路线中打开</button>
          </div>}
        {linked.length > 0 && <ul className="linked-items">{linked.map(item => <li key={item.id}>
          <button className="text-link" onClick={() => onRead(item.id)}>{item.title}</button><span className="meta">{itemTypes[item.item_type]}</span>
        </li>)}</ul>}
      </section>}
    </> : <div className="highlight-list">
      {highlights.length === 0 && <p className="meta">在精读页选中文字即可收入笔记。</p>}
      {highlights.map(highlight => <article key={highlight.id}>
        <blockquote>{highlight.quote_text}</blockquote>
        {highlight.note_text && <p>{highlight.note_text}</p>}
        <div className="actions"><span className="meta">{dateLabel(highlight.created_at)}</span>
          <button className="quiet" onClick={() => onRead(highlight.item_id)}>打开原文</button>
          <button className="quiet" onClick={async () => {
            try { await api.deleteHighlight(highlight.id); setHighlights(current => current.filter(item => item.id !== highlight.id)); }
            catch (error) { notify((error as Error).message); }
          }}>移除高亮</button>
        </div>
      </article>)}
    </div>}
  </section>;
  if (embedded) return <>
    {workspace}
    {note && <NoteDialog node={note === "new" ? null : note} stage={node?.stage ?? "L1"} onClose={() => setNote(null)} onSave={saveNote} />}
  </>;
  return <main className="page map-page">
    <header className="map-header">
      <p className="section-label">复盘</p>
      <h1>{graph.topic.name}</h1>
      <p className="meta"><button className="text-link" onClick={onReview}>先看学习记录</button>，再对照本主题图谱。</p>
    </header>
    <div className="map-layout">
      {workspace}
      <SynthesisPanel topicId={topicId} items={graph.items} onRead={onRead} notify={notify} />
    </div>
    {note && <NoteDialog node={note === "new" ? null : note} stage={node?.stage ?? "L1"} onClose={() => setNote(null)} onSave={saveNote} />}
  </main>;
}

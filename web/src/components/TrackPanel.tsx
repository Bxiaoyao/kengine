import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { AttachPreview, CurriculumNode, TopicEntry, TrackView } from "../types/api";

export function TrackPanel({ discoveryId, version, topics, onNewTopic, onReview, notify }: {
  discoveryId: string; version: number; topics: TopicEntry[];
  onNewTopic: () => void; onReview: () => void; notify: (message: string) => void;
}) {
  const [view, setView] = useState<TrackView | null>(null);
  const [busy, setBusy] = useState(false);
  const [stopText, setStopText] = useState("");
  const [topicId, setTopicId] = useState(topics[0]?.id ?? "");
  const [nodes, setNodes] = useState<CurriculumNode[]>([]);
  const [nodeId, setNodeId] = useState("");
  const [preview, setPreview] = useState<AttachPreview | null>(null);

  useEffect(() => {
    if (!topics.some((topic) => topic.id === topicId) && topics[0]) setTopicId(topics[0].id);
  }, [topics, topicId]);

  useEffect(() => {
    const controller = new AbortController();
    api.trackForDiscovery(discoveryId, version, controller.signal).then((result) => {
      if (!controller.signal.aborted) setView(result.track);
    }).catch((error: Error) => {
      if (!controller.signal.aborted) notify(error.message);
    });
    return () => controller.abort();
  }, [discoveryId, version, notify]);

  useEffect(() => {
    if (!topicId) { setNodes([]); setNodeId(""); return; }
    const controller = new AbortController();
    api.roadmap(topicId, controller.signal).then((roadmap) => {
      if (controller.signal.aborted) return;
      setNodes(roadmap.nodes);
      setNodeId(roadmap.nodes[0]?.id ?? "");
    }).catch((error: Error) => {
      if (!controller.signal.aborted) { setNodes([]); notify(error.message); }
    });
    return () => controller.abort();
  }, [topicId]);

  async function run(action: () => Promise<TrackView>, message?: string) {
    setBusy(true);
    try {
      setView(await action());
      if (message) notify(message);
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  async function start() {
    await run(() => api.startTrack({ discoveryId, version }), "已打开三次短任务。每项都可以单独结束。");
  }

  async function submit(event: FormEvent<HTMLFormElement>, position: number) {
    event.preventDefault();
    if (!view) return;
    const firstAnswer = String(new FormData(event.currentTarget).get("answer") ?? "").trim();
    if (!firstAnswer) return;
    await run(() => api.submitTrackTask(view.track.id, position, { firstAnswer }));
  }

  if (!view) {
    return <section className="discover-track">
      <h3>接下来可以怎么走</h3>
      <p>愿意继续时，用三次短任务把这个问题追到出处、边界和一段自己的判断。也可以现在停下，解释已经留在本页。</p>
      <div className="actions">
        <button className="button" disabled={busy} onClick={() => void start()}>深入这个方向</button>
        <button className="quiet" onClick={() => notify("已保留这次解释。你可以随时回来。")}>到这里就好</button>
        <button className="quiet" onClick={onReview}>查看学习记录</button>
      </div>
    </section>;
  }

  const active = view.track.status === "active";
  return <section className="discover-track">
    <h3>三次短任务</h3>
    <p className="meta">完成或跳过都不会自动提交路线节点。中途可以停下，已写下的答案会保留。</p>
    {view.tasks.map((task) => <article key={task.id} className="discover-task">
      <p className="section-label">任务 {task.position}</p>
      <p>{task.prompt}</p>
      {task.first_answer && <blockquote className="highlight-preview">第一次答案：{task.first_answer}</blockquote>}
      {task.first_answer && <ul className="discover-sources">{task.criteria.map((item) => <li key={item}>{item}</li>)}</ul>}
      {active && task.status === "open" && !task.first_answer && <form className="form-stack" onSubmit={(event) => void submit(event, task.position)}>
        <textarea name="answer" rows={3} maxLength={4000} required placeholder="先写下这次答案，再对照要点" />
        <div className="actions">
          <button className="button" disabled={busy}>保存第一次答案</button>
          <button className="quiet" type="button" disabled={busy} onClick={() => void run(() => api.skipTrackTask(view.track.id, task.position), "已跳过这项任务。")}>跳过</button>
        </div>
      </form>}
      {active && task.status === "open" && task.first_answer && <div className="actions">
        <button className="button" disabled={busy} onClick={() => void run(() => api.verifyTrackTask(view.track.id, task.position, "independent"), "已按你的对照记下这次结果。")}>我对照过了，可以独立说明</button>
        <button className="quiet" disabled={busy} onClick={() => void run(() => api.verifyTrackTask(view.track.id, task.position, "missed"))}>还没达到要点</button>
      </div>}
      {task.status !== "open" && <p className="meta">{task.status === "skipped" ? "已跳过" : `已核对：${task.verdict ?? "已保存"}`}</p>}
    </article>)}
    {active && <form className="form-stack" onSubmit={(event) => {
      event.preventDefault();
      void run(() => api.stopTrack(view.track.id, stopText.trim() || undefined), "已停下。已写下的解释和答案都还在。");
    }}>
      <textarea value={stopText} onChange={(event) => setStopText(event.target.value)} rows={2} maxLength={4000} placeholder="可选：留下此刻的解释" />
      <button className="quiet" disabled={busy}>到这里就好</button>
    </form>}
    {view.track.status === "stopped" && <div className="actions">
      <p>已停下。需要时可以继续未完成的任务。</p>
      <button className="button secondary" disabled={busy} onClick={() => void start()}>继续这些任务</button>
    </div>}
    {view.track.status === "completed" && <p>三次任务已经结束。这不会把任何路线节点标为完成。</p>}
    <div className="discover-attach">
      <h3>希望继续时再选去向</h3>
      {topics.length > 0 ? <form className="form-stack" onSubmit={async (event) => {
        event.preventDefault();
        if (!topicId || !nodeId) return;
        setBusy(true);
        try {
          const result = await api.previewTrackAttach(view.track.id, { topicId, nodeId });
          setPreview(result.preview);
        } catch (error) { notify((error as Error).message); }
        finally { setBusy(false); }
      }}>
        <label>挂到已有主题
          <select value={topicId} onChange={(event) => { setTopicId(event.target.value); setPreview(null); }}>
            {topics.map((topic) => <option key={topic.id} value={topic.id}>{topic.name}</option>)}
          </select>
        </label>
        <label>节点
          <select value={nodeId} onChange={(event) => { setNodeId(event.target.value); setPreview(null); }}>
            {nodes.map((node) => <option key={node.id} value={node.id}>{node.code} {node.title}</option>)}
          </select>
        </label>
        <button className="button secondary" disabled={busy || !nodeId}>预览挂接</button>
      </form> : <p className="meta">还没有可挂接的主题。零散问题不会自动变成路线节点。</p>}
      {preview && <div className="discover-preview">
        <pre>{preview.summary}</pre>
        <button className="button" disabled={busy} onClick={async () => {
          setBusy(true);
          try {
            const result = await api.applyTrackAttach(view.track.id, preview.id);
            setView(result.track);
            setPreview(result.preview);
            notify("已写入学习笔记。节点状态没有改变。");
          } catch (error) { notify((error as Error).message); }
          finally { setBusy(false); }
        }}>确认挂接</button>
      </div>}
      <div className="actions">
        <button className="quiet" onClick={onNewTopic}>用现有流程新建主题</button>
        <button className="quiet" onClick={onReview}>查看学习记录</button>
      </div>
    </div>
  </section>;
}

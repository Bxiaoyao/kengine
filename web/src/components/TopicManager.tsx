import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { CurriculumPreview, Progress, Topic, TopicEntry } from "../types/api";
import { Dialog } from "./Dialog";
import { FormField } from "./FormField";
import "./topic-manager.css";

type Pane = "edit" | "archive" | "preview";
type Operation = "save" | "pin" | "archive" | "restore" | "draft" | "generate" | "apply";

const changeGroups = [
  { kind: "added", label: "新增节点" },
  { kind: "updated", label: "调整节点" },
  { kind: "removed", label: "移出路线" },
] as const;

function TopicProgress({ progress }: { progress: Progress }) {
  return <div className="topic-manager-progress">
    <span>{progress.total ? `已完成 ${progress.mastered} / ${progress.total} 个节点` : "暂无路线节点"}</span>
    {progress.total > 0 && <progress aria-label="学习进度" value={progress.mastered} max={progress.total} />}
  </div>;
}

function PreviewChanges({ draft }: { draft: CurriculumPreview }) {
  if (!draft.changes.length) return <p className="meta">草案中的节点和当前路线一致，无需应用。</p>;

  const nodesByCode = new Map(draft.nodes.map(node => [node.code, node]));
  return <div className="topic-manager-changes">
    {changeGroups.map(({ kind, label }) => {
      const changes = draft.changes.filter(change => change.kind === kind);
      if (!changes.length) return null;
      return <section className={`topic-manager-change-group ${kind}`} key={kind}>
        <h4>{label}<span className="metric">{changes.length}</span></h4>
        <ul>
          {changes.map(change => {
            const node = kind === "removed" ? undefined : nodesByCode.get(change.code);
            return <li key={change.code}>
              <code>{change.code}</code>
              <div className="topic-manager-change-main">
                {change.previous_title && change.previous_title !== change.title ? <dl>
                  <div><dt>原名称</dt><dd>{change.previous_title}</dd></div>
                  <div><dt>新名称</dt><dd>{change.title}</dd></div>
                </dl> : <span>{change.title}</span>}
                {node && <details className="topic-manager-change-details">
                  <summary aria-label={`查看 ${change.code} 的草案任务`}>查看草案任务</summary>
                  <dl>
                    <div><dt>任务产出</dt><dd>{node.deliverable}</dd></div>
                    <div><dt>前置节点</dt><dd>{node.prerequisite_ids?.length ? <code>{node.prerequisite_ids.join("、")}</code> : "无"}</dd></div>
                    {!!node.search_hints?.length && <div><dt>检索关键词</dt><dd>{node.search_hints.join("、")}</dd></div>}
                  </dl>
                </details>}
              </div>
            </li>;
          })}
        </ul>
      </section>;
    })}
  </div>;
}

export function TopicManager({ selectedTopicId, onClose, onOpen, onChanged, onNewTopic }: {
  selectedTopicId: string;
  onClose: () => void;
  onOpen: (topicId: string) => void;
  onChanged: () => void;
  onNewTopic?: () => void;
}) {
  const [topics, setTopics] = useState<TopicEntry[] | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [archived, setArchived] = useState(false);
  const [editedTopicId, setEditedTopicId] = useState("");
  const [name, setName] = useState("");
  const [background, setBackground] = useState("");
  const [pane, setPane] = useState<Pane>("edit");
  const [draft, setDraft] = useState<CurriculumPreview | null>(null);
  const [pending, setPending] = useState<Operation | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const editorId = useId();
  const listHeading = useRef<HTMLButtonElement>(null);
  const paneHeading = useRef<HTMLHeadingElement>(null);
  const restoreListFocus = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    api.managedTopics(controller.signal).then(({ topics }) => {
      if (!controller.signal.aborted) setTopics(topics);
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "未能加载主题，请重试。");
    });
    return () => controller.abort();
  }, [loadAttempt]);

  const topic = topics?.find(entry => entry.id === editedTopicId);
  const activeCount = topics?.filter(entry => !entry.archived_at).length ?? 0;
  const visibleTopics = topics?.filter(entry => Boolean(entry.archived_at) === archived).sort((left, right) => {
    const orderTime = archived ? "archived_at" : "pinned_at";
    return (right[orderTime] ?? "").localeCompare(left[orderTime] ?? "")
      || right.created_at.localeCompare(left.created_at);
  });
  const nameChanged = name.trim() !== (topic?.name.trim() ?? "");
  const backgroundChanged = background.trim() !== (topic?.user_background?.trim() ?? "");
  const dirty = nameChanged || backgroundChanged;

  useEffect(() => {
    if (editedTopicId) paneHeading.current?.focus();
  }, [editedTopicId, pane]);

  useEffect(() => {
    if (!editedTopicId && !pending && restoreListFocus.current) {
      listHeading.current?.focus();
      restoreListFocus.current = false;
    }
  }, [editedTopicId, pending]);

  function clearMessages() {
    setError("");
    setNotice("");
  }

  function editTopic(entry: TopicEntry) {
    clearMessages();
    setName(entry.name);
    setBackground(entry.user_background ?? "");
    setEditedTopicId(entry.id);
    setPane("edit");
  }

  function backToList() {
    restoreListFocus.current = true;
    setEditedTopicId("");
    setDraft(null);
    setPane("edit");
  }

  function setView(nextPane: Pane) {
    clearMessages();
    setPane(nextPane);
  }

  async function perform(operation: Operation, action: () => Promise<void>) {
    if (pending) return;
    clearMessages();
    setPending(operation);
    try { await action(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "操作未完成，请重试。"); }
    finally { setPending(null); }
  }

  function saveTopic(updated: Topic, progress?: Progress) {
    setTopics(entries => entries?.map(entry => entry.id === updated.id
      ? { ...entry, ...updated, progress: progress ?? entry.progress }
      : entry) ?? null);
    onChanged();
  }

  function saveDetails(event: FormEvent<HTMLFormElement>, entry: TopicEntry) {
    event.preventDefault();
    if (!dirty) return;
    if (!name.trim()) {
      setError("请输入主题名称。");
      return;
    }
    void perform("save", async () => {
      const { topic: updated } = await api.updateTopic(entry.id, {
        ...(nameChanged ? { name: name.trim() } : {}),
        ...(backgroundChanged ? { background: background.trim() || null } : {}),
      });
      saveTopic(updated);
      setName(updated.name);
      setBackground(updated.user_background ?? "");
      setNotice("主题资料已保存。");
    });
  }

  function togglePin(entry: TopicEntry) {
    void perform("pin", async () => {
      const { topic: updated } = await api.updateTopic(entry.id, { pinned: !entry.pinned_at });
      saveTopic(updated);
      setNotice(entry.pinned_at ? "已取消置顶。" : "主题已置顶。");
    });
  }

  function toggleArchive(entry: TopicEntry, nextArchived: boolean) {
    void perform(nextArchived ? "archive" : "restore", async () => {
      const { topic: updated } = await api.updateTopic(entry.id, { archived: nextArchived });
      saveTopic(updated);
      if (nextArchived) backToList();
      else restoreListFocus.current = true;
      setNotice(nextArchived ? "主题已归档，学习进度已保留。" : "主题已恢复，可在学习中列表打开。");
    });
  }

  function showDraft(entry: TopicEntry, generate: boolean) {
    void perform(generate ? "generate" : "draft", async () => {
      const result = generate ? await api.previewCurriculum(entry.id) : await api.curriculumDraft(entry.id);
      if (result.preview) {
        setDraft(result.preview);
        setPane("preview");
      } else {
        setNotice("目前没有可查看的路线草案。");
      }
    });
  }

  function applyDraft(entry: TopicEntry, preview: CurriculumPreview) {
    void perform("apply", async () => {
      const { topic: updated, nodes } = await api.applyCurriculumPreview(entry.id, preview.id);
      const total = nodes.length;
      const mastered = nodes.filter(node => node.status === "mastered").length;
      saveTopic(updated, { total, mastered, percent: total ? Math.round(mastered * 100 / total) : 0 });
      setDraft(null);
      setPane("edit");
      setNotice("路线调整已应用。");
    });
  }

  const feedback = <>
    {error && <p className="inline-error" role="alert">{error}</p>}
    <p className="topic-manager-notice" role="status">{notice}</p>
  </>;

  return <Dialog title="管理主题" onClose={onClose} wide>
    <div className="topic-manager">
      {topic ? <section className="topic-manager-detail" aria-labelledby={editorId}>
        <button className="quiet topic-manager-back" type="button" disabled={!!pending} onClick={() => {
          clearMessages();
          backToList();
        }}>返回主题列表</button>
        <div className="topic-manager-heading">
          <h3 id={editorId} ref={paneHeading} tabIndex={-1}>
            {pane === "archive" ? "归档主题" : pane === "preview" ? "路线调整草案" : topic.name}
          </h3>
          {pane === "edit" && <div className="topic-manager-actions">
            <button className="quiet" type="button" disabled={!!pending} onClick={() => togglePin(topic)}>
              {pending === "pin" ? "正在保存" : topic.pinned_at ? "取消置顶" : "置顶"}
            </button>
            <button className="quiet" type="button" disabled={!!pending} onClick={() => setView("archive")}>归档主题</button>
          </div>}
        </div>

        {pane === "archive" ? <div className="topic-manager-archive">
          <p>归档后，“{topic.name}”会移入已归档列表。学习进度和记录会保留，可随时恢复。</p>
          {feedback}
          <div className="topic-manager-actions">
            <button className="quiet" type="button" disabled={!!pending} onClick={() => setView("edit")}>取消</button>
            <button className="button" type="button" disabled={!!pending} onClick={() => toggleArchive(topic, true)}>
              {pending === "archive" ? "正在归档" : "确认归档"}
            </button>
          </div>
        </div> : pane === "preview" && draft ? <div className="topic-manager-preview">
          <p className="meta">主题：{topic.name}</p>
          <TopicProgress progress={topic.progress} />
          {draft.changes.length > 0 && <p className="meta">
            应用后，仍在路线中的节点会保留进度和记录。
            {draft.changes.some(change => change.kind === "removed") && "移出节点的学习记录可在路线下方查看。"}
          </p>}
          <PreviewChanges draft={draft} />
          {feedback}
          <div className="topic-manager-actions">
            <button className="quiet" type="button" disabled={!!pending} onClick={() => {
              setDraft(null);
              setView("edit");
            }}>取消预览</button>
            {!!draft.changes.length && <button className="button" type="button" disabled={!!pending} onClick={() => applyDraft(topic, draft)}>
              {pending === "apply" ? "正在应用" : "应用路线调整"}
            </button>}
          </div>
        </div> : <>
          <TopicProgress progress={topic.progress} />
          <form className="form-stack" onSubmit={event => saveDetails(event, topic)}>
            <FormField label="主题名称">
              <input name="name" required maxLength={300} value={name} disabled={!!pending} onChange={event => setName(event.currentTarget.value)} />
            </FormField>
            <FormField label="已有经验与学习目标">
              <textarea name="background" rows={4} maxLength={5000} value={background} disabled={!!pending} onChange={event => setBackground(event.currentTarget.value)} />
            </FormField>
            <div className="topic-manager-actions">
              <button className="button" type="submit" disabled={!dirty || !!pending}>{pending === "save" ? "正在保存" : "保存资料"}</button>
            </div>
          </form>
          <section className="topic-manager-roadmap" aria-label="学习路线调整">
            <h4>学习路线调整</h4>
            <p className="meta">生成草案会按已保存的主题资料调用模型，可能产生费用。确认应用后才会更改路线。</p>
            {dirty && <p className="meta">请先保存主题资料，再预览路线调整。</p>}
            <div className="topic-manager-actions">
              <button type="button" className="button secondary" disabled={dirty || !!pending} onClick={() => showDraft(topic, true)}>
                {pending === "generate" ? "正在生成草案" : "预览路线调整"}
              </button>
              <button type="button" className="quiet" disabled={dirty || !!pending} onClick={() => showDraft(topic, false)}>
                {pending === "draft" ? "正在加载草案" : "查看上次预览"}
              </button>
            </div>
          </section>
          {feedback}
        </>}
      </section> : <>
        <div className="topic-manager-tabs" role="group" aria-label="主题状态">
          <button type="button" className="quiet" aria-pressed={!archived} ref={!archived ? listHeading : undefined} disabled={!topics || !!pending} onClick={() => {
            clearMessages();
            setArchived(false);
          }}>学习中{topics && <span className="metric" aria-hidden="true">{activeCount}</span>}</button>
          <button type="button" className="quiet" aria-pressed={archived} ref={archived ? listHeading : undefined} disabled={!topics || !!pending} onClick={() => {
            clearMessages();
            setArchived(true);
          }}>已归档{topics && <span className="metric" aria-hidden="true">{topics.length - activeCount}</span>}</button>
        </div>
        {feedback}
        {!visibleTopics ? error ? <button className="button secondary" type="button" onClick={() => {
          clearMessages();
          setLoadAttempt(attempt => attempt + 1);
        }}>重试加载主题</button> : <p className="meta" role="status">正在加载主题…</p>
          : visibleTopics.length ? <ul className="topic-manager-list">
            {visibleTopics.map(entry => <li className="topic-manager-row" key={entry.id}>
              <div className="topic-manager-row-main">
                <h3>{entry.name}</h3>
                <div className="topic-manager-row-meta">
                  {!archived && entry.pinned_at && <span className="topic-manager-pin">已置顶</span>}
                  {!archived && entry.id === selectedTopicId && <span className="meta">当前主题</span>}
                </div>
                <TopicProgress progress={entry.progress} />
              </div>
              <div className="topic-manager-actions">
                {archived ? <button className="button secondary" type="button" disabled={!!pending} onClick={() => toggleArchive(entry, false)}
                  aria-label={`恢复 ${entry.name}`}>恢复</button> : <>
                  <button className="text-link" type="button" aria-label={`打开 ${entry.name}`} onClick={() => onOpen(entry.id)}>打开</button>
                  <button className="text-link" type="button" aria-label={`调整路线 ${entry.name}`} onClick={() => editTopic(entry)}>调整路线</button>
                  <button className="text-link" type="button" disabled={!!pending} aria-label={`${entry.pinned_at ? "取消置顶" : "置顶"} ${entry.name}`}
                    onClick={() => togglePin(entry)}>{entry.pinned_at ? "取消置顶" : "置顶"}</button>
                  <button className="text-link" type="button" disabled={!!pending} aria-label={`归档 ${entry.name}`}
                    onClick={() => { editTopic(entry); setView("archive"); }}>归档</button>
                </>}
              </div>
            </li>)}
          </ul> : <p className="topic-manager-empty">{archived ? "暂无已归档的主题。" : "暂无学习中的主题。"}</p>}
        {onNewTopic && !archived && <button className="button" type="button" onClick={() => { onClose(); onNewTopic(); }}>新建主题</button>}
      </>}
    </div>
  </Dialog>;
}

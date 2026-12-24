import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { QuestionAnswer } from "../types/api";
import { Dialog } from "./Dialog";

export function SearchModal({ initial = "", canClip, onClose, onRead, onClip, notify }: {
  initial?: string; canClip: boolean; onClose: () => void;
  onRead: (topicId: string, itemId: string, query: string) => void; onClip: () => void; notify: (message: string) => void;
}) {
  const [query, setQuery] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<QuestionAnswer | null>(null);
  const [chips, setChips] = useState<string[]>([]);

  async function search(question: string) {
    const text = question.trim();
    if (!text) return;
    setQuery(text);
    setBusy(true);
    try { setResult(await api.askQuestion({ question: text, save: false })); }
    catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    const controller = new AbortController();
    api.questions(controller.signal).then(({ questions }) => {
      if (controller.signal.aborted) return;
      const open = questions.filter((item, index, list) => item.status !== "answered"
        && list.findIndex((other) => other.question === item.question && other.status !== "answered") === index);
      setChips(open.slice(0, 4).map((item) => item.question));
    }).catch(() => { /* Sample chips are optional. */ });
    if (initial.trim()) void search(initial);
    return () => controller.abort();
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    await search(query);
  }

  async function saveQuestion() {
    const text = query.trim();
    if (!text) return;
    setBusy(true);
    try {
      await api.askQuestion({ question: text, save: true });
      notify("已留在复盘的待解问题。");
      onClose();
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }

  return <Dialog title="搜索或提问" wide onClose={onClose}>
    <div className="search-modal">
      <form className="search-form" onSubmit={(event) => void submit(event)}>
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)}
          placeholder="试试刚才想到的问题" aria-label="搜索或提问" maxLength={3000} autoFocus />
        <button className="button" disabled={busy || !query.trim()}>{busy ? "正在查找" : "查找"}</button>
      </form>
      {chips.length > 0 && <div className="search-chips">
        {chips.map((chip) => <button key={chip} type="button" disabled={busy} onClick={() => void search(chip)}>{chip}</button>)}
      </div>}
      <p className="meta">只检索本地已保存的资料。命中结果展示原文依据，不调用模型。</p>
      {result && (result.hits.length ? <div className="search-hits">
        <div className="notice-box">
          <b>最相关的结论</b>
          <p>{result.hits[0].quote}</p>
          <button className="text-link" onClick={() => { onRead(result.hits[0].topic_id, result.hits[0].item_id, query.trim()); onClose(); }}>核对出处 [1]</button>
        </div>
        <div>
          {result.hits.map((hit, index) => <div className="search-hit" key={hit.item_id}>
            <button className="pick" onClick={() => { onRead(hit.topic_id, hit.item_id, query.trim()); onClose(); }}>{hit.topic_name} · {hit.title}</button>
            <p className="meta">{hit.quote}</p>
            <span className="meta">[{index + 1}]</span>
          </div>)}
        </div>
      </div> : <div className="search-miss">
        <p>{result.missing ?? "本地资料里没有足够的证据。可以把问题留下，或补一篇资料。"}</p>
        <div className="actions">
          <button className="button" disabled={busy} onClick={() => void saveQuestion()}>留作待解问题</button>
          {canClip && <button className="button secondary" onClick={() => { onClip(); onClose(); }}>导入资料</button>}
        </div>
      </div>)}
    </div>
  </Dialog>;
}

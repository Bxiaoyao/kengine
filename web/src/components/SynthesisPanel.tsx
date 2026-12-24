import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { StudyMessage } from "../types/api";
import { StudyAnswer } from "./StudyAnswer";

export function SynthesisPanel({ topicId, items, onRead, notify }: {
  topicId: string; items: { id: string; title: string }[]; onRead: (id: string) => void; notify: (message: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  const [messages, setMessages] = useState<StudyMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api.synthesisHistory(topicId, controller.signal).then(history => setMessages(history.messages))
      .catch((error: Error) => { if (!controller.signal.aborted) notify(error.message); });
    return () => controller.abort();
  }, [topicId, notify]);
  async function ask(event: FormEvent) {
    event.preventDefault();
    if (selected.length < 2 || !question.trim() || busy) return;
    setBusy(true);
    try {
      const result = await api.askSynthesis(topicId, { itemIds: selected, question: question.trim() });
      setMessages(previous => [...previous, ...result.messages]);
      setQuestion("");
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }
  return <aside className="synthesis">
    <h2>多篇研读</h2>
    {items.length < 2 ? <p className="meta">至少收录两篇文章后，就能把它们放在一起对比提问。</p> : <>
      <p className="meta">从当前主题选 2–6 篇，核对各自的结论与依据。<span className="metric"> · {selected.length} 已选</span></p>
      <ul className="synthesis-sources">
        {items.map(item => <li key={item.id}>
          <label><input type="checkbox" checked={selected.includes(item.id)} disabled={busy || (selected.length === 6 && !selected.includes(item.id))}
            onChange={event => setSelected(event.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))} />{item.title}</label>
        </li>)}
      </ul>
    </>}
    {messages.length > 0 && <div className="study-history" aria-live="polite">
      {messages.map(message => <div className="study-turn" key={message.id}>
        <p className="meta">{message.role === "user" ? "我" : "研读答复"}</p>
        <StudyAnswer answer={message.content} citations={message.citations} onCitation={cite => onRead(cite.itemId)} />
      </div>)}
    </div>}
    {items.length >= 2 && <form className="study-form" onSubmit={ask}>
      <label htmlFor="synthesis-question">对比这些文章的方法或结论</label>
      <textarea id="synthesis-question" value={question} onChange={event => setQuestion(event.target.value)} maxLength={2000} rows={4} />
      <button className="button" disabled={busy || selected.length < 2 || !question.trim()}>{busy ? "对比中" : "对比研读"}</button>
    </form>}
  </aside>;
}

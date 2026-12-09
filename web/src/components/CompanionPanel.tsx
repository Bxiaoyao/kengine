import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { ItemDetail, StudyMessage } from "../types/api";
import { FlowDiagramSvg } from "./FlowDiagramSvg";
import { StudyAnswer } from "./StudyAnswer";

const tabs = [{ id: "ask", name: "批注追问" }, { id: "diagram", name: "结构图解" }, { id: "proof", name: "原文证据" }] as const;

export function CompanionPanel({ detail, activeAnnotation, onSelectAnnotation, focusQuote, onClearFocus, notify }: {
  detail: ItemDetail; activeAnnotation: string | null; onSelectAnnotation: (id: string) => void;
  focusQuote: string | null; onClearFocus: () => void; notify: (message: string) => void;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]["id"]>("ask");
  const [messages, setMessages] = useState<StudyMessage[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);
  const { item, raw_markdown } = detail;
  const active = item.annotations?.find(({ id }) => id === activeAnnotation);
  const quote = focusQuote || active?.quote;
  useEffect(() => {
    const controller = new AbortController();
    api.companionHistory(item.id, controller.signal).then((history) => setMessages(history.messages))
      .catch((error: Error) => { if (!controller.signal.aborted) notify(error.message); });
    return () => controller.abort();
  }, [item.id, notify]);
  useEffect(() => {
    if (focusQuote || activeAnnotation) setTab("ask");
    if (focusQuote) input.current?.focus({ preventScroll: true });
  }, [focusQuote, activeAnnotation]);

  async function ask(event: FormEvent) {
    event.preventDefault();
    if (!question.trim() || busy) return;
    setBusy(true);
    try {
      const canPin = quote && quote.length <= 1_500 && raw_markdown.includes(quote);
      const result = await api.askCompanion(item.id, {
        question: canPin || !quote ? question.trim() : ("关于这段原文 " + quote.slice(0, 600) + "\n" + question.trim()).slice(0, 2_000),
        quote: canPin ? quote : undefined,
      });
      setMessages((previous) => [...previous, ...result.messages]);
      setQuestion("");
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }
  return <aside className="companion">
    <h2>随身书童</h2>
    <div className="segmented reading-tabs" role="group" aria-label="随身书童功能">
      {tabs.map((entry) => <button key={entry.id} aria-pressed={tab === entry.id} onClick={() => setTab(entry.id)}>{entry.name}</button>)}
    </div>
    {tab === "diagram" && <FlowDiagramSvg item={item} />}
    {tab === "proof" && <div className="proof-list" id="reader-evidence">
      {item.evidence_quotes.map((entry, index) => <blockquote key={index}>{entry}</blockquote>)}
    </div>}
    {tab === "ask" && <>
      {!!item.annotations?.length && <div className="annotations">
        {item.annotations.map((annotation) => <button className="annotation-button" key={annotation.id}
          aria-pressed={activeAnnotation === annotation.id} onClick={() => onSelectAnnotation(annotation.id)}>{annotation.title}</button>)}
      </div>}
      {active && <div className="annotation-note">
        <blockquote>{active.quote}</blockquote>
        <p>{active.explain}</p><p className="tone-good">{active.action}</p>
      </div>}
      {focusQuote && <div className="selected-quote"><blockquote>{focusQuote}</blockquote><button className="quiet" onClick={onClearFocus}>清除选段</button></div>}
      {messages.length > 0 && <div className="study-history" aria-live="polite">
        {messages.map(message => <div className={"study-turn " + message.role} key={message.id}>
          <p className="meta">{message.role === "user" ? "我" : "书童"}</p>
          <StudyAnswer answer={message.content} citations={message.citations} onCitation={() => setTab("proof")} />
        </div>)}
      </div>}
      <form className="study-form" onSubmit={ask}>
        <label htmlFor="companion-question">就本文提一个问题</label>
        <textarea id="companion-question" ref={input} value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={2000} rows={3} />
        <button className="button" disabled={busy || !question.trim()}>{busy ? "研读中" : "问书童"}</button>
      </form>
    </>}
  </aside>;
}

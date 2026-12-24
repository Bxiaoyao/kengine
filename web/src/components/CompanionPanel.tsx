import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { ItemDetail, StudyMessage } from "../types/api";
import type { OutlineHeading } from "./ReaderOutline";
import { FlowDiagramSvg } from "./FlowDiagramSvg";
import { ReaderBrief } from "./ReaderBrief";
import { StudyAnswer } from "./StudyAnswer";

const tabs = [{ id: "brief", name: "要点" }, { id: "ask", name: "提问" }, { id: "proof", name: "出处" }, { id: "diagram", name: "评分" }] as const;
const presets = [
  { label: "给我一个反例", question: "请根据本文给出一个反例，并指出它限定了哪条判断。" },
  { label: "先给提示", question: "先不要给完整答案，只给一个最小提示，帮我自己想。" },
  { label: "检查我的解释", question: "请检查我刚才的理解，指出遗漏的条件，并给出对应原文。" },
] as const;
export type CompanionTab = (typeof tabs)[number]["id"];

export function CompanionPanel({ detail, tab, onTab, onClose, activeAnnotation, onSelectAnnotation, focusQuote, onClearFocus, notify, headings = [], activeHeading }: {
  detail: ItemDetail; tab: CompanionTab; onTab: (tab: CompanionTab) => void; onClose: () => void;
  activeAnnotation: string | null; onSelectAnnotation: (id: string) => void;
  focusQuote: string | null; onClearFocus: () => void; notify: (message: string) => void;
  headings?: OutlineHeading[]; activeHeading?: number;
}) {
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
    if (focusQuote) input.current?.focus({ preventScroll: true });
  }, [focusQuote, tab]);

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
    <div className="companion-head">
      <h2>随身书童</h2>
      <button className="quiet companion-close" onClick={onClose}>收起</button>
    </div>
    <div className="segmented reading-tabs" role="group" aria-label="随身书童功能">
      {tabs.map((entry) => <button key={entry.id} aria-pressed={tab === entry.id} onClick={() => onTab(entry.id)}>{entry.name}</button>)}
    </div>
    {tab === "brief" && <>
      <ReaderBrief item={item} />
      {headings.length > 0 && <section className="brief-block">
        <h3>正文目录</h3>
        <ol className="toc-list">{headings.map((heading, index) => <li key={index} className={heading.level === 3 ? "toc-sub" : undefined}>
          <button type="button" aria-current={activeHeading === index ? "location" : undefined}
            onClick={() => heading.element.scrollIntoView({ block: "start", behavior: "smooth" })}>{heading.text}</button>
        </li>)}</ol>
      </section>}
    </>}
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
      <div className="companion-presets" role="group" aria-label="提问方式">
        {presets.map((preset) => <button key={preset.label} className="quiet" type="button" disabled={busy}
          onClick={() => { setQuestion(preset.question); input.current?.focus({ preventScroll: true }); }}>{preset.label}</button>)}
      </div>
      {messages.length > 0 && <div className="study-history" aria-live="polite">
        {messages.map(message => <div className={"study-turn " + message.role} key={message.id}>
          <p className="meta">{message.role === "user" ? "我" : "助手"}</p>
          <StudyAnswer answer={message.content} citations={message.citations} onCitation={() => onTab("proof")} />
        </div>)}
      </div>}
      <form className="study-form" onSubmit={ask}>
        <label htmlFor="companion-question">看不懂的地方，直接问</label>
        <textarea id="companion-question" ref={input} value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={2000} rows={3}
          placeholder={messages.length ? "" : "例如：第 2 步为什么要先这样做？在我的项目里怎么用？"} />
        <button className="button" disabled={busy || !question.trim()}>{busy ? "正在回答" : "提问"}</button>
      </form>
    </>}
  </aside>;
}

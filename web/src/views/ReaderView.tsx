import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { CompanionPanel } from "../components/CompanionPanel";
import { Dialog } from "../components/Dialog";
import { FormActions, FormField } from "../components/FormField";
import { InteractiveExhibit } from "../components/InteractiveExhibit";
import { MarkdownReader } from "../components/MarkdownReader";
import type { ComprehensionQuiz, ItemDetail } from "../types/api";
import { dateLabel, itemTypes } from "./IssueView";

const noAnnotations = [] as const;
function publicLink(source: string): string | undefined {
  try {
    const url = new URL(source);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
  } catch { /* Local clips have no website to open. */ }
  return undefined;
}

function Quiz({ quiz }: { quiz: ComprehensionQuiz }) {
  const [answer, setAnswer] = useState<string | null>(null);
  const selected = quiz.options.find(({ id }) => id === answer);
  return <section className="reader-section quiz">
    <p className="section-label">实战场景判断</p>
    <h2>{quiz.prompt}</h2>
    <div role="group" aria-label="检验题选项">
      {quiz.options.map((option) => <button className="quiz-option" aria-pressed={selected?.id === option.id} key={option.id}
        onClick={() => setAnswer(option.id)}><span className="metric">{option.id}</span>{option.text}</button>)}
    </div>
    {selected && <p role="status" className={selected.id === quiz.correctId ? "tone-good" : "tone-risk"}>
      {selected.id === quiz.correctId ? "判断正确。 " : "再想一步。 "}{selected.feedback}
    </p>}
  </section>;
}

function ClaimForm({ detail, onCommit, notify }: {
  detail: ItemDetail; onCommit: (detail: ItemDetail) => void; notify: (message: string) => void;
}) {
  const [selection, setSelection] = useState(new Map<string, string>());
  const [busy, setBusy] = useState(false);
  const pending = detail.claims.filter((claim) => !claim.confirmed_by_user);
  const confirmed = detail.claims.filter((claim) => claim.confirmed_by_user);
  if (!pending.length && !confirmed.length) return null;
  async function commit(event: FormEvent) {
    event.preventDefault();
    const claims = [...selection].map(([id, text]) => ({ id, text: text.trim() }));
    if (!claims.length || claims.some(({ text }) => !text)) return;
    setBusy(true);
    try {
      const updated = await api.commitClaims(detail.item.id, { claims });
      onCommit({ ...detail, item: updated.item, claims: updated.claims });
      setSelection(new Map());
      notify("所选论断已入账，路线节点已点亮。");
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }
  return <form className="reader-section claim-form" onSubmit={commit}>
    <h2>核心论断</h2>
    {confirmed.length > 0 && <ul>{confirmed.map(claim => <li key={claim.id}><span className="tone-good">已入账</span> {claim.claim_text}</li>)}</ul>}
    {pending.length > 0 && <>
      <p className="meta">勾选你认可的论断，也可编辑后确认。</p>
      {pending.map(claim => <div className="claim-row" key={claim.id}>
        <label><input type="checkbox" checked={selection.has(claim.id)} onChange={(event) => {
          const next = new Map(selection);
          if (event.target.checked) next.set(claim.id, claim.claim_text); else next.delete(claim.id);
          setSelection(next);
        }} />{claim.claim_text}</label>
        {selection.has(claim.id) && <textarea rows={2} maxLength={2000} aria-label="编辑所选论断" value={selection.get(claim.id)}
          onChange={(event) => setSelection(new Map(selection).set(claim.id, event.target.value))} />}
      </div>)}
      <button className="button" disabled={busy || selection.size === 0 || [...selection.values()].some(text => !text.trim())}>确认入账</button>
    </>}
  </form>;
}

function HighlightDialog({ quote, onSave, onClose }: { quote: string; onSave: (note: string) => Promise<void>; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return <Dialog title="收入高亮笔记" onClose={onClose}>
    <blockquote className="highlight-preview">{quote}</blockquote>
    <form className="form-stack" onSubmit={async event => {
      event.preventDefault();
      const text = String(new FormData(event.currentTarget).get("note") ?? "").trim();
      setBusy(true);
      try { await onSave(text); onClose(); }
      catch (error) { setError((error as Error).message); }
      finally { setBusy(false); }
    }}>
      <FormField label="个人笔记（可选）"><textarea name="note" rows={4} maxLength={12000} /></FormField>
      {error && <p className="inline-error" role="alert">{error}</p>}
      <FormActions onCancel={onClose}><button className="button" disabled={busy}>保存高亮</button></FormActions>
    </form>
  </Dialog>;
}

export function ReaderView({ itemId, onBack, backLabel, onChanged, notify }: {
  itemId: string; onBack: (nodeId?: string) => void; backLabel: string; onChanged: () => void; notify: (message: string) => void;
}) {
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [failed, setFailed] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [highlightQuote, setHighlightQuote] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api.detail(itemId, controller.signal).then(setDetail)
      .catch((error: Error) => { if (!controller.signal.aborted) setFailed(error.message); });
    return () => controller.abort();
  }, [itemId]);
  if (failed) return <main className="page notice"><p>{failed}</p><button className="button" onClick={() => onBack()}>{backLabel}</button></main>;
  if (!detail) return <main className="page notice" role="status">正在打开完整正文</main>;
  const { item } = detail;
  const link = publicLink(item.source_url);
  function seek(id: string) {
    setActive(id);
    setFocus(null);
    const mark = [...document.querySelectorAll<HTMLElement>("mark[data-annotation]")].find(node => node.dataset.annotation === id);
    mark?.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  return <main className="page reader-layout">
    <article className="reader-article">
      <button className="quiet back-link" onClick={() => onBack(item.node_id)}><span aria-hidden="true">← </span>{backLabel}</button>
      <header className="reader-header">
        <p className="section-label">{itemTypes[item.item_type]}</p>
        <h1>{item.title}</h1>
        <p className="reader-deck">{item.one_line_summary}</p>
        <div className="reader-meta meta">
          {link && <a href={link} target="_blank" rel="noopener noreferrer">查看来源页面</a>}
          <span>{detail.published_at ? "发布 " + dateLabel(detail.published_at) : "发布日期未记录"}</span>
          <span>入库 {dateLabel(item.created_at)}</span>
          {item.is_read && <span className="tone-good">已入账</span>}
        </div>
      </header>
      <MarkdownReader markdown={detail.raw_markdown} title={item.title} sourceUrl={link} annotations={item.annotations ?? noAnnotations}
        activeAnnotation={active} onAnnotation={(id) => { setActive(id); setFocus(null); }} onHighlight={quote => setHighlightQuote(quote.slice(0, 15_000))}
        onAsk={quote => { setFocus(quote); setActive(null); }}
        exhibit={item.interactive_exhibit ? <InteractiveExhibit exhibit={item.interactive_exhibit} /> : undefined} />
      {item.quiz && <Quiz quiz={item.quiz} />}
      <ClaimForm detail={detail} onCommit={(updated) => { setDetail(updated); onChanged(); }} notify={notify} />
      <div className="reader-ratings" aria-label="评价文章">
        {([{ value: "useful", label: "有用" }, { value: "meh", label: "一般" }, { value: "trash", label: "无用" }] as const).map(({ value, label }) =>
          <button key={value} className="quiet" aria-pressed={item.user_rating === value} onClick={async () => {
            try { const rating = await api.rateItem(itemId, { rating: value }); setDetail({ ...detail, item: rating.item }); onChanged(); }
            catch (error) { notify((error as Error).message); }
          }}>{label}</button>)}
      </div>
    </article>
    <CompanionPanel detail={detail} activeAnnotation={active} onSelectAnnotation={seek} focusQuote={focus}
      onClearFocus={() => setFocus(null)} notify={notify} />
    {highlightQuote && <HighlightDialog quote={highlightQuote} onClose={() => setHighlightQuote(null)} onSave={async note => {
      await api.addHighlight({ topicId: item.topic_id, itemId, quoteText: highlightQuote, noteText: note || undefined });
      notify("已收入我的高亮笔记。");
    }} />}
  </main>;
}

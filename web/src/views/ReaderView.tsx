import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { listBookmarks, toggleBookmark } from "../bookmarks";
import { CompanionPanel, type CompanionTab } from "../components/CompanionPanel";
import { Dialog } from "../components/Dialog";
import { FormActions, FormField } from "../components/FormField";
import { InteractiveExhibit } from "../components/InteractiveExhibit";
import { MarkdownReader } from "../components/MarkdownReader";
import { ReaderSummary } from "../components/ReaderBrief";
import { outlineOf, ReaderDock, readingMinutes, useReadingProgress, type OutlineHeading } from "../components/ReaderOutline";
import type { ComprehensionQuiz, ItemDetail } from "../types/api";
import { dateLabel, itemTypes } from "./IssueView";

const noAnnotations = [] as const;
const panelKey = "kengine.readerPanel";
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
  if (!pending.length && !confirmed.length && detail.item.is_read) return null;
  async function commit(event: FormEvent) {
    event.preventDefault();
    const claims = [...selection].map(([id, text]) => ({ id, text: text.trim() }));
    if (!claims.length || claims.some(({ text }) => !text)) return;
    setBusy(true);
    try {
      const updated = await api.commitClaims(detail.item.id, { claims });
      onCommit({ ...detail, item: updated.item, claims: updated.claims });
      setSelection(new Map());
      notify("已存入你的知识库，这篇文章标为已读。");
    } catch (error) { notify((error as Error).message); }
    finally { setBusy(false); }
  }
  return <form className="reader-section claim-form" onSubmit={commit}>
    <h2>读完了？存下关键结论</h2>
    {confirmed.length > 0 && <ul>{confirmed.map(claim => <li key={claim.id}><span className="tone-good">已存入</span> {claim.claim_text}</li>)}</ul>}
    {pending.length > 0 && <>
      <p className="meta">勾选你认同的结论，可以改成自己的话。存入后，之后找资料会跳过你已经知道的内容。</p>
      {pending.map(claim => <div className="claim-row" key={claim.id}>
        <label><input type="checkbox" checked={selection.has(claim.id)} onChange={(event) => {
          const next = new Map(selection);
          if (event.target.checked) next.set(claim.id, claim.claim_text); else next.delete(claim.id);
          setSelection(next);
        }} />{claim.claim_text}</label>
        {selection.has(claim.id) && <textarea rows={2} maxLength={2000} aria-label="编辑所选结论" value={selection.get(claim.id)}
          onChange={(event) => setSelection(new Map(selection).set(claim.id, event.target.value))} />}
      </div>)}
      <button className="button" disabled={busy || selection.size === 0 || [...selection.values()].some(text => !text.trim())}>存入并标为已读</button>
    </>}
    {!detail.item.is_read && <p className="actions">
      <button className="button secondary" type="button" disabled={busy} onClick={async () => {
        setBusy(true);
        try {
          const updated = await api.markRead(detail.item.id);
          onCommit({ ...detail, item: updated.item });
          notify("已标为已读。没有采纳的论断不会进入知识库。");
        } catch (error) { notify((error as Error).message); }
        finally { setBusy(false); }
      }}>仅标已读</button>
    </p>}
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

export function ReaderView({ itemId, onBack, backLabel, onReturnSearch, onAttach, onChanged, notify }: {
  itemId: string; onBack: (nodeId?: string) => void; backLabel: string; onReturnSearch?: () => void;
  onAttach?: () => void; onChanged: () => void; notify: (message: string) => void;
}) {
  const [detail, setDetail] = useState<ItemDetail | null>(null);
  const [failed, setFailed] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [focus, setFocus] = useState<string | null>(null);
  const [highlightQuote, setHighlightQuote] = useState<string | null>(null);
  const [panelOpen, setPanelOpenState] = useState(() => localStorage.getItem(panelKey) !== "closed");
  const [tab, setTab] = useState<CompanionTab>("brief");
  const [prose, setProse] = useState<{ body: HTMLElement } | null>(null);
  const [draft, setDraft] = useState("");
  const [progressReady, setProgressReady] = useState(false);
  const [bookmarks, setBookmarks] = useState(listBookmarks);
  const outline = useMemo(() => prose
    ? { headings: outlineOf(prose.body), minutes: readingMinutes(prose.body.textContent ?? "") }
    : { headings: [] as OutlineHeading[], minutes: 1 }, [prose]);
  const reading = useReadingProgress(prose?.body ?? null, outline.headings);
  function setPanelOpen(open: boolean) {
    setPanelOpenState(open);
    localStorage.setItem(panelKey, open ? "open" : "closed");
  }
  useEffect(() => {
    const controller = new AbortController();
    api.detail(itemId, controller.signal).then(setDetail)
      .catch((error: Error) => { if (!controller.signal.aborted) setFailed(error.message); });
    return () => controller.abort();
  }, [itemId]);
  useEffect(() => {
    if (!prose) return;
    const controller = new AbortController();
    api.readingProgress(itemId, controller.signal).then(({ progress }) => {
      if (controller.signal.aborted) return;
      if (progress?.draft) setDraft(progress.draft);
      const heading = progress?.heading
        ? [...prose.body.querySelectorAll<HTMLElement>("h1, h2, h3")].find((node) => node.textContent?.trim() === progress.heading)
        : undefined;
      if (heading) heading.scrollIntoView({ block: "start" });
      else if (progress?.scroll_ratio) window.scrollTo({ top: progress.scroll_ratio * document.body.scrollHeight });
      setProgressReady(true);
    }).catch(() => { if (!controller.signal.aborted) setProgressReady(true); });
    return () => controller.abort();
  }, [itemId, prose]);
  useEffect(() => {
    if (!prose || !progressReady) return;
    const save = () => {
      const heading = outline.headings[reading.active]?.text ?? null;
      void api.saveReadingProgress(itemId, { heading, scrollRatio: reading.progress, draft }).catch(() => {});
    };
    const timer = window.setTimeout(save, 800);
    return () => window.clearTimeout(timer);
  }, [draft, itemId, outline.headings, progressReady, prose, reading.active, reading.progress]);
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
  function showPanel(next: CompanionTab) {
    setPanelOpen(true);
    setTab(next);
    if (window.matchMedia("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => document.querySelector(".companion")?.scrollIntoView({ block: "start", behavior: "smooth" }));
    }
  }
  const canFinish = detail.claims.some(claim => !claim.confirmed_by_user);
  const marked = bookmarks.includes(item.id);
  async function markRead() {
    try {
      const updated = await api.markRead(item.id);
      setDetail(current => current ? { ...current, item: updated.item } : current);
      onChanged();
      notify("已标为已读。没有采纳的论断不会进入知识库。");
    } catch (error) { notify((error as Error).message); }
  }
  return <main className="page reader-page">
    <header className="page-head reader-page-head">
      <div className="page-head-title">
        <button className="quiet back-link" onClick={() => onBack(item.node_id)}><span aria-hidden="true">← </span>{backLabel}</button>
        {onReturnSearch && <button className="text-link" onClick={onReturnSearch}>回到搜索结果</button>}
      </div>
      <div className="actions">
        {item.adopted && <span className="tag">已采纳</span>}
        {item.is_read
          ? <span className="tag">已读</span>
          : <button className="button secondary" type="button" onClick={() => void markRead()}>标为已读</button>}
        <button className={"quiet" + (marked ? " on" : "")} type="button" aria-pressed={marked}
          onClick={() => setBookmarks(toggleBookmark(item.id))}>{marked ? "取消收藏" : "收藏"}</button>
        {onAttach && <button className="button secondary" type="button" onClick={onAttach}>加入路线</button>}
      </div>
    </header>
    <div className={"reader-layout" + (panelOpen ? "" : " panel-closed")}>
      <article className="paper reader-article">
        <header className="reader-header">
          <p className="reader-meta meta">
            <span className="tag">{itemTypes[item.item_type]}</span>
            <span>约 {outline.minutes} 分钟</span>
            {link && <a href={link} target="_blank" rel="noopener noreferrer">来源：{new URL(link).hostname.replace(/^www\./u, "")}</a>}
            <span>{detail.published_at ? "发布 " + dateLabel(detail.published_at) : "发布日期未记录"}</span>
            <span>入库 {dateLabel(item.created_at)}</span>
          </p>
          <h1>{item.title}</h1>
          <p className="reader-deck">{item.one_line_summary}</p>
        </header>
        <ReaderSummary item={item} onMore={() => showPanel("brief")} />
        <div className="reader-select-bar">
          <span className="meta">选中正文可高亮或追问</span>
          <div className="actions">
            <button className="text-link" type="button" onClick={() => notify("先选中一段正文，再记高亮。")}>记高亮</button>
            <button className="text-link" type="button" onClick={() => showPanel("ask")}>问书童</button>
          </div>
        </div>
        <MarkdownReader markdown={detail.raw_markdown} title={item.title} sourceUrl={link} annotations={item.annotations ?? noAnnotations}
          activeAnnotation={active} onAnnotation={(id) => { setActive(id); setFocus(null); showPanel("ask"); }}
          onHighlight={quote => setHighlightQuote(quote.slice(0, 15_000))}
          onAsk={quote => { setFocus(quote); setActive(null); showPanel("ask"); }} onRendered={body => setProse({ body })}
          exhibit={item.interactive_exhibit ? <InteractiveExhibit exhibit={item.interactive_exhibit} /> : undefined} />
        {item.quiz && <Quiz quiz={item.quiz} />}
        <div id="reader-finish">
          <ClaimForm detail={detail} onCommit={(updated) => { setDetail(updated); onChanged(); }} notify={notify} />
        </div>
        <section className="reader-section">
          <h2>阅读草稿</h2>
          <p className="meta">离开后再打开，会回到上次的位置。草稿不会写入已确认论断。</p>
          <textarea rows={4} maxLength={12000} value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="记下疑问或下一步" />
          <div className="actions">
            <button className="button secondary" type="button" onClick={async () => {
              const question = (draft.trim() || `阅读《${item.title}》时还有疑问`).slice(0, 3000);
              try {
                await api.askQuestion({ question, topicIds: [item.topic_id], save: true });
                notify("已留在复盘的待解问题。");
              } catch (error) { notify((error as Error).message); }
            }}>保留疑问</button>
            <button className="quiet" type="button" onClick={() => onBack(item.node_id)}>稍后再看</button>
          </div>
        </section>
        <div className="reader-ratings" aria-label="评价文章">
          <b>这篇资料对你有用吗？</b>
          {([{ value: "useful", label: "有用" }, { value: "meh", label: "一般" }, { value: "trash", label: "无用" }] as const).map(({ value, label }) =>
            <button key={value} className="choice" aria-pressed={item.user_rating === value} onClick={async () => {
              try { const rating = await api.rateItem(itemId, { rating: value }); setDetail({ ...detail, item: rating.item }); onChanged(); }
              catch (error) { notify((error as Error).message); }
            }}>{label}</button>)}
        </div>
      </article>
      {panelOpen
        ? <CompanionPanel detail={detail} tab={tab} onTab={setTab} onClose={() => setPanelOpen(false)} activeAnnotation={active}
          onSelectAnnotation={seek} focusQuote={focus} onClearFocus={() => setFocus(null)} notify={notify}
          headings={outline.headings} activeHeading={reading.active} />
        : <div className="companion-rail"><button className="button secondary" onClick={() => showPanel(tab)}>阅读助手</button></div>}
    </div>
    <ReaderDock headings={outline.headings} active={reading.active} progress={reading.progress} minutes={outline.minutes}
      visible={reading.scrolled} isRead={!!item.is_read} canFinish={canFinish}
      onFinish={() => document.getElementById("reader-finish")?.scrollIntoView({ block: "start", behavior: "smooth" })}
      onMarkRead={item.is_read ? undefined : () => void markRead()} />
    {highlightQuote && <HighlightDialog quote={highlightQuote} onClose={() => setHighlightQuote(null)} onSave={async note => {
      await api.addHighlight({ topicId: item.topic_id, itemId, quoteText: highlightQuote, noteText: note || undefined });
      notify("已收入我的高亮笔记。");
    }} />}
  </main>;
}

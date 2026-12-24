import { useEffect, useState } from "react";
import { api } from "../api/client";
import { DuePractice } from "../components/DuePractice";
import { SynthesisPanel } from "../components/SynthesisPanel";
import type { ReviewItem, ReviewSnapshot, TodayDiscovery, UserHighlight } from "../types/api";
import { MapSynthesisView } from "./MapSynthesisView";

const tabs = ["复习计划", "知识图谱", "高亮笔记", "待解问题"] as const;

function ReviewList({ title, items, onRead }: {
  title: string; items: ReviewItem[]; onRead: (topicId: string, itemId: string) => void;
}) {
  return <section className="discover-card">
    <p className="section-label">{title}</p>
    {items.length ? <ul className="discover-sources">
      {items.map((item, index) => <li key={`${item.title}-${index}`}>
        <strong>{item.title}</strong>
        <p>{item.text}</p>
        {item.sources.map((source) => <p className="meta" key={`${source.title}-${source.locator ?? ""}`}>
          {source.item_id && source.topic_id
            ? <button className="text-link" onClick={() => onRead(source.topic_id!, source.item_id!)}>{source.title}</button>
            : source.url ? <a href={source.url} target="_blank" rel="noopener noreferrer">{source.title}</a>
            : source.title}
          {source.locator ? ` · ${source.locator}` : ""}
        </p>)}
      </li>)}
    </ul> : <p className="meta">暂无。</p>}
  </section>;
}

export function ReviewView({ topicId, topicName, refreshKey, onOpenMap, onOpenNode, onRead, onSearch, onDiscover, onChanged, notify }: {
  topicId: string; topicName?: string; refreshKey: number; onOpenMap: () => void; onOpenNode: (nodeId: string) => void;
  onRead: (topicId: string, itemId: string) => void; onSearch: (query?: string) => void; onDiscover: () => void;
  onChanged?: () => void; notify: (message: string) => void;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>("复习计划");
  const [review, setReview] = useState<ReviewSnapshot | null>(null);
  const [today, setToday] = useState<TodayDiscovery | null>(null);
  const [highlights, setHighlights] = useState<UserHighlight[]>([]);
  const [questions, setQuestions] = useState<Array<{ id: string; question: string; status: string }>>([]);
  const [failed, setFailed] = useState("");
  const [items, setItems] = useState<Array<{ id: string; title: string }>>([]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      api.review(controller.signal),
      api.todayDiscovery(controller.signal),
      api.questions(controller.signal),
      topicId ? api.highlights(topicId, controller.signal) : Promise.resolve({ highlights: [] as UserHighlight[] }),
      topicId ? api.issue(topicId, controller.signal) : Promise.resolve({ items: [] as Array<{ id: string; title: string }> }),
    ]).then(([snapshot, discovery, saved, notes, issue]) => {
      if (controller.signal.aborted) return;
      setReview(snapshot);
      setToday(discovery);
      setQuestions(saved.questions.filter((item, index, list) => item.status !== "answered"
        && list.findIndex((other) => other.question === item.question && other.status !== "answered") === index));
      setHighlights(notes.highlights);
      setItems(issue.items.map((item) => ({ id: item.id, title: item.title })));
    }).catch((error: Error) => {
      if (!controller.signal.aborted) setFailed(error.message);
    });
    return () => controller.abort();
  }, [topicId, refreshKey]);

  async function exportMarkdown() {
    try {
      const markdown = await api.reviewExport();
      const blob = new Blob([markdown], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "kengine-review.md";
      link.click();
      URL.revokeObjectURL(url);
      notify("已导出学习记录。");
    } catch (error) { notify((error as Error).message); }
  }

  if (failed) return <main className="page notice"><p>{failed}</p></main>;
  if (!review || !today) return <main className="page notice" role="status">正在打开复盘</main>;

  const due = [...(today.due_recalls ?? []).map((item) => ({ id: item.discovery.id, title: item.prompt, meta: "次日回忆" })),
    ...today.due_retests.map((item) => ({ id: item.discovery.id, title: item.discovery.retest.prompt, meta: "七天后的换题" }))];

  const left = tab === "复习计划" ? <>
      <div className="section-title"><h2>我的复习计划</h2><span className="tag orange">到期 {due.length} 项</span></div>
      <p>合上资料，换个场景再试一次。自评结果和路线进度分别记录。</p>
      {!due.length && <p className="meta">今天没有到期练习。</p>}
      <DuePractice today={today} onToday={(next) => { setToday(next); onChanged?.(); }} notify={notify} />
      <ReviewList title="我现在能解释什么" items={review.can_explain} onRead={onRead} />
      <ReviewList title="做出过什么" items={review.made} onRead={onRead} />
      <ReviewList title="还卡在哪里" items={review.stuck} onRead={onRead} />
      {review.stuck.some((item) => item.text.includes("短任务")) && <button className="text-link" onClick={onDiscover}>回到今日发现，继续未完成的短任务</button>}
    </>
    : tab === "知识图谱" ? (topicId
      ? <MapSynthesisView embedded topicId={topicId} onRead={(itemId) => onRead(topicId, itemId)} onOpenNode={onOpenNode} onReview={() => setTab("复习计划")} notify={notify} />
      : <><p>先建立一个主题，再查看知识图谱。</p><button className="button secondary" onClick={onOpenMap}>打开知识图谱</button></>)
    : tab === "高亮笔记" ? <>
      <h2>我的高亮笔记</h2>
      {highlights.length ? highlights.map((highlight) => <article key={highlight.id} className="highlight-list">
        <blockquote>{highlight.quote_text}</blockquote>
        {highlight.note_text && <p>{highlight.note_text}</p>}
        <button className="text-link" onClick={() => onRead(topicId, highlight.item_id)}>打开原文</button>
      </article>) : <p className="meta">在精读页选一段原文，就能保存到这里。</p>}
    </>
    : <>
      <h2>待解问题</h2>
      {questions.length ? questions.map((item) => <div className="line-row" key={item.id}>
        <button className="text-link" onClick={() => onSearch(item.question)}>{item.question}</button>
        <button className="quiet" onClick={async () => {
          try {
            await api.resolveQuestion(item.id);
            setQuestions((current) => current.filter((question) => question.id !== item.id));
            notify("已移出待解列表。");
          } catch (error) { notify((error as Error).message); }
        }}>已解决</button>
      </div>) : <p className="meta">搜索没有找到依据时，可以把问题留在这里。</p>}
      <button className="text-link" onClick={() => onSearch()}>搜索或提问</button>
    </>;

  return <main className="page review-page">
    <header className="page-head">
      <div className="page-head-title">
        <h1>复盘</h1>
        {topicName && <span className="today-date">{topicName}</span>}
      </div>
      <button className="text-link" onClick={() => void exportMarkdown()}>导出笔记</button>
    </header>
    <div className="tabs" role="tablist" aria-label="复盘内容">
      {tabs.map((item) => <button key={item} role="tab" aria-selected={tab === item} className={tab === item ? "sel" : ""}
        onClick={() => setTab(item)}>{item}</button>)}
    </div>
    <div className="split">
      <div className="paper stack-gap">{left}</div>
      {topicId
        ? <SynthesisPanel topicId={topicId} items={items} onRead={(itemId) => onRead(topicId, itemId)} notify={notify} />
        : <aside className="synthesis"><h2>多篇研读</h2><p className="meta">先建立一个主题，再把资料放在一起对比。</p></aside>}
    </div>
  </main>;
}

import { useMemo, useState } from "react";
import { listBookmarks, toggleBookmark } from "../bookmarks";
import type { IssueData, Item } from "../types/api";

export const itemTypes: Record<Item["item_type"], string> = { TUTORIAL: "进阶教程", BLOG: "深度观点", CASE_STUDY: "实战案例" };
export function dateLabel(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", dateStyle: "medium" }).format(date) : value;
}
export function costLabel(value: number | null): string {
  return value === null ? "费用未知" : "¥" + value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 6 });
}
export function dateTimeLabel(value: string): string {
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai", dateStyle: "short", timeStyle: "medium",
  }).format(date) : value;
}

const shelves = ["本期精选", "未读", "全部收藏", "已采纳"] as const;

export function IssueView({ issue, onRead, onClip, onRoadmap, onAudit }: {
  issue: IssueData; onRead: (id: string) => void; onClip: () => void;
  onRoadmap: () => void; onAudit: (runId: string) => void;
}) {
  const [shelf, setShelf] = useState<(typeof shelves)[number]>("本期精选");
  const [bookmarks, setBookmarks] = useState(listBookmarks);
  const list = useMemo(() => {
    if (shelf === "未读") return issue.items.filter((item) => !item.is_read);
    if (shelf === "全部收藏") return issue.items.filter((item) => bookmarks.includes(item.id));
    if (shelf === "已采纳") return issue.items.filter((item) => item.adopted);
    return issue.items;
  }, [bookmarks, issue.items, shelf]);
  const [cover, ...articles] = list;
  const { latestRun } = issue;
  return <main className="issue page">
    <header className="page-head">
      <div className="page-head-title">
        <h1>资料库</h1>
        <span className="today-date"><i className="topic-dot" aria-hidden="true" />{issue.topic.name}</span>
      </div>
      <div className="actions">
        <button className="text-link" onClick={onRoadmap}>学习路线</button>
        <button className="button secondary" onClick={() => latestRun ? onAudit(latestRun.id) : onClip()}>增量巡检</button>
      </div>
    </header>
    <div className="shelf-bar">
      <div className="tabs" role="tablist" aria-label="资料筛选">
        {shelves.map((item) => <button key={item} role="tab" aria-selected={shelf === item} className={shelf === item ? "sel" : ""}
          onClick={() => setShelf(item)}>{item}</button>)}
      </div>
      <span className="meta">共 {list.length} 篇</span>
    </div>
    {cover ? <>
      <article className="shelf-head">
        <div>
          <div className="cover-meta"><span className="tag">推荐精读</span><span className="meta">{itemTypes[cover.item_type]} · {dateLabel(cover.created_at)}</span></div>
          <h2><button className="article-title" onClick={() => onRead(cover.id)}>{cover.title}</button></h2>
          <p className="cover-deck">{cover.one_line_summary}</p>
          <div className="actions">
            <button className="button" onClick={() => onRead(cover.id)}>打开完整正文</button>
            <button className="quiet" onClick={() => setBookmarks(toggleBookmark(cover.id))}>{bookmarks.includes(cover.id) ? "取消收藏" : "收藏"}</button>
          </div>
        </div>
        <aside>
          <h3>相比已知新增</h3>
          <p>{cover.knowledge_delta}</p>
          {cover.evidence_quotes[0] && <blockquote>{cover.evidence_quotes[0]}</blockquote>}
        </aside>
      </article>
      {articles.length > 0 && <section className="paper issue-secondary" aria-labelledby="secondary">
        <h2 id="secondary">其他资料</h2>
        <div className="list">{articles.map((item) => <article className="line-row" key={item.id}>
          <div>
            <p className="meta">{itemTypes[item.item_type]} · {item.is_read ? "已读" : "未读"}{item.adopted ? " · 已采纳" : ""}{bookmarks.includes(item.id) ? " · 已收藏" : ""}</p>
            <h3><button className="article-title" onClick={() => onRead(item.id)}>{item.title}</button></h3>
            <p>{item.one_line_summary}</p>
          </div>
          <div className="actions">
            <button className="quiet" onClick={() => setBookmarks(toggleBookmark(item.id))}>{bookmarks.includes(item.id) ? "取消收藏" : "收藏"}</button>
            <button className="quiet" onClick={() => onRead(item.id)} aria-label={`打开精读 ${item.title}`}>›</button>
          </div>
        </article>)}</div>
      </section>}
    </> : <section className="paper empty-issue">
      <h2>{shelf === "全部收藏" ? "还没有收藏" : "这里还没有文章"}</h2>
      <p>{shelf === "全部收藏" ? "在资料库或精读页点收藏，就会出现在这里。" : "试试回到本期精选，或导入一篇资料。"}</p>
      <button className="button secondary" onClick={() => shelf === "本期精选" ? onClip() : setShelf("本期精选")}>{shelf === "本期精选" ? "导入第一篇资料" : "回到本期精选"}</button>
    </section>}
    {latestRun && <footer className="issue-ledger">
      <span>最近一轮 · {dateLabel(latestRun.created_at)}</span>
      <span className="metric">读了 {latestRun.total_fetched ?? 0} 篇 · 过滤 {issue.rejected} 篇 · 收录 {issue.runItems.length} 篇</span>
      <span className="metric">{latestRun.duration_ms === null ? "耗时未知" : (latestRun.duration_ms / 1000).toFixed(2) + " 秒"}</span>
      <span className="metric">{costLabel(latestRun.estimated_cost_cny)}</span>
      <button className="quiet" onClick={() => onAudit(latestRun.id)}>查看筛选详情</button>
    </footer>}
  </main>;
}

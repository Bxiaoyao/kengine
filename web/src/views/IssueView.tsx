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

export function IssueView({ issue, onRead, onClip, onRoadmap, onAudit }: {
  issue: IssueData; onRead: (id: string) => void; onClip: () => void;
  onRoadmap: () => void; onAudit: (runId: string) => void;
}) {
  const [cover, ...articles] = issue.items;
  const { latestRun } = issue;
  return <main className="issue page">
    <section className="issue-heading">
      <div>
        <p className="section-label">资料库 · {issue.items.length} 篇</p>
        <h1>{issue.topic.name}</h1>
      </div>
      <button className="button secondary" onClick={onRoadmap}>查看学习路线</button>
    </section>
    {cover ? <>
      <article className="cover-essay">
        <div className="cover-main">
          <div className="cover-meta"><span className="section-label">推荐精读</span><span className="meta">{itemTypes[cover.item_type]} · {dateLabel(cover.created_at)}</span></div>
          <h2><button className="article-title" onClick={() => onRead(cover.id)}>{cover.title}</button></h2>
          <p className="cover-deck">{cover.one_line_summary}</p>
          <div className="cover-delta"><span>相比已知新增</span><p>{cover.knowledge_delta}</p></div>
          <button className="button" onClick={() => onRead(cover.id)}>打开完整正文 <span aria-hidden="true">→</span></button>
        </div>
        <aside className="cover-evidence">
          {cover.evidence_quotes[0] && <><p className="section-label">正文摘录</p><blockquote>{cover.evidence_quotes[0]}</blockquote></>}
          <div className="cover-score"><span className="metric">{cover.scores.total.toFixed(1)}</span><span className="meta">综合评分 / 10</span></div>
        </aside>
      </article>
      {articles.length > 0 && <section className="issue-secondary" aria-labelledby="secondary">
        <h2 id="secondary">其他资料</h2>
        <div className="article-columns">{articles.map((item) => <article key={item.id}>
          <p className="meta">{itemTypes[item.item_type]} · {dateLabel(item.created_at)}{item.is_read ? " · 已读" : ""}</p>
          <h3><button className="article-title" onClick={() => onRead(item.id)}>{item.title}</button></h3>
          <p>{item.one_line_summary}</p>
        </article>)}</div>
      </section>}
    </> : <section className="empty-issue">
      <h2>这个学习方向还没有资料</h2>
      <p>在学习节点检索资料，或导入你已经找到的原文。</p>
      <button className="button secondary" onClick={onClip}>导入第一篇资料</button>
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

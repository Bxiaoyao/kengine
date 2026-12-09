import type { TopicEntry, View } from "../types/api";

type WorkspaceView = Exclude<View, "reader">;
const sections: readonly { view: WorkspaceView; label: string }[] = [
  { view: "roadmap", label: "学习路线" }, { view: "issue", label: "资料库" }, { view: "map", label: "知识图谱" },
];

export function TopBar({ topics, topicId, view, onTopic, onView, onNewTopic, onManageTopics, onClip, onAudit }: {
  topics: TopicEntry[]; topicId: string; view: WorkspaceView; onTopic: (id: string) => void; onView: (view: WorkspaceView) => void;
  onNewTopic: () => void; onManageTopics: () => void; onClip?: () => void; onAudit?: () => void;
}) {
  return <header className="masthead">
    <div className="masthead-inner">
      <button className="wordmark" onClick={() => onView("roadmap")} aria-label="Kengine 学习路线">
        <span className="wordmark-mark" aria-hidden="true">K</span> Kengine
      </button>
      <div className="topic-switch">
        {!!topics.length && <select aria-label="切换学习方向" value={topicId} onChange={(e) => onTopic(e.target.value)}>
          {topics.map(topic => <option key={topic.id} value={topic.id}>{topic.name}</option>)}
        </select>}
        <button className="quiet" onClick={onNewTopic}>新建主题</button>
        <button className="quiet" onClick={onManageTopics}>管理主题</button>
      </div>
      {topicId && <nav className="masthead-nav" aria-label="工作台">
        {sections.map(section => <button key={section.view} onClick={() => onView(section.view)}
          aria-current={view === section.view ? "page" : undefined}>{section.label}</button>)}
      </nav>}
      {(onClip || onAudit) && <div className="masthead-tools">
        {onAudit && <button className="quiet" onClick={onAudit}>雷达审计</button>}
        {onClip && <button className="button secondary" onClick={onClip}><span aria-hidden="true">＋ </span>导入资料</button>}
      </div>}
    </div>
  </header>;
}

import type { TopicEntry, View } from "../types/api";
import { TopicSwitcher } from "./TopicSwitcher";

type WorkspaceView = Exclude<View, "reader">;
const sections: readonly { view: WorkspaceView; label: string }[] = [
  { view: "roadmap", label: "学习路线" }, { view: "issue", label: "资料库" }, { view: "map", label: "复盘" },
];

export function TopBar({ topics, topicId, view, onTopic, onView, onNewTopic, onManageTopics, onClip }: {
  topics: TopicEntry[]; topicId: string; view: WorkspaceView; onTopic: (id: string) => void; onView: (view: WorkspaceView) => void;
  onNewTopic: () => void; onManageTopics: () => void; onClip?: () => void;
}) {
  return <header className="masthead">
    <div className="masthead-inner">
      <button className="wordmark" onClick={() => onView("roadmap")} aria-label="Kengine 学习路线">
        <span className="wordmark-mark" aria-hidden="true">K</span><span className="wordmark-text">Kengine</span>
      </button>
      <div className="topic-switch">
        {topics.length ? <TopicSwitcher topics={topics} topicId={topicId} onTopic={onTopic}
          onNewTopic={onNewTopic} onManageTopics={onManageTopics} />
          : <button className="quiet" onClick={onNewTopic}>新建主题</button>}
      </div>
      {topicId && <nav className="masthead-nav" aria-label="工作台">
        {sections.map(section => <button key={section.view} onClick={() => onView(section.view)}
          aria-current={view === section.view ? "page" : undefined}>{section.label}</button>)}
      </nav>}
      {onClip && <div className="masthead-tools">
        <button className="button secondary" onClick={onClip} aria-label="导入资料">
          <span aria-hidden="true">＋</span><span className="masthead-tool-label"> 导入资料</span>
        </button>
      </div>}
    </div>
  </header>;
}

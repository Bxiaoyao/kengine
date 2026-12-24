export function TopBar({ canClip, onMenu, onSearch, onAudit, onClip }: {
  canClip: boolean; onMenu: () => void; onSearch: () => void; onAudit: () => void; onClip: () => void;
}) {
  return <header className="work-bar">
    <div className="work-bar-inner">
      <button className="icon-btn rail-menu" aria-label="菜单" onClick={onMenu}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
      </button>
      <button className="quick-search" onClick={onSearch}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M11 5a6 6 0 1 1 0 12 6 6 0 0 1 0-12Zm5 11 4 4" /></svg>
        <span>搜索资料、概念或提问</span>
        <kbd>Ctrl K</kbd>
      </button>
      <div className="work-bar-tools">
        <button className="text-link" onClick={onAudit}>雷达审计</button>
        <i className="bar-divider" />
        <button className="button" disabled={!canClip} onClick={onClip}>导入资料</button>
      </div>
    </div>
  </header>;
}

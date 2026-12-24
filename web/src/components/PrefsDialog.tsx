import { useState } from "react";
import { Dialog } from "./Dialog";
import type { HomeStart } from "../home";

const options: Array<{ id: HomeStart; label: string }> = [
  { id: "discover", label: "今日发现" },
  { id: "roadmap", label: "学习路线" },
  { id: "issue", label: "资料库" },
  { id: "review", label: "复盘" },
];

export function PrefsDialog({ home, discoveryPages, serverDiscovery, onClose, onSave }: {
  home: HomeStart; discoveryPages: boolean; serverDiscovery: boolean; onClose: () => void;
  onSave: (next: HomeStart, discoveryPages: boolean) => void;
}) {
  const [start, setStart] = useState<HomeStart>(home);
  const [pages, setPages] = useState(discoveryPages);
  const startOptions = serverDiscovery && pages ? options : options.filter((option) => option.id !== "discover" && option.id !== "review");
  return <Dialog title="偏好设置" onClose={onClose}>
    <label className="form-field">打开时进入
      <select value={startOptions.some((option) => option.id === start) ? start : "roadmap"} onChange={(event) => setStart(event.target.value as HomeStart)}>
        {startOptions.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>
    <label className="form-field">
      <span><input type="checkbox" checked={serverDiscovery && pages} disabled={!serverDiscovery}
        onChange={(event) => setPages(event.target.checked)} /> 显示今日发现和复盘</span>
    </label>
    <p className="meta">{serverDiscovery
      ? "启动页在下次打开工作台时生效。指定主题或文章的链接仍会直接打开对应页面。关掉新页面后，原来的路线、资料库和精读仍可使用。"
      : "这台服务已停用今日发现和复盘。原来的路线、资料库和精读仍可使用。"}</p>
    <div className="form-actions">
      <button className="quiet" onClick={onClose}>取消</button>
      <button className="button" onClick={() => { onSave(startOptions.some((option) => option.id === start) ? start : "roadmap", serverDiscovery && pages); onClose(); }}>保存偏好</button>
    </div>
  </Dialog>;
}

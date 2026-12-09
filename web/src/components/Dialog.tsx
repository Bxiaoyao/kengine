import { useEffect, useId, useRef, type ReactNode } from "react";

export function Dialog({ title, description, onClose, children, drawer = false, wide = false }: {
  title: string; description?: string; onClose: () => void; children: ReactNode; drawer?: boolean; wide?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    element.showModal();
    return () => { element.close(); };
  }, []);
  const descriptionId = description ? label + "-description" : undefined;
  return <dialog ref={dialog} className={drawer ? "dialog drawer" : wide ? "dialog dialog-wide" : "dialog"} aria-labelledby={label} aria-describedby={descriptionId}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className="dialog-title">
      <div><h2 id={label}>{title}</h2>{description && <p id={descriptionId}>{description}</p>}</div>
      <button className="dialog-close" type="button" aria-label="关闭弹窗" title="关闭弹窗" onClick={onClose}>
        <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="m5.75 5.75 8.5 8.5m0-8.5-8.5 8.5" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" /></svg>
      </button>
    </header>
    {children}
  </dialog>;
}

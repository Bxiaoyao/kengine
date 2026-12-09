import { cloneElement, useId, type ReactElement, type ReactNode } from "react";

export function FormField({ label, hint, children }: {
  label: string; hint?: string; children: ReactElement<{ id?: string; "aria-describedby"?: string }>;
}) {
  const generated = useId();
  const id = children.props.id ?? generated;
  const hintId = id + "-hint";
  return <div className="form-field">
    <label htmlFor={id}>{label}</label>
    {cloneElement(children, {
      id,
      "aria-describedby": [children.props["aria-describedby"], hint ? hintId : undefined].filter(Boolean).join(" ") || undefined,
    })}
    {hint && <p className="field-hint" id={hintId}>{hint}</p>}
  </div>;
}

export function FormActions({ onCancel, children }: { onCancel: () => void; children: ReactNode }) {
  return <div className="form-actions">
    <button className="quiet" type="button" onClick={onCancel}>关闭</button>
    {children}
  </div>;
}

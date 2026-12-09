import { useState } from "react";
import type { InteractiveExhibit as ExhibitData } from "../types/api";

export function InteractiveExhibit({ exhibit }: { exhibit: ExhibitData }) {
  return <section className="exhibit" aria-label={exhibit.title}>
    <p className="section-label">{exhibit.eyebrow}</p>
    <h3>{exhibit.title}</h3>
    <ExhibitContent key={JSON.stringify(exhibit)} exhibit={exhibit} />
  </section>;
}

function ExhibitContent({ exhibit }: { exhibit: ExhibitData }) {
  const [mode, setMode] = useState(0);
  const [checks, setChecks] = useState(() => new Set(exhibit.kind === "checklist_simulator"
    ? exhibit.checks.filter(({ defaultChecked }) => defaultChecked).map(({ id }) => id) : []));
  if (exhibit.kind === "comparison_toggle") {
    const selected = exhibit.modes[mode];
    return <>
      <div className="segmented" aria-label="对照视角">
        {exhibit.modes.map((item, index) => <button key={item.id} aria-pressed={mode === index} onClick={() => setMode(index)}>{item.label}</button>)}
      </div>
      <pre>{selected.snippet}</pre>
      <p className={"tone-" + selected.tone}>{selected.verdict}</p>
    </>;
  }
  if (exhibit.kind === "checklist_simulator") {
    return <>
      <ul className="exhibit-checks">{exhibit.checks.map((check) => <li key={check.id}>
        <label><input type="checkbox" checked={checks.has(check.id)} onChange={(event) => {
          const next = new Set(checks);
          if (event.target.checked) next.add(check.id); else next.delete(check.id);
          setChecks(next);
        }} /> {check.label}</label>
        {!checks.has(check.id) && <p className="tone-risk">{check.riskHint}</p>}
      </li>)}</ul>
      {checks.size === exhibit.checks.length && <p className="tone-good" role="status">{exhibit.passMessage}</p>}
    </>;
  }
  return <>
    {exhibit.rows.map((row) => <div className="metric-exhibit" key={row.metric}>
      <h4>{row.metric}</h4>
      {[{ text: row.beforeLabel, value: row.beforePct }, { text: row.afterLabel, value: row.afterPct }].map(({ text, value }, index) =>
        <div key={index}><span>{text}</span><progress value={value} max={100} aria-label={text} /><span className="metric">{value}%</span></div>)}
    </div>)}
    <p>{exhibit.takeaway}</p>
  </>;
}

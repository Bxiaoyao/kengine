import type { ReactNode } from "react";
import type { Item } from "../types/api";

function BriefList({ title, children }: { title: string; children: ReactNode }) {
  return <section className="brief-block"><h3>{title}</h3>{children}</section>;
}

function TutorialBrief({ payload }: { payload: Extract<Item, { item_type: "TUTORIAL" }>["payload"] }) {
  return <>
    {payload.core_concepts.length > 0 && <BriefList title="先弄懂这几个概念">
      <dl className="brief-concepts">{payload.core_concepts.map(({ term, plain_explanation }) => <div key={term}>
        <dt>{term}</dt><dd>{plain_explanation}</dd>
      </div>)}</dl>
    </BriefList>}
    <BriefList title="动手步骤">
      <ol className="brief-steps">{payload.actionable_steps.map(step => <li key={step.step_no}>
        <span>{step.action}</span>
        {step.pitfall_warning && <span className="brief-pitfall">注意：{step.pitfall_warning}</span>}
      </li>)}</ol>
    </BriefList>
    <div className="brief-task"><h3>读完后验证</h3><p>{payload.verification_task}</p></div>
  </>;
}

function BlogBrief({ payload }: { payload: Extract<Item, { item_type: "BLOG" }>["payload"] }) {
  return <>
    <BriefList title="核心观点"><p>{payload.core_thesis}</p></BriefList>
    {payload.counter_intuitive_points.length > 0 && <BriefList title="容易想错的地方">
      <ul className="brief-points">{payload.counter_intuitive_points.map(point => <li key={point}>{point}</li>)}</ul>
    </BriefList>}
    {payload.key_tradeoffs.length > 0 && <BriefList title="怎么取舍">
      <ul className="brief-points">{payload.key_tradeoffs.map(({ option_a, option_b, verdict }) => <li key={option_a + option_b}>
        <strong>{option_a}</strong> 还是 <strong>{option_b}</strong>：{verdict}
      </li>)}</ul>
    </BriefList>}
    {payload.applicable_scenarios.length > 0 && <BriefList title="适用场景">
      <ul className="brief-points">{payload.applicable_scenarios.map(scene => <li key={scene}>{scene}</li>)}</ul>
    </BriefList>}
    <div className="brief-task"><h3>局限与偏差</h3><p>{payload.limitations_or_bias}</p></div>
  </>;
}

function CaseBrief({ payload }: { payload: Extract<Item, { item_type: "CASE_STUDY" }>["payload"] }) {
  return <>
    <BriefList title="背景"><p>{payload.background_context}</p></BriefList>
    <BriefList title="量化结果">
      <ul className="brief-points">{payload.quantified_metrics.map(metric => <li key={metric}>{metric}</li>)}</ul>
    </BriefList>
    <BriefList title="做法">
      <ol className="brief-steps">{payload.workflow_steps.map(({ phase, detail, key_param }) => <li key={phase + detail}>
        <span><strong>{phase}</strong>：{detail}</span>
        {key_param && <span className="brief-pitfall">关键参数：{key_param}</span>}
      </li>)}</ol>
    </BriefList>
    <div className="brief-task"><h3>怎么用到自己身上</h3><p>{payload.adaptation_hint}</p></div>
  </>;
}

function briefFacts(item: Item): string[] {
  if (item.item_type === "TUTORIAL") return item.payload.prerequisites.length ? [`需要先会：${item.payload.prerequisites.join("、")}`] : [];
  if (item.item_type === "CASE_STUDY" && item.payload.tools_and_stack.length) return [`用到：${item.payload.tools_and_stack.join("、")}`];
  return [];
}

function keyLine(item: Item): { label: string; text: string } {
  if (item.item_type === "TUTORIAL") return { label: "读完后验证", text: item.payload.verification_task };
  if (item.item_type === "BLOG") return { label: "核心观点", text: item.payload.core_thesis };
  return { label: "怎么用到自己身上", text: item.payload.adaptation_hint };
}

export function ReaderSummary({ item, onMore }: { item: Item; onMore: () => void }) {
  const facts = briefFacts(item);
  const key = keyLine(item);
  return <section className="reader-summary" aria-label="本篇摘要">
    <p className="summary-delta"><span>相比已知新增</span>{item.knowledge_delta}</p>
    {key.text && <p className="summary-key"><span>{key.label}</span>{key.text}</p>}
    <div className="summary-foot">
      {facts.length > 0 && <span className="meta">{facts.join(" · ")}</span>}
      <button className="text-link" onClick={onMore}>查看完整要点</button>
    </div>
  </section>;
}

export function ReaderBrief({ item }: { item: Item }) {
  return <div className="reader-brief">
    {item.item_type === "TUTORIAL" ? <TutorialBrief payload={item.payload} />
      : item.item_type === "BLOG" ? <BlogBrief payload={item.payload} />
      : <CaseBrief payload={item.payload} />}
  </div>;
}

import { z } from "zod";
import type { CurriculumNode, RawDocumentAttempt, Topic } from "../db/index.js";
import type { ModelGateway } from "../models/index.js";
import { caseStudyDowngrade, extractionPrompt } from "../prompts/extraction.js";
import { knowledgeEnvelopeSchema, type ItemType, type KnowledgeEnvelope } from "../schemas/index.js";
import { truncateForModel } from "../search/index.js";
import { weightedScore, type Judgment } from "./judge.js";

type Path = (string | number)[];

const numberPattern = /(?<![a-z0-9.])(?:[$¥€£][\t ]*)?[-+−]?\d+(?:[.,]\d+)*(?:[\t ]*(?:[%‰]|(?:ms|s|sec(?:onds?)?|min(?:utes?)?|h|hours?|days?|fps|mb|gb|kb|kwh)\b|百分点|毫秒|秒|分钟|小时|天|年|个?月|倍|元|万元|亿元|万|亿|次|人|条|篇|个))?|(?:百分之[零〇一二两三四五六七八九十百点]+|[一二两三四五六七八九十百]+(?:万|亿|倍|成|百分点|毫秒|分钟|小时|元))/giu;
const resultTerms = /(?:实测|测得|测量|测试结果|记录|达到|减少|降低|下降|增加|上升|节省|提升|提到|升至|降至|转化率|点击率|完播率|互动率|通过率|曝光|日均|改版前|改版后|迭代前|迭代后|召回率|耗时|延迟|吞吐|流量|收入|阅读量|从.+?(?:到|至|提到|升至|降至)|→|\b(?:ctr|cvr|cpc|cpe|ces|pass@[k\d]+|pass\^[k\d]+|measured|recorded|observed|benchmark|yielded|achieved|latency|throughput|conversion|recall|precision|speedup|runtime|revenue|accuracy|dropped|increased|decreased|improved|p(?:50|95|99))\b|\bfrom\b.+\bto\b)/iu;
const hypotheticalTerms = /(?:目标|预计|预期|估算|计划|希望|有望|承诺|假设|理论上|轻松|稳赚|保底|保证|(?:可以?|能够?)(?:达到|实现|提升|下降|提高|获得)|\b(?:target|predict(?:ed)?|expect(?:ed)?|estimat(?:e|ed)|forecast|projected|hypothetical|theoretical|guarantee(?:d)?|promis(?:e|ed)|aim|hope|would|could|might)\b)/iu;

function readMarkdown(document: RawDocumentAttempt): string {
  const markdown = document.raw_markdown?.replace(/^\uFEFF/u, "").replace(/\u0000/gu, "").replace(/\r\n?/gu, "\n").trim();
  if (!markdown) throw new Error("抽取需要已获取的正文");
  return markdown;
}

function normalizeText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
}

function methodAnchor(text: string): string {
  return normalizeText(text).replace(/\b(?:a|an|the)\b/gu, "").replace(/[\p{P}\s]/gu, "");
}

const actionSegmenter = new Intl.Segmenter("zh", { granularity: "word" });
const actionConnectors = new Set(["the", "and", "then", "for", "with", "using", "之后", "然后", "进行", "需要", "用于"]);

function actionTerms(text: string): Set<string> {
  return new Set([...actionSegmenter.segment(normalizeText(text))]
    .filter(({ isWordLike, segment }) => isWordLike && segment.length >= 2 && /\p{L}/u.test(segment) && !actionConnectors.has(segment))
    .map(({ segment }) => segment));
}

/** Reject code comments / bare config labels that models sometimes copy as "steps". */
export function isNoiseTutorialAction(action: string): boolean {
  const text = action.normalize("NFKC").trim();
  if (!text) return true;
  if (/^(?:#|\/\/|\/\*+|\*+|<!--)/u.test(text)) return true;
  if (/^(?:load vars from csv|test cases|prompts?|providers?|assert(?:ions?)?|variables?|config(?:uration)?)\s*$/iu.test(text)) {
    return true;
  }
  // No verb-like token and looks like a heading/label only.
  if (text.length <= 40 && !/[\u4e00-\u9fff]/u.test(text)
    && !/\b(?:run|init|install|create|add|set|write|open|check|verify|export|compare|execute|build|start|stop|test|eval|view|configure|replace|submit)\b/iu.test(text)
    && /^[\w./:-]+(?:\s+[\w./:-]+){0,4}$/u.test(text)) {
    return true;
  }
  return false;
}

function numbersIn(text: string): string[] {
  return Array.from(normalizeText(text).matchAll(numberPattern), ([match]) => match.replace(/\s+/gu, ""));
}

function hasMatchingPercentage(label: string, value: number): boolean {
  const percentages = [...normalizeText(label).matchAll(/(?<![\p{N}.,+\-−])([0-9]+(?:\.[0-9]+)?)\s*%/gu)];
  return percentages.length === 1 && Number(percentages[0][1]) === value;
}

const payloadKeysByType: Record<ItemType, ReadonlySet<string>> = {
  TUTORIAL: new Set(["target_stage", "prerequisites", "estimated_read_mins", "core_concepts", "actionable_steps", "verification_task"]),
  BLOG: new Set(["core_thesis", "key_tradeoffs", "counter_intuitive_points", "applicable_scenarios", "limitations_or_bias"]),
  CASE_STUDY: new Set(["background_context", "tools_and_stack", "quantified_metrics", "workflow_steps", "mermaid_diagram", "adaptation_hint"]),
};

function sanitizeExtraction(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const record = { ...value } as Record<string, unknown>;
  const itemType = record.item_type;
  if (itemType !== "TUTORIAL" && itemType !== "BLOG" && itemType !== "CASE_STUDY") return record;
  if (record.payload && typeof record.payload === "object" && !Array.isArray(record.payload)) {
    const allowed = payloadKeysByType[itemType];
    record.payload = Object.fromEntries(
      Object.entries(record.payload as Record<string, unknown>).filter(([key]) => allowed.has(key)),
    );
  }
  return record;
}

function validateKnowledge(
  value: unknown, markdown: string, judgment: Judgment | undefined, mustDowngrade: boolean, sourceTitle?: string,
): KnowledgeEnvelope {
  value = sanitizeExtraction(value);
  if (sourceTitle && value && typeof value === "object" && !Array.isArray(value)) {
    const title = "title" in value ? value.title : undefined;
    if (title == null || (typeof title === "string" && ["", "未命名条目"].includes(title.trim()))) {
      value = { ...value, title: sourceTitle };
    }
  }
  const parsed = knowledgeEnvelopeSchema.safeParse(value);
  const issues: z.ZodIssue[] = [];
  function addIssue(path: Path, message: string): void {
    issues.push({ code: "custom", path, message });
  }

  if (!parsed.success) {
    issues.push(...parsed.error.issues);
    const isCase = typeof value === "object" && value !== null && "item_type" in value && value.item_type === "CASE_STUDY";
    if (isCase && issues.some(({ path }) => path.length === 2 && path[0] === "payload" &&
      (path[1] === "workflow_steps" || path[1] === "quantified_metrics"))) {
      addIssue(["item_type"], caseStudyDowngrade);
    }
    throw new z.ZodError(issues);
  }

  const card = {
    ...parsed.data,
    scores: judgment?.scores ?? { ...parsed.data.scores, total: weightedScore(parsed.data.scores) },
    knowledge_delta: judgment?.knowledgeDelta ?? parsed.data.knowledge_delta,
  };
  if (mustDowngrade && card.item_type !== "BLOG") {
    addIssue(["item_type"], caseStudyDowngrade);
    throw new z.ZodError(issues);
  }

  if (card.item_type === "TUTORIAL") {
    // A verbatim action is already evidence. Include it explicitly if the model omitted that citation.
    for (const { action } of card.payload.actionable_steps) {
      if (markdown.includes(action) && !card.evidence_quotes.some((quote) => quote.includes(action))) {
        card.evidence_quotes.push(action);
      }
    }
  }
  if (card.item_type === "CASE_STUDY") {
    for (const metric of card.payload.quantified_metrics) {
      if (markdown.includes(metric) && !card.evidence_quotes.some((quote) => quote.includes(metric))) {
        card.evidence_quotes.push(metric);
      }
    }
    for (const { detail } of card.payload.workflow_steps) {
      if (markdown.includes(detail) && !card.evidence_quotes.some((quote) => quote.includes(detail))) {
        card.evidence_quotes.push(detail);
      }
    }
  }

  const groundedQuotes = card.evidence_quotes.filter((quote, index) => {
    if (markdown.includes(quote)) return true;
    addIssue(["evidence_quotes", index], "引文必须逐字出现在完整正文中");
    return false;
  });
  const evidence = groundedQuotes.map((quote) => ({
    text: normalizeText(quote), method: methodAnchor(quote), numbers: numbersIn(quote),
  }));
  const evidenceNumbers = new Set(evidence.flatMap(({ numbers }) => numbers));
  const markdownLines = markdown.split(/\n/u).map((line) => line.trim()).filter(Boolean);

  function backfillNumberEvidence(missing: string[]): void {
    for (const number of missing) {
      if (evidenceNumbers.has(number)) continue;
      const line = markdownLines.find((entry) => numbersIn(entry).includes(number) && !hypotheticalTerms.test(normalizeText(entry)));
      if (!line || groundedQuotes.includes(line)) continue;
      groundedQuotes.push(line);
      const quote = { text: normalizeText(line), method: methodAnchor(line), numbers: numbersIn(line) };
      evidence.push(quote);
      for (const value of quote.numbers) evidenceNumbers.add(value);
      if (!card.evidence_quotes.includes(line)) card.evidence_quotes.push(line);
    }
  }

  function checkNumbers(value: unknown, path: Path): void {
    if (typeof value === "string") {
      const missing = [...new Set(numbersIn(value).filter((number) => !evidenceNumbers.has(number)))];
      if (missing.length) {
        backfillNumberEvidence(missing);
        const stillMissing = missing.filter((number) => !evidenceNumbers.has(number));
        if (stillMissing.length) addIssue(path, `数字 ${stillMissing.join("、")} 必须有逐字引文佐证`);
      }
    } else if (Array.isArray(value)) {
      value.forEach((entry, index) => checkNumbers(entry, [...path, index]));
    } else if (typeof value === "object" && value !== null) {
      Object.entries(value).forEach(([key, entry]) => checkNumbers(entry, [...path, key]));
    }
  }

  function supportsMethod(action: string, parameter?: string): boolean {
    const anchor = methodAnchor(action);
    const setting = parameter ? methodAnchor(parameter) : "";
    const expectedNumbers = numbersIn(`${action} ${parameter ?? ""}`);
    return anchor.length >= 4 && evidence.some((quote) => quote.method.includes(anchor)
      && (!setting || quote.method.includes(setting) || quote.text.includes(normalizeText(parameter!)))
      && expectedNumbers.every((number) => quote.numbers.includes(number)));
  }

  if (card.title !== sourceTitle) checkNumbers(card.title, ["title"]);
  checkNumbers(card.one_line_summary, ["one_line_summary"]);
  checkNumbers(card.knowledge_delta, ["knowledge_delta"]);
  checkNumbers(card.candidate_claims, ["candidate_claims"]);

  if (card.item_type === "CASE_STUDY") {
    const { workflow_steps, quantified_metrics, mermaid_diagram: _diagram, ...payload } = card.payload;
    checkNumbers(payload, ["payload"]);
    const supportedSteps: string[] = [];
    for (const [index, { phase, detail, key_param }] of workflow_steps.entries()) {
      checkNumbers(phase, ["payload", "workflow_steps", index, "phase"]);
      if (supportsMethod(detail, key_param)) {
        const anchor = methodAnchor(detail);
        if (!supportedSteps.some((previous) => previous.includes(anchor) || anchor.includes(previous))) supportedSteps.push(anchor);
      } else {
        addIssue(["payload", "workflow_steps", index], "步骤和参数必须由同一条逐字引文支持");
      }
    }
    const markdownNorm = normalizeText(markdown);
    const sentences = markdown.split(/(?:[。！？!?；;\n]+|\.(?=\s|$))/u).map(normalizeText);
    let supportedResults = 0;
    for (const [index, metric] of quantified_metrics.entries()) {
      const normalized = normalizeText(metric);
      const bare = normalized.replace(/[。！？!?；;.]$/u, "");
      const inSource = markdownNorm.includes(bare)
        || sentences.some((sentence) => sentence.includes(bare) && !hypotheticalTerms.test(sentence));
      const supported = numbersIn(metric).length > 0 && resultTerms.test(normalized) && !hypotheticalTerms.test(normalized)
        && evidence.some(({ text }) => text.includes(normalized) || normalized.includes(text))
        && inSource;
      if (supported) supportedResults++;
      else addIssue(["payload", "quantified_metrics", index], "需要逐字引文中的实际量化结果，不能使用目标、承诺或配置值");
    }
    if (supportedSteps.length < 3 || supportedResults === 0) addIssue(["item_type"], caseStudyDowngrade);
  } else if (card.item_type === "BLOG") {
    // 局限、适用场景与反直觉点常为综合表述，不对其中数字做硬核验；主张与取舍仍走证据数字门
    const {
      limitations_or_bias: _bias,
      applicable_scenarios: _scenarios,
      counter_intuitive_points: _counter,
      ...payload
    } = card.payload;
    checkNumbers(payload, ["payload"]);
  } else {
    checkNumbers(card.payload, ["payload"]);
    const quoteTerms = groundedQuotes.map(actionTerms);
    for (const [index, { step_no, action }] of card.payload.actionable_steps.entries()) {
      if (step_no !== index + 1) addIssue(["payload", "actionable_steps", index, "step_no"], "按执行顺序排列步骤并从 1 连续编号");
      const path = ["payload", "actionable_steps", index, "action"];
      if (isNoiseTutorialAction(action)) {
        addIssue(path, "操作须为人可读指令，不能是代码注释或配置标签");
        continue;
      }
      const terms = [...actionTerms(action)];
      const grounded = supportsMethod(action)
        || quoteTerms.some((quote) => terms.filter((term) => quote.has(term)).length >= 2);
      if (!grounded) {
        addIssue(path, "操作必须有引文支撑，请保留正文中可核对的工具、对象或产物名称，允许调整词序和表达");
      }
    }
  }

  for (const [index, annotation] of (card.annotations ?? []).entries()) {
    if (!markdown.includes(annotation.quote)) {
      addIssue(["annotations", index, "quote"], "批注引文必须逐字出现在完整正文中");
    }
    checkNumbers({ title: annotation.title, explain: annotation.explain, action: annotation.action }, ["annotations", index]);
  }

  const exhibit = card.interactive_exhibit;
  if (exhibit) {
    checkNumbers({ eyebrow: exhibit.eyebrow, title: exhibit.title }, ["interactive_exhibit"]);
    if (exhibit.kind === "comparison_toggle") {
      for (const [index, mode] of exhibit.modes.entries()) {
        if (!markdown.includes(mode.snippet)) {
          addIssue(["interactive_exhibit", "modes", index, "snippet"], "对比片段必须逐字出现在完整正文中");
        }
        checkNumbers({ label: mode.label, verdict: mode.verdict }, ["interactive_exhibit", "modes", index]);
      }
    } else if (exhibit.kind === "checklist_simulator") {
      const quoteTerms = groundedQuotes.map(actionTerms);
      for (const [index, check] of exhibit.checks.entries()) {
        const terms = [...actionTerms(check.label)];
        if (!supportsMethod(check.label) && !quoteTerms.some((quote) => terms.filter((term) => quote.has(term)).length >= 2)) {
          addIssue(["interactive_exhibit", "checks", index, "label"], "自检项须能由逐字引文支撑");
        }
        checkNumbers({ label: check.label, riskHint: check.riskHint }, ["interactive_exhibit", "checks", index]);
      }
      checkNumbers(exhibit.passMessage, ["interactive_exhibit", "passMessage"]);
    } else {
      const observationLines = markdown.split(/(?:[。！？!?；;\n]+|\.(?=\s|$))/u).map(normalizeText)
        .filter((sentence) => !hypotheticalTerms.test(sentence));
      for (const [index, row] of exhibit.rows.entries()) {
        const [metric, before, after] = [row.metric, row.beforeLabel, row.afterLabel].map(normalizeText);
        const containsComparison = (text: string) => text.includes(metric) && text.includes(before) && text.includes(after);
        if (before === after || !hasMatchingPercentage(before, row.beforePct) || !hasMatchingPercentage(after, row.afterPct)
          || !groundedQuotes.some((quote) => containsComparison(normalizeText(quote)))
          || !observationLines.some(containsComparison)) {
          addIssue(["interactive_exhibit", "rows", index], "前后百分比须与同一项实际观测的逐字引文一致");
        }
      }
      checkNumbers(exhibit.takeaway, ["interactive_exhibit", "takeaway"]);
    }
  }
  if (card.quiz) checkNumbers(card.quiz, ["quiz"]);

  if (issues.length) throw new z.ZodError(issues);
  return card;
}

export async function extractKnowledge(
  document: RawDocumentAttempt,
  context: { topic: Topic; node: CurriculumNode; judgment?: Judgment },
  models: ModelGateway,
): Promise<KnowledgeEnvelope> {
  const { topic, node, judgment } = context;
  const markdown = readMarkdown(document);
  let mustDowngrade = false;
  return models.completeJson({
    role: "extractor",
    stage: "stage4.extraction",
    system: extractionPrompt,
    maxTokens: 2_400,
    input: {
      topic_name: topic.name,
      domain_type: topic.domain_type,
      node: { stage: node.stage, title: node.title, deliverable: node.deliverable },
      judgment: judgment ? {
        item_type: judgment.itemType,
        limitation: judgment.limitation,
        scores: judgment.scores,
        knowledge_delta: judgment.knowledgeDelta,
      } : null,
      source: { title: document.title, published_at: document.published_at, markdown: truncateForModel(markdown) },
    },
    parse(value) {
      try {
        return validateKnowledge(value, markdown, judgment, mustDowngrade, document.title?.trim());
      } catch (error) {
        if (error instanceof z.ZodError && error.issues.some(({ message }) => message === caseStudyDowngrade)) {
          mustDowngrade = true;
        }
        throw error;
      }
    },
  });
}

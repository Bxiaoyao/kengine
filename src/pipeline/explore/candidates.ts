import type { KnowledgeItem, ManagedTopic } from "../../db/types.js";
import { discoverySchema, type Discovery, type DiscoveryKind } from "../../schemas/discovery.js";
import { trialDiscoveries } from "./catalog.js";

export interface CardCandidate extends Discovery {
  topic_id: string;
  topic_name: string;
  item_id: string;
  item_title: string;
}

function slug(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/gu, "").slice(0, 80) || "concept";
}

function publicUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

function grounded(text: string, quotes: readonly string[]): boolean {
  return quotes.some((quote) => quote.trim() && text.includes(quote.trim()));
}

function cardDiscovery(input: {
  item: KnowledgeItem;
  topic: ManagedTopic;
  kind: DiscoveryKind;
  concept: string;
  title: string;
  prompt: string;
  explanation: string;
  example: string;
  boundary: string;
}): CardCandidate | undefined {
  const quotes = input.item.evidence_quotes.map((quote) => quote.trim()).filter(Boolean);
  if (!quotes.length) return undefined;
  const explanation = grounded(input.explanation, quotes)
    ? input.explanation
    : `${input.explanation}\n\n原文依据：${quotes[0]}`;
  if (!grounded(explanation, quotes)) return undefined;
  const sourceUrl = publicUrl(input.item.source_url);
  const parsed = discoverySchema.safeParse({
    id: `card-${input.item.id}-${slug(input.concept)}`,
    version: 1,
    concept_key: slug(input.concept),
    aliases: [input.concept, input.item.title],
    kind: input.kind,
    title: input.title,
    prompt: input.prompt,
    why: `这张卡来自你的资料库「${input.topic.name}」，可以核对《${input.item.title}》。`,
    minutes: 4,
    explanation,
    example: input.example,
    boundary: input.boundary,
    sources: [{
      title: input.item.title,
      ...(sourceUrl ? { url: sourceUrl } : {}),
      locator: quotes[0]!.slice(0, 80),
      item_id: input.item.id,
      topic_id: input.topic.id,
    }],
    practice: {
      prompt: `合上《${input.item.title}》，用自己的话讲清这个问题，并指出原文依据。`,
      hint: "先找原文里能支撑判断的那一句，再补上适用条件。",
      criteria: ["能复述核心判断", "能指出原文依据或适用边界"],
    },
    retest: {
      prompt: `换一个你正在做的任务，这个问题会怎样改变你的下一步？请引用《${input.item.title}》里的依据。`,
      criteria: ["换到新情境后仍能说出判断。", "能指出依据或它不成立的条件。"],
    },
    demo_numbers: false,
    checked_by: "本地知识卡",
    checked_on: input.item.created_at.slice(0, 10),
  });
  if (!parsed.success) return undefined;
  return { ...parsed.data, topic_id: input.topic.id, topic_name: input.topic.name, item_id: input.item.id, item_title: input.item.title };
}

export function candidatesFromItem(item: KnowledgeItem, topic: ManagedTopic): CardCandidate[] {
  if (topic.archived_at) return [];
  const found: Array<CardCandidate | undefined> = [];
  if (item.item_type === "BLOG") {
    for (const point of item.payload.counter_intuitive_points) {
      found.push(cardDiscovery({
        item, topic, kind: "counterexample", concept: point,
        title: `如果换个条件，「${item.title}」还成立吗？`,
        prompt: `${point} 先判断这句话在什么情况下会失效，再决定要不要沿用原来的结论。`,
        explanation: `${item.knowledge_delta} ${point}`,
        example: item.payload.limitations_or_bias,
        boundary: item.payload.applicable_scenarios.join("；") || item.payload.limitations_or_bias,
      }));
    }
    if (!item.payload.counter_intuitive_points.length) {
      found.push(cardDiscovery({
        item, topic, kind: "gap", concept: item.payload.core_thesis,
        title: `「${item.title}」真正要核对的前提是什么？`,
        prompt: `读完《${item.title}》后，哪一个前提一旦不成立，原来的结论就不能直接用？`,
        explanation: `${item.payload.core_thesis} ${item.knowledge_delta}`,
        example: item.one_line_summary,
        boundary: item.payload.limitations_or_bias,
      }));
    }
  } else if (item.item_type === "TUTORIAL") {
    const pitfall = item.payload.actionable_steps.find((step) => step.pitfall_warning)?.pitfall_warning;
    const concept = item.payload.core_concepts[0]?.term ?? item.title;
    found.push(cardDiscovery({
      item, topic, kind: "gap", concept,
      title: pitfall ? `做「${item.title}」时最容易漏掉什么？` : `「${concept}」在什么情况下会做错？`,
      prompt: pitfall ?? item.payload.verification_task,
      explanation: `${item.payload.core_concepts[0]?.plain_explanation ?? item.knowledge_delta} ${item.knowledge_delta}`,
      example: item.payload.verification_task,
      boundary: pitfall ?? (item.payload.prerequisites.join("；") || item.one_line_summary),
    }));
  } else {
    found.push(cardDiscovery({
      item, topic, kind: "explore", concept: item.payload.adaptation_hint,
      title: `「${item.title}」的做法能搬到你的场景吗？`,
      prompt: `${item.payload.adaptation_hint} 先判断哪些条件能迁移，哪些不能照搬。`,
      explanation: `${item.knowledge_delta} ${item.payload.adaptation_hint}`,
      example: item.payload.quantified_metrics.join("；"),
      boundary: item.payload.background_context,
    }));
  }
  return found.filter((item): item is CardCandidate => item !== undefined);
}

export function collectCardCandidates(topics: readonly ManagedTopic[], itemsByTopic: ReadonlyMap<string, readonly KnowledgeItem[]>): CardCandidate[] {
  return topics.flatMap((topic) => (itemsByTopic.get(topic.id) ?? []).flatMap((item) => candidatesFromItem(item, topic)));
}

function conceptTokens(discovery: Pick<Discovery, "concept_key" | "aliases" | "title">): Set<string> {
  return new Set([discovery.concept_key, ...discovery.aliases, discovery.title].map(slug).filter(Boolean));
}

export function mergeDiscoveries(candidates: readonly Discovery[]): Discovery[] {
  const kept: Discovery[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const tokens = conceptTokens(candidate);
    if ([...tokens].some((token) => seen.has(token))) continue;
    for (const token of tokens) seen.add(token);
    kept.push(candidate);
  }
  return kept;
}

export function allLocalDiscoveries(cardCandidates: readonly Discovery[]): Discovery[] {
  return mergeDiscoveries([...trialDiscoveries, ...cardCandidates]);
}

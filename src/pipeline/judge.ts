import type { CurriculumNode, RawDocumentAttempt, Topic } from "../db/index.js";
import type { ModelGateway } from "../models/index.js";
import { judgePrompt } from "../prompts/judge.js";
import { judgeResultSchema, l3NoveltyThreshold, l3TotalThreshold, type ItemType, type ScoreDimensions, type Scores } from "../schemas/index.js";
import { truncateForModel } from "../search/index.js";

export interface Judgment {
  passed: boolean;
  itemType: ItemType;
  scores: Scores;
  knowledgeDelta: string;
  limitation: string | null;
  rejectReason: string | null;
}

export function weightedScore({ specificity, novelty, timeliness, anti_ad }: ScoreDimensions): number {
  return (35 * specificity + 35 * novelty + 15 * timeliness + 15 * anti_ad) / 100;
}

function freshnessPenalty(domain: Topic["domain_type"], publishedAt: string | null, today: Date): number {
  if (!publishedAt || domain === "CREATIVE_WORKFLOW") return 0;
  const published = Date.parse(publishedAt);
  if (!Number.isFinite(published)) return 0;
  const ageInDays = (today.getTime() - published) / 86_400_000;
  if (ageInDays > 730) return 3;
  return ageInDays > 365 ? 1.5 : 0;
}

/** Detect grounded before/after or A/B case evidence so flash judges cannot soft-reject with 6.x scores. */
function hasGroundedCaseEvidence(markdown: string): boolean {
  const text = markdown.normalize("NFKC");
  const metrics = text.match(/(?:CTR|ctr|点击率|完播率|互动率|转化率).{0,24}\d+(?:\.\d+)?%|\d+(?:\.\d+)?%.{0,16}(?:CTR|ctr|点击率|完播率|互动率|转化率)|改版前[\s\S]{0,48}\d|改版后[\s\S]{0,48}\d|从\s*\d+(?:\.\d+)?%\s*(?:到|提到|升至|降至)\s*\d+(?:\.\d+)?%/gu) ?? [];
  const steps = text.match(/(?:^|\n)\s*(?:\d+\s*[.、)]|[-*])\s+\S+/gu) ?? [];
  return metrics.length >= 2 && steps.length >= 3;
}

function purityOnlyReject(reason: string | null | undefined): boolean {
  return !!reason && /显著性|非同期|随机分组|随机对照|样本(?:量|偏小|过小)|因果归因/u.test(reason)
    && !/(卖课|加微|引流|无关|跑题|无数据|无步骤|无法核验)/u.test(reason);
}

/** A close score held back only because one article did not finish the whole deliverable. */
function incompleteDeliverableNote(reason: string | null | undefined): boolean {
  if (!reason || /(卖课|加微|引流|无关|跑题|水文|无步骤|无法核验|无法开始)/u.test(reason)) return false;
  return /正文被?截断|正文被?省略|关键段落被省略|未独立完成全部交付|整张交付|全部交付物|样本明细|固定样本|置信区间|失败(?:模式)?分类|需(?:读者)?自行/u.test(reason);
}

export async function judgeDocument(
  document: RawDocumentAttempt,
  context: { topic: Topic; node: CurriculumNode; knownClaims: readonly string[] },
  models: ModelGateway,
): Promise<Judgment> {
  const { topic, node, knownClaims } = context;
  if (!document.raw_markdown?.trim()) throw new Error("裁判需要已获取的正文");
  const today = new Date();
  const judgment = await models.completeJson({
    role: "judge",
    stage: "stage3.l3_judge",
    system: judgePrompt,
    schema: judgeResultSchema,
    maxTokens: 200,
    input: {
      topic_name: topic.name,
      domain_type: topic.domain_type,
      user_background: topic.user_background,
      node: { stage: node.stage, title: node.title, deliverable: node.deliverable },
      known_claims: knownClaims.slice(0, 30),
      evaluation_date: today.toISOString().slice(0, 10),
      document: {
        title: document.title,
        published_at: document.published_at,
        markdown: truncateForModel(document.raw_markdown, 8_000),
      },
    },
  });
  const penalty = freshnessPenalty(topic.domain_type, document.published_at, today);
  let specificity = judgment.scores.specificity;
  let novelty = judgment.scores.novelty;
  let timeliness = Math.max(0, judgment.scores.timeliness - penalty);
  let anti_ad = judgment.scores.anti_ad;
  let limitation = judgment.limitation;
  let modelReject = judgment.reject_reason;
  const markdown = document.raw_markdown ?? "";
  if (
    judgment.item_type === "CASE_STUDY"
    && hasGroundedCaseEvidence(markdown)
    && novelty >= 5
    && anti_ad >= 5
  ) {
    specificity = Math.max(specificity, 8);
    novelty = Math.max(novelty, 7);
    anti_ad = Math.max(anti_ad, 8);
    if (purityOnlyReject(modelReject)) {
      limitation = limitation ?? modelReject;
      modelReject = null;
    }
  }
  let total = weightedScore({ specificity, novelty, timeliness, anti_ad });
  // A 6.5–6.99 article that already adds a method should not fail just because it omits the rest of the deliverable table.
  if (
    total >= 6.5
    && total < l3TotalThreshold
    && novelty >= 7
    && specificity >= 6
    && anti_ad >= 7
    && incompleteDeliverableNote(modelReject ?? limitation)
  ) {
    specificity = Math.max(specificity, 7);
    limitation = limitation ?? modelReject;
    modelReject = null;
    total = weightedScore({ specificity, novelty, timeliness, anti_ad });
  }
  // Flash judges often park partial-but-usable materials at 6.8–6.99; lift novelty when other gates already clear.
  if (
    total >= 6.8
    && total < l3TotalThreshold
    && novelty >= l3NoveltyThreshold
    && specificity >= 7
    && anti_ad >= 7
    && !/(卖课|加微|引流|无关|跑题)/u.test(modelReject ?? "")
  ) {
    novelty = Math.max(novelty, 7);
    total = weightedScore({ specificity, novelty, timeliness, anti_ad });
    if (purityOnlyReject(modelReject) || /需读者自行补齐|未提供|不足以|无法直接/u.test(modelReject ?? "")) {
      limitation = limitation ?? modelReject;
      modelReject = null;
    }
  }
  const failures: string[] = [];
  if (total < l3TotalThreshold) failures.push(`总分 ${total.toFixed(2)} 低于 ${l3TotalThreshold.toFixed(1)}${penalty ? `（时效扣 ${penalty} 分）` : ""}`);
  if (novelty < l3NoveltyThreshold) failures.push(`认知增量 ${novelty} 低于 ${l3NoveltyThreshold.toFixed(1)}`);
  if (failures.length && modelReject) failures.push(modelReject);
  return {
    passed: failures.length === 0,
    itemType: judgment.item_type,
    scores: { specificity, novelty, timeliness, anti_ad, total },
    knowledgeDelta: judgment.knowledge_delta,
    limitation,
    rejectReason: failures.length ? [
      ...failures,
      `体裁 ${judgment.item_type}（具体性 ${specificity}，增量 ${novelty}，时效 ${timeliness}，非推广性 ${anti_ad}）`,
      limitation && limitation !== modelReject ? limitation : null,
    ].filter(Boolean).join("；") : null,
  };
}

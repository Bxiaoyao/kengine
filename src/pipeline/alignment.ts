import type { CurriculumNode, Topic } from "../db/index.js";
import { xiaohongshuHelpDomains } from "./official-sources.js";

export interface AlignmentFocus {
  platformTerms: string[];
  competingTerms: string[];
  mechanismTerms: string[];
}

const genericTerms = new Set([
  "agent", "case", "data", "fixed", "for", "from", "guide", "how", "llm", "multiple", "notes",
  "review", "run", "runs", "single", "steps", "study", "test", "tests", "the", "this", "times", "with",
  "一份", "一种", "上传", "对照", "复盘", "实战", "对比", "小红书", "并附", "得出", "数据", "方法", "步骤",
  "测试", "笔记", "结果", "结论", "至少", "记录", "评测", "说明", "账号", "运营", "提交", "操作", "报告",
]);

const metricLexicon = [
  "a/b", "ablation", "benchmark", "ces", "ctr", "evaluation", "reproducibility", "variance",
  "互动率", "完播率", "变体", "失败类别", "工具描述", "封面", "提示词", "曝光", "标题", "消融", "点击率",
] as const;

const xiaohongshuPlatformTerms = ["小红书", "xiaohongshu", "rednote"];
const competingPlatformTerms = ["亚马逊", "amazon", "抖音", "淘宝", "天猫", "拼多多", "快手", "京东"];

function normalized(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}

function tokens(text: string): string[] {
  return (normalized(text).match(/[a-z][a-z0-9+^@-]{2,}|[\u4e00-\u9fff]{2,8}/gu) ?? [])
    .filter((token) => !genericTerms.has(token));
}

function isXiaohongshuTopic(topic: Pick<Topic, "name" | "domain_type">): boolean {
  return topic.domain_type === "HIGH_NOISE_OPS" && /小红书|xiaohongshu|rednote/iu.test(topic.name.normalize("NFKC"));
}

export function alignmentFocus(
  topic: Pick<Topic, "name" | "domain_type">,
  node: Pick<CurriculumNode, "title" | "deliverable" | "search_hints">,
): AlignmentFocus {
  const source = [node.title, node.deliverable, ...node.search_hints].join(" ");
  const haystack = normalized(source);
  const fromHints = node.search_hints.flatMap((hint) => tokens(hint));
  const fromLexicon = metricLexicon.filter((term) => haystack.includes(term));
  const platformTerms = isXiaohongshuTopic(topic) ? [...xiaohongshuPlatformTerms] : [];
  const mechanismTerms = [...new Set([...fromHints, ...fromLexicon])]
    .filter((term) => !platformTerms.includes(term))
    .slice(0, 12);
  return {
    platformTerms,
    competingTerms: platformTerms.length ? [...competingPlatformTerms] : [],
    mechanismTerms,
  };
}

function containsTerm(haystack: string, term: string): boolean {
  return haystack.includes(normalized(term));
}

function officialHelpUrl(url: string): boolean {
  try {
    return xiaohongshuHelpDomains.some((host) => new URL(url).hostname === host);
  } catch {
    return false;
  }
}

/** Drop titles that point at another platform or share no deliverable keyword, before they spend a fetch slot. */
export function deliverableMismatchReason(
  title: string,
  url: string,
  focus: AlignmentFocus,
  contextText = "",
): string | null {
  if (officialHelpUrl(url)) return null;
  const heading = normalized(`${title} ${url}`);
  const haystack = normalized(`${title} ${url} ${contextText}`);
  const onPlatform = focus.platformTerms.some((term) => containsTerm(heading, term));
  if (!onPlatform) {
    const competing = focus.competingTerms.find((term) => containsTerm(heading, term));
    if (competing) return `标题指向其他平台（${competing}），与当前主题不对齐`;
  }
  if (focus.mechanismTerms.length >= 2 && !focus.mechanismTerms.some((term) => containsTerm(haystack, term))) {
    return `标题和摘要都未包含节点交付物关键词（${focus.mechanismTerms.slice(0, 4).join("、")}）`;
  }
  return null;
}

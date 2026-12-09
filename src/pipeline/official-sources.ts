import type { CurriculumNode, Topic } from "../db/types.js";

export interface OfficialSource {
  host: string;
  limit: number;
  rank(url: URL): number | undefined;
}

export const xiaohongshuHelpDomains = ["creator.xiaohongshu.com", "school.xiaohongshu.com", "fe.xiaohongshu.com"] as const;

const xiaohongshuDocumentPaths = {
  "creator.xiaohongshu.com": /^\/(?:articles?|docs|guide|help(?:\/(?:article|detail))?)\/[\w-]+(?:\.html)?\/?$/u,
  "school.xiaohongshu.com": /^\/(?:(?:helper|rule)\/detail\/[\da-f]+(?:\/[\da-f]+)?|lesson\/normal\/[\da-f]+)\/?$/u,
  "fe.xiaohongshu.com": /^\/ditto\/vincent\/[\da-f]{32}\/?$/u,
};
const creatorLandingPath = /\/(?:article|auth|detail|home|index|list|login|mcn-introduce|register|search)(?:\.html)?\/?$/iu;

export function classifyXiaohongshuOfficialPage(input: string): "outside_host" | "non_document" | "document" {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return "outside_host";
  }
  const host = xiaohongshuHelpDomains.find(host => host === url.hostname);
  if (!host || url.protocol !== "https:" || url.port || url.username || url.password) return "outside_host";
  const path = url.pathname;
  if (host === "creator.xiaohongshu.com" && creatorLandingPath.test(path)) return "non_document";
  return xiaohongshuDocumentPaths[host].test(path) ? "document" : "non_document";
}

export function isXiaohongshuOperations(topic: Pick<Topic, "name" | "domain_type">): boolean {
  return topic.domain_type === "HIGH_NOISE_OPS" && /小红书|xiaohongshu|rednote/iu.test(topic.name.normalize("NFKC"));
}

const wechatDeveloperHost = "developers.weixin.qq.com";
const miniProgramPrefix = "/miniprogram/dev";
const introductionPages = [
  "/framework/quickstart/getstart.html",
  "/framework/structure.html",
  "/reference/configuration/app.html",
  "/reference/configuration/page.html",
  "/framework/config.html",
];
const introductionDirectories = /^\/(?:framework\/quickstart|reference\/configuration)(?:\/|$)/u;

const wechatMiniProgramIntroduction: OfficialSource = {
  host: wechatDeveloperHost,
  limit: 4,
  rank(url) {
    if (url.origin !== `https://${wechatDeveloperHost}` || !url.pathname.startsWith(miniProgramPrefix)) return undefined;
    const path = url.pathname.slice(miniProgramPrefix.length);
    const rank = introductionPages.indexOf(path);
    if (rank >= 0) return rank;
    return introductionDirectories.test(path) ? introductionPages.length : undefined;
  },
};

export function officialSourceForNode(topic: Pick<Topic, "name" | "domain_type">, node: Pick<CurriculumNode, "title" | "stage">): OfficialSource | undefined {
  if (topic.domain_type !== "OPEN_TECH" || node.stage !== "L1") return undefined;
  const title = node.title.normalize("NFKC");
  if (!/微信小程序|wechat\s+mini\s+programs?/iu.test(`${topic.name.normalize("NFKC")} ${title}`)) return undefined;
  if (!/官方文档|official (?:docs|documentation)/iu.test(title)) return undefined;
  if (!/(?:项目|工程|目录).{0,10}结构|(?:全局|页面|项目)配置|快速(?:开始|入门)|(?:project|directory) structure|quick ?start/iu.test(title)) return undefined;
  return wechatMiniProgramIntroduction;
}

import type { CurriculumNode, Topic } from "../db/types.js";
import { isXiaohongshuOperations } from "./official-sources.js";

export interface LearningReference {
  title: string;
  url: string;
  publisher: string;
  use: string;
  clippable: boolean;
}

const xiaohongshuTrafficReferences: readonly LearningReference[] = [
  {
    title: "小红书个性化推荐算法公示",
    url: "https://beian.cac.gov.cn/api/static/fileUpload/principalOrithm/additional/user_c015445c-80ac-45f7-94d7-3871e961b1fe_d4425f3b-7f35-45af-b8d4-badd4424d6d5.pdf",
    publisher: "互联网信息服务算法备案系统",
    use: "核对推荐使用的行为信号，以及去重、打散和兴趣发现机制。",
    clippable: false,
  },
  {
    title: "为什么普通人「出圈」，都在小红书？",
    url: "https://developer.cloud.tencent.com/article/2380031",
    publisher: "机器之心采访小红书技术团队 · 2024",
    use: "把内容理解、种子人群、反馈扩散和常规分发画进冷启动流程图。",
    clippable: true,
  },
  {
    title: "小红书 2013–2023 年纵向案例研究",
    url: "https://qks.sufe.edu.cn/J/j00002/Article/Html/A0hffWK2cu-pztJ-Ei7J-xH7B-3ntYHcMFh96y",
    publisher: "江积海、庞瑶涵 · 上海财经大学期刊社",
    use: "对照推荐与搜索如何作为不同入口辅助内容分发。",
    clippable: true,
  },
];

export function learningReferences(
  topic: Pick<Topic, "name" | "domain_type">,
  node: Pick<CurriculumNode, "title" | "stage">,
): readonly LearningReference[] {
  const title = node.title.normalize("NFKC");
  return isXiaohongshuOperations(topic) && node.stage === "L1" && /流量分发|推荐机制|冷启动/u.test(title)
    ? xiaohongshuTrafficReferences : [];
}

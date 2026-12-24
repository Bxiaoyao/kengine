import { discoveryCatalogSchema, type Discovery } from "../../schemas/discovery.js";

const checked = { checked_by: "Kengine 试学样刊", checked_on: "2026-12-23" } as const;

export const trialDiscoveries: Discovery[] = discoveryCatalogSchema.parse([
  {
    id: "trial-01",
    version: 1,
    concept_key: "precision-recall",
    aliases: ["查准率", "查全率", "precision", "recall"],
    kind: "gap",
    title: "推荐的十篇全有用，还有必要看回收站吗？",
    prompt: "你让系统从一批文章里挑十篇。读完发现篇篇有用。如果只能再花两分钟核对质量，你会再读一遍这十篇，还是去看一看没选上的？",
    why: "入选结果全对，只能说明这批看起来很准，还不能说明该看的都找到了。",
    minutes: 2,
    choices: [
      { id: "reread", label: "再读一遍这十篇" },
      { id: "rejects", label: "去看没选上的" },
    ],
    explanation: "看回收站能回答一个尚未检查的问题。入选的十篇都相关，意味着这批结果的查准率是 100%。如果这批候选里实际有 25 篇相关，系统只找到了 10 篇，查全率就是 40%。同一份结果，可以同时很准、漏掉很多。这里的 25 篇只是演示例子。",
    example: "打开最近一次有拒绝记录的筛选详情，从不同拒因里各挑一篇。只评「这篇会给我一个新想法吗」，再看系统为什么拒绝它。没有历史记录时，用上面的 25 篇例子解释为什么两个比例差这么多。",
    boundary: "少量抽查能发现漏选的例子。要精确算出这批的查全率，还需要知道整个候选集有多少相关项。也不要把所有未入选材料直接放回首页。",
    sources: [{
      title: "Precision and recall",
      url: "https://developers.google.com/machine-learning/crash-course/classification/accuracy-precision-recall",
      locator: "Accuracy, precision, and recall",
    }],
    practice: {
      prompt: "用自己的话说明：为什么十篇都有用，仍然可能漏掉重要文章？",
      hint: "先分开两个问题：选出来的对不对，和该选的有没有选全。",
      criteria: ["区分查准和查全", "指出只看入选结果无法知道漏了多少"],
    },
    retest: {
      prompt: "一个缺陷检测器报出的 8 个问题全部属实。事后完整复查发现共有 20 个问题。它做得好和漏掉的地方分别是什么？",
      criteria: ["报出的 8 个全部正确，查准率 100%。", "找到 8/20，即 40%，还漏了 12 个。"],
    },
    demo_numbers: true,
    ...checked,
  },
  {
    id: "trial-02",
    version: 1,
    concept_key: "simpson-paradox",
    aliases: ["辛普森悖论", "分组与整体"],
    kind: "counterexample",
    title: "两个渠道都进步，整体还能退步吗？",
    prompt: "两次内容发布都获得 1,000 次曝光。搜索和推荐两个渠道的点击率都各提高了 2 个百分点。可以直接断定第二次获得的点击一定更多吗？",
    why: "比较两个版本时，先看构成有没有变，再看总数。",
    minutes: 3,
    choices: [
      { id: "yes", label: "一定更多" },
      { id: "no", label: "不一定" },
    ],
    explanation: "不一定。演示表里，第一次搜索 900×10%=90、推荐 100×2%=2，合计 92 次、整体 9.2%；第二次搜索 100×12%=12、推荐 900×4%=36，合计 48 次、整体 4.8%。第二次更多流量来自点击率较低的渠道。各组趋势和合并趋势可以反向，这是辛普森悖论的一种情形。这里的数字只作演示。",
    example: "假设第二次依然有 900 次搜索曝光、100 次推荐曝光，点击率还是 12% 和 4%。算得 108+4=112 次，即 11.2%。这回答了「在相同构成下比较，会怎样」。",
    boundary: "实际收到多少次点击，仍然要看第二次的 48 次。固定构成后的比较有另一个用途，单靠这张表无法断定发生变化的原因。",
    sources: [{
      title: "Simpson's Paradox",
      url: "https://plato.stanford.edu/entries/paradox-simpson/",
      locator: "Stanford Encyclopedia of Philosophy",
    }],
    practice: {
      prompt: "如果两个渠道点击率都上升，你下一步先核对哪一项？",
      hint: "先看两次流量是不是来自同一构成。",
      criteria: ["提到构成或权重变化", "不把分组上升直接等同于整体上升"],
    },
    retest: {
      prompt: "新版助手在简单题和困难题上的通过率都提高了，总通过率却下降了。你先要哪两张表？下一步怎样公平比较？",
      criteria: ["看两版各难度的样本量和通过率，检查困难题占比变化。", "用同一套题或固定难度权重比较，同时保留实际总表现。"],
    },
    demo_numbers: true,
    ...checked,
  },
  {
    id: "trial-03",
    version: 1,
    concept_key: "moon-tidal-locking",
    aliases: ["潮汐锁定", "月球自转"],
    kind: "explore",
    title: "月亮总用同一面朝向地球，它转了吗？",
    prompt: "想象你在很远的地方看地球和月亮。月亮绕地球一圈，自己相对远处星空大约转了零圈、一圈，还是很多圈？",
    why: "同一面朝向我们，容易让人以为月亮没有自转。",
    minutes: 2,
    choices: [
      { id: "zero", label: "零圈" },
      { id: "one", label: "大约一圈" },
      { id: "many", label: "很多圈" },
    ],
    explanation: "约一圈。月球的自转与绕地公转近乎同步，所以从地球看，长期朝向我们的基本是同一面。",
    example: "把笔放在桌面中央，杯子代表月球。让杯把始终朝着笔，沿圆周把杯子移到对面。杯把相对房间已经转了半圈。再试一次，让杯把始终朝窗户，看看站在笔的位置会看到什么。",
    boundary: "模型省略了轨道和视角变化。真实月球有小幅的视位置摆动，人们在不同时刻能多看到一点边缘区域。",
    sources: [
      { title: "Moon Facts", url: "https://science.nasa.gov/moon/facts/", locator: "NASA Moon facts" },
      { title: "Moon Phases and Tidal Locking", url: "https://science.nasa.gov/moon/moon-phases/", locator: "NASA moon phases" },
    ],
    practice: {
      prompt: "用杯子模型说明：为什么始终朝向中心，相对房间仍然在转？",
      hint: "分别看杯把相对笔，和杯把相对房间。",
      criteria: ["区分相对地球和相对远处星空", "得出绕行一圈时大约自转一圈"],
    },
    retest: {
      prompt: "摄影师绕演员走一圈，镜头始终对着演员。相机相对于房间改变了多少朝向？如果始终对准北墙会怎样？",
      criteria: ["相对房间累计转了一圈，回到起始朝向。", "固定朝北就不能全程对着演员。"],
    },
    demo_numbers: false,
    ...checked,
  },
  {
    id: "trial-04",
    version: 1,
    concept_key: "lost-in-the-middle",
    aliases: ["中间迷失", "上下文位置"],
    kind: "gap",
    title: "证据一字不变，换个位置会影响 AI 的答案吗？",
    prompt: "多篇研读时，关键证据明明在材料里，助手却没有用到。你能否在完全不改正文的前提下，设计一个实验定位问题？",
    why: "答案漏了关键句时，要先分清材料没送进去，还是送进去了但没用好。",
    minutes: 4,
    explanation: "Liu 等人在多文档问答和键值检索任务中观察到，关键信息在长输入中间时，一些模型表现较弱，位于开头或结尾时往往更好。这个结果值得拿来检验你自己使用的系统。",
    example: "先写下一个只有某段材料能回答的问题和标准答案。设计三组顺序，让这段依次位于开头、中间、末尾。固定模型、提示、正文、长度和新会话条件，分别检查答案与引用，多次重复。今天只写实验方案即可，不需要付费调用。放回当前工作台时，先检查关键句有没有进入发送给模型的内容。",
    boundary: "研究结论受模型和任务限制。两次回答不同也可能来自采样或历史上下文。不能凭一次对话认定是位置导致。若输入里缺了该句，要先处理提取或截断，再讨论位置影响。",
    sources: [{
      title: "Lost in the Middle: How Language Models Use Long Contexts",
      url: "https://aclanthology.org/2024.tacl-1.9/",
      locator: "TACL 2024",
    }],
    practice: {
      prompt: "写下你的对照实验：固定什么，只改什么，看什么结果。",
      hint: "一次只改位置，其他条件保持不变。",
      criteria: ["固定正文和提问", "比较开头、中间、末尾至少两种位置"],
    },
    retest: {
      prompt: "一个合同条款问答系统漏掉了中间的日期。工程师说模型不擅长中间的内容，你怎样区分材料没送进去和送进去但没用好？",
      criteria: ["先查完整模型输入中日期是否存在，是否被切掉。", "保持内容与条件相同，只改位置，重复比较命中与引用。"],
    },
    demo_numbers: false,
    ...checked,
  },
  {
    id: "trial-05",
    version: 1,
    concept_key: "waiting-time-paradox",
    aliases: ["等待时间悖论", "检查悖论"],
    kind: "counterexample",
    title: "平均六分钟一班车，平均只要等三分钟吗？",
    prompt: "甲线路固定每 6 分钟一班。乙线路交替间隔 2 分钟、10 分钟，两条线平均都是 6 分钟一班。你不看时刻表，随机到站，哪条线平均要等更久？",
    why: "按班次平均，和按随机时刻碰上的间隔，不是同一个平均数。",
    minutes: 3,
    choices: [
      { id: "jia", label: "甲线更久" },
      { id: "yi", label: "乙线更久" },
      { id: "same", label: "一样久" },
    ],
    explanation: "乙线更久。甲线平均等 3 分钟。乙线每 12 分钟里，有 10 分钟落在长间隔里。随机到站的人更容易碰上长间隔。乙线平均等待是 (2/12)×1 + (10/12)×5 = 4⅓ 分钟。按班次算，长短间隔各占一半。按时间点观察，长间隔覆盖的机会更大。这是等待时间悖论的一个自拟例子。",
    example: "画 12 个等宽的格子，标出第 0、2、12 分钟的发车线。用手指随机点一次，看看落在哪个区间。",
    boundary: "这里假设在连续时间上均匀随机到站，车按设定时刻到达且都能上车。按时刻表提前一分钟出门的人，等待分布会改变。",
    sources: [{
      title: "The Inspection Paradox",
      url: "https://arxiv.org/abs/2007.05883",
      locator: "arXiv:2007.05883",
    }],
    practice: {
      prompt: "为什么平均间隔相同，随机到达的平均等待仍可能不同？",
      hint: "比较按班次抽样和按时间抽样。",
      criteria: ["指出长间隔覆盖更多到达时刻", "给出乙线等待更久的方向"],
    },
    retest: {
      prompt: "一台设备按顺序运行 1 分钟的任务和 9 分钟的任务，无间断。按完成次数统计，两类各半。随机来检查一次，更有可能看见哪一类，为什么？",
      criteria: ["随机时刻有 90% 的概率看到长任务。", "解释按次数统计与按占用时间抽样的差别。"],
    },
    demo_numbers: true,
    ...checked,
  },
  {
    id: "trial-06",
    version: 1,
    concept_key: "mercator-area",
    aliases: ["墨卡托投影", "等积投影"],
    kind: "explore",
    title: "能指明方向的地图，也适合比面积吗？",
    prompt: "要做一张世界地图，展示不同纬度地区的森林覆盖面积。可不可以用常见的墨卡托世界地图，直接看绿色区域大小判断面积？",
    why: "地图先要回答这次想比较的是方向还是面积。",
    minutes: 2,
    choices: [
      { id: "yes", label: "可以直接比" },
      { id: "no", label: "不适合直接比面积" },
    ],
    explanation: "不适合。墨卡托投影保留局部角度，适合表示恒定罗盘航向。越接近两极，面积变形越明显。高纬地区的绿色区域可能显得比实际占比更大。",
    example: "写出两份制图要求。要比较各地面积，采用合适的等积投影并标出数值。要表示一条恒向线，可以考虑标准墨卡托投影。看到地图先问「这次想比较什么量」。",
    boundary: "图上看起来更大不能直接推出地面真实面积更大。即使换成等积投影，也要核对数据时间和森林的统计定义。",
    sources: [{
      title: "Mercator",
      url: "https://doc.esri.com/en/arcgis-pro/latest/help/mapping/properties/mercator.html",
      locator: "ArcGIS Pro Mercator projection",
    }],
    practice: {
      prompt: "如果要比较不同纬度的面积，你会改什么、核对什么？",
      hint: "先问这张图保留的是角度还是面积。",
      criteria: ["指出高纬面积变形", "提出等积投影或直接比较数值"],
    },
    retest: {
      prompt: "你要向读者比较不同纬度国家的自然保护区面积。一张全球航向图上，北方国家的保护区看上去更大。发布前你会换什么，核对什么？",
      criteria: ["改为合适的等积投影或直接比较数值。", "核对面积数据、统计口径与时间，说明原图在高纬地区的面积变形。"],
    },
    demo_numbers: false,
    ...checked,
  },
  {
    id: "trial-07",
    version: 1,
    concept_key: "retrieval-practice",
    aliases: ["提取练习", "合上材料复述"],
    kind: "gap",
    title: "想一周后用出来，最后两分钟怎么花？",
    prompt: "你刚读懂一篇文章，剩两分钟。可以再读一遍高亮，也可以合上文章，尝试解释一个新例子，再打开原文核对。若目标是下周能独立用一次，你会怎么安排？",
    why: "再读一遍容易产生已经会了的感觉，换例子提取更能暴露缺口。",
    minutes: 3,
    choices: [
      { id: "reread", label: "再读一遍高亮" },
      { id: "retrieve", label: "先合上再解释" },
    ],
    explanation: "试试后者。Butler 在一组实验中比较重复学习和提取练习，一周后用原题或新的推理问题检验。结果为用提取练习促进迁移提供了支持。学习实践指南也建议分散练习、主动提取和解释原因。",
    example: "选一篇不在本周试题里的短文。合上材料，花一分钟给朋友讲为什么，再花半分钟换一个生活例子。最后用半分钟对照来源，把讲错或遗漏的条件标出来。",
    boundary: "时间分配是本次试用建议。涉及实际技能时还要亲手做。不能仅凭一段流利复述判定可以独立完成作品。",
    sources: [
      { title: "Repeated testing produces superior transfer", url: "https://pubmed.ncbi.nlm.nih.gov/20804289/", locator: "Butler 2010 abstract" },
      { title: "Organizing Instruction and Study to Improve Student Learning", url: "https://ies.ed.gov/ncee/wwc/PracticeGuide/1", locator: "IES practice guide" },
    ],
    practice: {
      prompt: "合上这段说明，用自己的话讲：为什么最后两分钟更适合先提取再核对？",
      hint: "比较再认熟悉感和换例子能否讲清。",
      criteria: ["提到合上材料后提取", "提到用新例子或延迟检验"],
    },
    retest: {
      prompt: "你刚学会一种写作方法，希望下周独立改好一段陌生文案。设计两个能暴露理解缺口的动作。",
      criteria: ["不看示范，先用自己的话提取方法和适用条件。", "间隔一段时间后换一段文案独立修改，对照标准找出偏差。"],
    },
    demo_numbers: false,
    ...checked,
  },
]);

export function discoveryById(id: string, version?: number): Discovery | undefined {
  return trialDiscoveries.find((item) => item.id === id && (version === undefined || item.version === version));
}

export function publicDiscovery(discovery: Discovery, revealed: boolean) {
  const { explanation, example, boundary, practice, retest, ...preview } = discovery;
  if (!revealed) return preview;
  return { ...preview, explanation, example, boundary, practice, retest };
}

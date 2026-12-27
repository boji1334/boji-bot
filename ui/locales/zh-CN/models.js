// models · zh-CN：模型选择器（components/model-picker.js）
export default {
  /** 认不出的模型族 */
  otherFamily: "其他",
  caps: {
    image: "生图",
    vision: "视觉",
    tools: "工具",
    reasoning: "推理",
  },
  /** 按次计费的参考价，price 形如 $0.04 */
  perCall: "{price}/次",
  noteTitle: "上下文 · 能力 · 每百万 tokens 输入/输出的起步参考价（美元，以账单为准）",
  choose: "选择模型",
  filter: "筛选模型",
  filterOrId: "筛选，或输入任意模型 ID",
  loadFailed: "获取模型列表失败：{error}",
  useCustom: "使用「{id}」",
  customId: "自定义模型 ID",
  none: "没有可用模型：你的账户还没有开放模型",
  speed: "速度",
  persistentHint: "下一轮由 Codex 持续执行，最长 24 小时。关闭后恢复原推理强度。",
  effort: {
    name: "推理强度",
    auto: "自动",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Xhigh",
    max: "Max",
    ultra: "Ultra",
    reset: "使用模型默认（自动）",
    scope: "固定当前模型，调节强度不会更换模型。此设置对各机器人下一轮生效，具体档位以模型服务支持为准。",
    unavailable: "此模型未声明可调推理强度。点击模型名可选择其他模型。",
    unsupported: "当前模型接口未开放 {effort}，请选择显示的档位；请求不会自动降档。",
    ultraNote: "Ultra：当前版本按单模型 Max 发出，日志显示 Max；不包含 Codex 的多代理协作。",
  },
  /** 选择器的两个滑块 */
  tiers: {
    value: "性价比",
    strategy: {
      low_cost: "省钱",
      balanced: "均衡",
      stable: "质量",
    },
    intelligence: "模型智能",
    /** 第二个滑块的档名，从省到强 */
    level: {
      min: "最低",
      low: "低",
      medium: "中",
      high: "高",
      max: "最高",
    },
    custom: "自定义",
    valueText: "{level}：{model}",
    cheaper: "更省",
    smarter: "更强",
    allModels: "全部模型",
    back: "返回",
    reset: "恢复默认",
    /** aa 是指向 Artificial Analysis 的链接 */
    foot: "沿帕累托前沿选择模型，数据来自 {aa}",
  },
};

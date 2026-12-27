export default {
  "otherFamily": "その他",
  "caps": {
    image: "画像生成",
    "vision": "画像認識",
    "tools": "ツール",
    "reasoning": "推論"
  },
  "perCall": "{price}/回",
  "noteTitle": "コンテキスト · 機能 · 100 万トークンあたりの入力/出力の参考最低価格（USD。実際の請求額が適用されます）",
  "choose": "モデルを選択",
  "filter": "モデルを絞り込む",
  "filterOrId": "絞り込み、または任意のモデル ID を入力",
  "loadFailed": "モデルを読み込めませんでした：{error}",
  "useCustom": "「{id}」を使用",
  "customId": "カスタムモデル ID",
  "none": "利用できるモデルがありません。アカウントでモデルがまだ有効になっていません",
  speed: "速度",
  persistentHint: "次のターンから Codex が最長 24 時間作業します。オフにすると元の推論強度に戻ります。",
  effort: {
    name: "推論の強さ",
    auto: "自動",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Xhigh",
    max: "Max",
    ultra: "Ultra",
    reset: "モデルの既定値を使う（自動）",
    scope: "強さを変えても選択中のモデルは変わりません。この全体設定は各ボットの次のターンに適用され、利用可能な段階はモデルサービスによります。",
    unavailable: "このモデルは推論の強さの調整を宣言していません。モデル名から別のモデルを選べます。",
    unsupported: "このモデルの API は {effort} を提供していません。表示された段階を選択してください。要求は自動的に弱められません。",
    ultraNote: "現在の Ultra は単一モデルの Max で送信され、利用ログは Max になります。Codex のマルチエージェント協調は含まれません。",
  },
  "tiers": {
    "value": "費用対効果",
    "strategy": {
      "low_cost": "低コスト",
      "balanced": "バランス",
      "stable": "品質重視"
    },
    "intelligence": "知能",
    "level": {
      "min": "最低",
      "low": "低",
      "medium": "中",
      "high": "高",
      "max": "最高"
    },
    "custom": "カスタム",
    "valueText": "{level}：{model}",
    "cheaper": "費用を抑える",
    "smarter": "性能を高める",
    "allModels": "すべてのモデル",
    "back": "戻る",
    "reset": "リセット",
    "foot": "パレート最適なモデル。データ提供：{aa}"
  }
};

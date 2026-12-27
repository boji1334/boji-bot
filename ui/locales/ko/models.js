export default {
  "otherFamily": "기타",
  "caps": {
    image: "이미지 생성",
    "vision": "이미지 이해",
    "tools": "도구",
    "reasoning": "추론"
  },
  "perCall": "호출당 {price}",
  "noteTitle": "컨텍스트 · 기능 · 100만 토큰당 입력/출력 최저 참고 가격(USD, 실제 청구 금액이 적용됩니다)",
  "choose": "모델 선택",
  "filter": "모델 검색",
  "filterOrId": "검색하거나 모델 ID 입력",
  "loadFailed": "모델을 불러오지 못했습니다: {error}",
  "useCustom": "‘{id}’ 사용",
  "customId": "사용자 지정 모델 ID",
  "none": "사용 가능한 모델이 없습니다. 계정에 아직 활성화된 모델이 없습니다",
  speed: "속도",
  persistentHint: "다음 턴부터 Codex가 최대 24시간 작업합니다. 끄면 이전 추론 강도로 돌아갑니다.",
  effort: {
    name: "추론 강도",
    auto: "자동",
    low: "Low",
    medium: "Medium",
    high: "High",
    xhigh: "Xhigh",
    max: "Max",
    ultra: "Ultra",
    reset: "모델 기본값 사용 (자동)",
    scope: "강도를 바꿔도 선택한 모델은 유지됩니다. 이 전역 설정은 각 봇의 다음 턴에 적용되며 지원 단계는 모델 서비스에 따라 다릅니다.",
    unavailable: "이 모델은 추론 강도 조절을 선언하지 않았습니다. 모델 이름을 눌러 다른 모델을 선택하세요.",
    unsupported: "이 모델 API는 {effort} 단계를 제공하지 않습니다. 표시된 단계를 선택하세요. 요청 강도는 자동으로 낮아지지 않습니다.",
    ultraNote: "현재 Ultra는 단일 모델 Max로 전송되어 사용 로그에 Max로 표시됩니다. Codex 방식의 다중 에이전트 협업은 포함되지 않습니다.",
  },
  "tiers": {
    "value": "가성비",
    "strategy": {
      "low_cost": "저렴한 가격",
      "balanced": "균형",
      "stable": "품질"
    },
    "intelligence": "지능",
    "level": {
      "min": "최저",
      "low": "낮음",
      "medium": "보통",
      "high": "높음",
      "max": "최고"
    },
    "custom": "사용자 지정",
    "valueText": "{level}: {model}",
    "cheaper": "더 저렴하게",
    "smarter": "더 똑똑하게",
    "allModels": "모든 모델",
    "back": "뒤로",
    "reset": "초기화",
    "foot": "파레토 최적 모델 · 데이터 출처: {aa}"
  }
};

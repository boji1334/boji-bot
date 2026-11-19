// Operation approval modes. readonly is retained only for existing configurations.
export default {
  "ask": "승인 요청",
  "askNote": "읽기, 쓰기, 명령을 포함한 모든 도구 작업 전에 확인합니다",
  "workspace": "대신 승인",
  "workspaceNote": "일반 작업 공간 파일 작업은 자동 실행하고 위험하거나 범위 밖 또는 알 수 없는 작업은 확인합니다",
  "readonly": "읽기 전용 (기존 설정)",
  "readonlyNote": "새 모드를 직접 선택할 때까지 기존 읽기 전용 제한을 유지합니다",
  "full": "전체 접근",
  "fullNote": "Bot 작업 승인과 명령 샌드박스를 생략합니다. 실행 계정과 도구 제한은 유지됩니다",
  "fullWarning": "파일 수정, 삭제와 명령은 Bot 작업 승인 없이 실행 장치 계정 권한으로 실행됩니다. 샌드박스 밖의 명령이 작업 공간 밖 파일에 영향을 줄 수 있습니다. OS 권한, 연결 장치 범위와 도구 제한은 유지됩니다. 모델과 작업을 신뢰할 때만 켜세요. 로컬 컴퓨터 연결은 별도로 필요합니다.",
  "confirmTitle": "전체 접근을 허용할까요?",
  "confirmLabel": "전체 접근 허용"
};

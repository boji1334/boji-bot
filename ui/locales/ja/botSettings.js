export default {
  "back": "チャットに戻る",
  "backTitle": "チャットに戻る（Esc）",
  "title": "ボット設定",
  "identity": "プロフィール",
  "avatar": "アバター",
  "avatarHint": "キャラクターごとに異なる動きを楽しめます",
  "name": "名前",
  "prompt": "ペルソナ / システムプロンプト",
  "promptHint": "入力欄から離れると保存されます",
  "promptPlaceholder": "例：あなたは親切なアシスタントです。簡潔で正確に答えてください。",
  "model": {
    "head": "モデル",
    "default": "既定のモデル",
    "defaultSub": "チャット中に一時的に切り替えることもできます",
    "followGlobal": "全体の既定設定を使う",
    "followGlobalWith": "全体の既定設定を使う（{model}）",
    "utility": "バックグラウンド処理用モデル",
    "utilitySub": "メモリの整理、コンテキスト管理、引き継ぎメモに使います",
    "sameAsChat": "チャットと同じモデル"
  },
  "budget": {
    "name": "予算",
    "signedOut": "Modelflare にログインすると、このボット専用の利用上限を設定できます",
    "signIn": "ログイン",
    "off": "他のボットとアカウント残高を共有し、個別の上限は設けません",
    "on": "このボットの費用を個別に計算し、上限に達すると停止します",
    "usage": "使用済み {used}、残り {remain}",
    "exhausted": "{used} を使用し、残額がないためモデルの呼び出しを一時停止しました",
    "limit": "上限（USD）",
    "limitSub": "使用済みの金額を含みます。上限を引き上げると自動的に再開されます。",
    "limitLabel": "予算上限（USD）"
  },
  "perm": {
    "head": "権限",
    "name": "操作の承認",
    "workspaceSub": "通常のワークスペース内のファイル操作は自動実行。リスク、範囲外、不明な操作は確認します",
    "readonlySub": "新しいモードを選ぶまで、従来の読み取り専用制限を維持します",
    "title": "承認を求める: 読み取り、書き込み、コマンドを含む各ツール操作の前に確認します; 承認を任せる: 通常のワークスペース内のファイル操作は自動実行。リスク、範囲外、不明な操作は確認します; フルアクセス: Bot の操作承認とコマンドのサンドボックスを省略。実行アカウントとツールの制限は有効です",
    "workspace": "承認を任せる",
    "readonly": "読み取り専用（旧設定）",
    "full": "フルアクセス"
  },
  "memory": {
    "head": "メモリ",
    "name": "長期メモリ",
    "review": "各ターンの終了後に自動整理",
    "reviewLabel": "メモリの自動整理",
    "team": "チームメモリへの書き込みを許可",
    "teamSub": "すべてのボットで共有します",
    "teamLabel": "チームメモリ"
  },
  "context": {
    "head": "コンテキスト",
    "name": "自動圧縮または新しい区間への切り替え",
    "sub": "コンテキストが長くなると整理し、引き継ぎメモを残します",
    "label": "コンテキスト管理"
  },
  "computer": {
    "head": "コンピューター操作",
    "backend": "バックエンド",
    "backendLabel": "コンピューター操作のバックエンド",
    "cuaNote": "同梱済み。macOS、Windows、Linux に対応",
    "codex": "Codex ブリッジ",
    "macOnly": "macOS のみ",
    "macOnlyUnavailable": "macOS 専用のため、この端末では利用できません",
    "approval": "承認",
    "approvalLabel": "コンピューター操作の承認",
    "autoSub": "すべての操作を自動実行します",
    "askSub": "クリックや文字入力など、画面を変更する操作の前に確認します。画面の読み取りは自動で行います",
    "auto": "自動実行",
    "ask": "画面を変更する前に確認"
  },
  "danger": {
    "head": "取り消せない操作",
    "delete": "ボットを削除",
    "deleteSub": "このボットとすべての会話を完全に削除します"
  },
  "access": {
    "head": "利用できる人",
    "policy": "所有者と、許可した人だけが利用できます",
    "owner": "{channel} の所有者",
    "reset": "変更",
    "resetOwnerTitle": "{channel} の所有者を変更しますか？",
    "resetOwnerBody": "次にボットへメッセージを送った人が {channel} の所有者になります。「{who}」は改めて許可が必要です。",
    "allowed": "許可済み",
    "denied": "拒否済み",
    "deniedSub": "{when} に拒否しました。再びメッセージが届いても返信しません",
    "allow": "許可",
    "remove": "削除",
    "removeDeniedTitle": "「{who}」を削除しますか？",
    "removeDeniedBody": "削除後にメッセージが届くと、情報パネルの利用申請に再び表示されます。",
    "revokeTitle": "「{who}」への許可を取り消しますか？",
    "revokeBody": "再びメッセージが届くと短い案内だけを返信します。利用するには改めて許可が必要です。"
  },
  "media": {
    "head": "画像と動画",
    "confirm": "生成前に確認",
    "alwaysSub": "生成するたびに使用するモデルを確認します",
    "autoSub": "費用が $0.5 を超える場合だけ確認します",
    "auto": "必要なときに確認",
    "always": "毎回確認"
  },
  "proactive": {
    "head": "ボットからのメッセージ",
    "pause": "バックグラウンド処理を一時停止",
    "pauseSub": "タスク、ルール、送信予定のメッセージを保留します。チャットは通常どおり利用できます",
    "quiet": "通知休止時間",
    "quietSub": "バックグラウンド処理の結果は、休止時間が終わるまで保留します",
    "quietFrom": "通知休止の開始時刻",
    "quietTo": "通知休止の終了時刻",
    "nudge": "WeChat の返信期限リマインダー",
    "nudgeSub": "未送信のメッセージがある場合、24 時間の返信可能期間が終わる前に返信をお願いします",
    "rules": "ルール",
    "rulesSub": "定期的な確認とリマインダー",
    "rulesCount": {
      "other": "ルール {count} 件。情報パネルの「タスク」で確認できます"
    },
    "newRule": "新規作成"
  }
};

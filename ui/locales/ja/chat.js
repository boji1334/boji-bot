export default {
  resultTitle: "タスクの結果",
  resultMissing: "この結果は現在の会話に残っていません。",
  followup: {"queue":"キュー","steer":"指示を追加","wait":"現在のターンで指示を受け取れませんでした。キューの順に処理します。"},
  attachments: {
    "add": "画像・ファイルを追加",
    "preview": "送信する添付ファイル",
    "remove": "{name} を削除",
    "drop": "ドロップして画像・ファイルを追加",
    "uploading": "アップロード中 {index}/{total} · {name}",
    "uploadBatch": "添付ファイルを送信中 · {done}/{total} 件確認済み",
    "uploadConfirming": "送信済み、確認を待っています",
    "uploadStalled": "アップロードが一時停止しています",
    "uploadRetrying": "アップロードを再試行中 · {count} 回目",
    "uploadEta": "残り約 {time}",
    "connectionFailed": "リアルタイム接続が切断されました",
    "count": "1 メッセージに最大 8 ファイル",
    "size": "空でないファイル、各 10 MB まで",
    "total": "添付ファイルは合計 20 MB まで",
    "images": "画像は最大 4 枚",
    "wait": "返信の完了後に添付を送信してください。下書きは保持されます",
    "command": "添付は通常のメッセージで送信してください"
},
  "aria": "{name} との会話",
  "infoPanel": "情報パネル（⌘⇧I）",
  "newConvCmd": "新しい会話（/new）",
  "toBottom": "一番下にスクロール",
  "repeatedErrors": "同じエラー · {count} 件を折りたたみ",
  "olderErrors": "以前のエラー {count} 件を表示",
  "copyMessage": "メッセージをコピー",
  "commandsLabel": "コマンド",
  "commands": {
    "stop": "処理中のメッセージを停止",
    "tasks": "バックグラウンドタスクを表示（/stop <番号> で個別に停止）",
    "model": "モデルの一覧を表示、または切り替え",
    "new": "新しい会話を開始（現在の会話は引き継ぎメモを付けて保存）",
    "reset": "この会話のコンテキストを消去",
    "status": "現在のモデル、モード、進行状況を表示",
    "help": "すべてのコマンドを表示"
  },
  "perm": {
    "menu": "操作の承認",
    "title": "操作の承認：{note}",
    "workspace": "ワークスペースへの書き込み",
    "workspaceNote": "このボットのワークスペース内のみ編集できます。それ以外は事前に確認します",
    "readonly": "読み取り専用",
    "readonlyNote": "ファイルは編集できません。コマンドは読み取り専用のサンドボックスで実行されます",
    "more": "その他の権限設定…"
  },
  "approval": {
    "neededTask": "「{title}」に承認が必要です · {code}",
    "needed": "承認が必要です · {code}",
    "fallbackReason": "ボットがワークスペース外で操作しようとしています",
    "allowOnce": "今回のみ許可",
    "deny": "拒否"
  },
  "question": {
    "taskAsks": "「{title}」からの質問",
    "otherOptional": "その他（任意）",
    "yourAnswer": "回答を入力",
    "orOther": "または別の回答を入力",
    "submit": "送信"
  },
  "file": {
    "open": "{name} を開く",
    "reveal": "フォルダーで表示",
    "gone": "ファイルが見つかりません"
  },
  "work": {
    latestOutput: "Latest output: {text}",
    waitTool: "Waiting for {tool} to return. New output will appear here.",
    lastStep: "Latest operation: {step} ({state}). Waiting for the next update.",
    waitModel: "リクエストを送信しました。モデルからの進捗報告を待っています。",
    noProgress: "No new execution progress for {d}. Status is unconfirmed; this does not prove training is running.",

    "stopping": "停止中…",
    "stoppingAfter": "{d} 経過、停止中…",
    "process": "処理の記録",
    "done": "{d} かけて処理しました",
    "replying": "{d} 間返信を生成中",
    "thinkingFor": "{d} 間思考中",
    "thinking": "思考中"
  },
  "error": {
    "stopFailed": "停止できませんでした：{error}",
    "fixKey": "ログイン",
    "fixOfficialKey": "キーを変更",
    "officialKeyInvalid": "{name} がこの API キーを拒否しました。無効か、取り消された可能性があります。",
    "authInvalid": "Modelflare へのアクセス許可が無効か、取り消されています。もう一度ログインしてください。",
    "loadHistory": "メッセージ履歴を読み込めませんでした：{error}"
  },
  "menu": {
    "more": "その他の操作",
    "switchModel": "モデルを切り替え…",
    "newConv": "新しい会話",
    "reset": "コンテキストを消去",
    "status": "状態を表示",
    "allCommands": "すべてのコマンド"
  },
  "reset": {
    "title": "この会話のコンテキストを消去しますか？",
    "body": "{name} は、この Web チャットでの会話内容を忘れます。長期メモリは保持されます。",
    "confirm": "消去"
  },
  "empty": {
    "guideTitle": "こんにちは、{name} です",
    "guideBody": "5 分ほどで、チェックリストを通じてできることを体験できます。",
    "title": "{name} と話してみましょう",
    "body": "ここでボットを試せます。情報パネルから WeChat、Feishu、Telegram、Slack、Discord に接続できます。",
    "sample": "どんなことを手伝ってくれますか？",
    "helpChip": "/help でコマンドを表示"
  },
  "composer": {
    "steer": "生成中の返信に指示を追加",
    "steerTitle": "生成中の返信に指示を追加（{key}）",
    "stopping": "停止中…",
    "placeholder": "{name} にメッセージを送信。/ でコマンドを表示",
    "label": "メッセージ",
    "currentModel": "現在のモデル：{model}",
    "pickModel": "モデルを選択",
    "stop": "生成を停止（Esc）",
    "stopTitle": "停止（Esc）",
    "send": "送信",
    "sendTitle": "送信（{key}）"
  },
  "model": {
    "followBot": "ボットの既定設定を使う",
    "setDefault": "このボットの既定モデルに設定"
  }
};

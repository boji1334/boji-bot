// Operation approval modes. readonly is retained only for existing configurations.
export default {
  "ask": "承認を求める",
  "askNote": "読み取り、書き込み、コマンドを含む各ツール操作の前に確認します",
  "workspace": "承認を任せる",
  "workspaceNote": "通常のワークスペース内のファイル操作は自動実行。リスク、範囲外、不明な操作は確認します",
  "readonly": "読み取り専用（旧設定）",
  "readonlyNote": "新しいモードを選ぶまで、従来の読み取り専用制限を維持します",
  "full": "フルアクセス",
  "fullNote": "Bot の操作承認とコマンドのサンドボックスを省略。実行アカウントとツールの制限は有効です",
  "fullWarning": "ファイルの変更、削除、コマンドは Bot の操作承認なしで、実行デバイスのアカウント権限により直接実行されます。サンドボックス外でワークスペース外のファイルにも影響し得ます。OS 権限、接続デバイスの範囲、ツールの制限は維持されます。モデルとタスクを信頼する場合のみ有効にしてください。ローカル PC の接続は別途必要です。",
  "confirmTitle": "フルアクセスを有効にしますか？",
  "confirmLabel": "フルアクセスを有効にする"
};

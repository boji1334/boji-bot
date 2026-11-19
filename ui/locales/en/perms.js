// Operation approval modes. readonly is retained only for existing configurations.
export default {
  "ask": "Request approval",
  "askNote": "Ask before every tool operation, including reads, writes and commands",
  "workspace": "Approve for me",
  "workspaceNote": "Routine workspace file access runs automatically; risky, out-of-scope or unknown operations ask first",
  "readonly": "Read-only (legacy)",
  "readonlyNote": "Existing read-only limits remain until you explicitly select a new mode",
  "full": "Full access",
  "fullNote": "No Bot operation approvals or command sandbox; execution-account and tool limits still apply",
  "fullWarning": "File changes, deletions and commands run without Bot operation approval, using the account on the execution device. Commands run outside the sandbox and may affect files beyond the workspace. OS permissions, connected-device scope and tool capability limits still apply. Enable only when you trust the model and task. This does not connect a local computer.",
  "confirmTitle": "Enable full access?",
  "confirmLabel": "Enable full access"
};

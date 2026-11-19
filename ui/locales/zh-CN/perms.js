// Operation approval modes. readonly is retained only for existing configurations.
export default {
  "ask": "请求批准",
  "askNote": "每次工具操作都先问你，包括读取文件、写入文件和执行命令",
  "workspace": "帮我批准",
  "workspaceNote": "常规工作区文件读写自动执行；风险、越界或未知操作先问你",
  "readonly": "只读（旧配置）",
  "readonlyNote": "保留原只读限制；选择新模式后才改变权限",
  "full": "完全访问",
  "fullNote": "不做 Bot 操作审批，命令不进沙箱；实际权限取决于执行账号及工具能力",
  "fullWarning": "开启后，文件修改、删除和命令执行等操作不再经过 Bot 操作审批，命令以执行设备上运行账号的权限直接运行，可能影响工作区外的文件。系统权限、设备连接范围和工具能力限制仍然有效。仅在信任当前模型和任务时开启。切换模式不等于接入本地电脑。",
  "confirmTitle": "开启完全访问？",
  "confirmLabel": "开启完全访问"
};

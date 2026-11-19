// One catalog drives slash completion and help. Commands open real controls; no desktop-only placeholders.
export const COMPOSER_COMMANDS = [
  ["/goal", "goal"], ["/skills", "skills"], ["/plan", "plan"], ["/code", "code"],
  ["/model", "model"], ["/reasoning", "reasoning"], ["/permissions", "permissions"],
  ["/status", "status"], ["/mcp", "mcp"], ["/usage", "usage"],
  ["/compact", "compact"], ["/review", "review"], ["/new", "new"],
  ["/reset", "reset"], ["/stop", "stop"], ["/tasks", "tasks"], ["/help", "help"],
];
export const commandChoices = (t) => COMPOSER_COMMANDS.map(([command, key]) => [command, t(`custom.native.commands.${key}`)]);
export function composerAction(text) {
  const command = text.trim().toLowerCase();
  if (command === "/effort") return "reasoning";
  return COMPOSER_COMMANDS.find(([c]) => c === command)?.[1] || null;
}
export function clearCommandDraft(text) {
  const word=text.trim().split(/\s/)[0].toLowerCase();
  return word.startsWith("/") && (COMPOSER_COMMANDS.some(([cmd])=>cmd.startsWith(word)) || word==="/effort") ? "" : text;
}

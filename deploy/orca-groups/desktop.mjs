// Host boundary for the server. The room store accepts turns into Boji's durable
// queue in append(), so the Electron session transport must never send them again.
function desktopOnly() {
  throw new Error('This Orca operation requires the desktop session host');
}
export {
  desktopOnly as requireStructuredHost,
  desktopOnly as botRunAdmission, desktopOnly as assertBotRunWanted,
  desktopOnly as resolveNewGroupRemoteMembers, desktopOnly as checkRemoteComputers,
  desktopOnly as resolveRemoteMembers, desktopOnly as startBotSession, desktopOnly as closeMemberChat,
  desktopOnly as publishMembershipRevocation, desktopOnly as removeBotGroupHome,
  desktopOnly as followNewBotGroupSeats,
  desktopOnly as indexFrozenBotGroupJournal, desktopOnly as settleDeadGroupMailTurns,
  desktopOnly as frozenBotGroupTurnItems,
  desktopOnly as presentBotGroupPageMessage,
  desktopOnly as lineageAncestors,
  desktopOnly as automationRunMemoryLabel, desktopOnly as isRemoteAskInFlight,
};

// GroupWeb already admitted and scoped attachments to the human post. Native
// desktop paths are deliberately not accepted as a second source of attachments.
export const getAgentSessionAttachmentStore = () => null;
export const getAgentSessionAttachmentClaimer = () => null;
export const botChatReads = () => ({ turnItems: desktopOnly });
export function deliverRemoteAsks(_groups, message, bodies) {
  if (message.remoteAsks?.length || bodies?.size) desktopOnly();
}

// Convert only the fixed transport hint in the upstream preamble. The quoted
// history and owner's original text are both opaque here.
export const BOT_ORCA_CLI = 'orca';
export function botMessageBody(text) {
  const hint = 'For tracked peer work, use ' + String.fromCharCode(96) +
    'orca orchestration send --to bot:<name> --type question|handoff' + String.fromCharCode(96) + '.';
  if (!text.slice(0, text.indexOf('<quoted_room_history>')).includes(hint)) desktopOnly();
  return text.replace(hint, 'For tracked peer work, use group_send with type question or handoff.');
}

// The coordinator's only transport target on this host is a bound Bot task.
export function sendAgentTurn({ kind, runtime, handle, turn }) {
  if (kind !== 'terminal' || turn?.purpose !== 'dispatch-preamble' || !turn.operationId ||
      typeof runtime?.deliverBotTask !== 'function') desktopOnly();
  return runtime.deliverBotTask(handle, turn.operationId);
}

// The desktop boot-id probe is optional. The Bot server owns no desktop PTYs.
export async function runProcess() { return desktopOnly(); }

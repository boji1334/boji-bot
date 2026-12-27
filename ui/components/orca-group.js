// The renderer is part of the same verified release as OrcaRoom. Map its
// desktop UI primitives and groups.update RPC onto this Preact host.
import { cloneElement, createContext, h } from 'preact';
import { useContext, useEffect, useId, useRef, useState } from 'preact/hooks';
import { html, Icon, Popover } from './ui.js';
import { BotAvatar } from './avatar.js';
import { failed } from '../lib/store.js';
import { fmtList, getLang, t, useLang } from '../lib/i18n.js';
import { reducedMotion } from '../design/motion.js';

// React adds px for numeric lengths. The web host uses Preact's DOM styles.
function renderElement(type, props, ...children) {
  if (typeof type === 'string' && props?.style) {
    const style = { ...props.style };
    for (const key of ['left', 'top', 'width', 'height', 'fontSize']) {
      if (typeof style[key] === 'number') style[key] = String(style[key]) + 'px';
    }
    props = { ...props, style };
  }
  return h(type, props, ...children);
}

const Popup = createContext(null);
const LegacyMode = createContext(false);
export function ReplyPicker({ view, recent, ...props }) {
  return h(LegacyMode.Provider, { value: recent }, h(view.BotGroupReplyPicker, props));
}
function PickerPopup({ open, onOpenChange, children }) {
  const anchor = useRef(null);
  return h(Popup.Provider, { value: { open, onOpenChange, anchor } }, children);
}
function Trigger({ children }) {
  const { open, onOpenChange, anchor } = useContext(Popup);
  return cloneElement(children, { buttonRef: anchor, 'aria-haspopup': 'dialog', 'aria-expanded': open,
    onClick: () => onOpenChange(!open) });
}
function Content({ children }) {
  const { open, onOpenChange, anchor } = useContext(Popup);
  const recent = useContext(LegacyMode);
  if (!open) return null;
  const hint = recent && h('div', { class: 'orca-legacy-mode' }, t('group.recentSpeaker'));
  return h(Popover, { anchor: anchor.current, class: 'orca-reply-menu', prefer: 'up', align: 'left', width: 240,
    label: children[0]?.props.children, onClose: () => onOpenChange(false) }, children[0], hint, children.slice(1));
}
function Button({ buttonRef, variant, size, className, ...props }) {
  return h('button', { type: 'button', ref: buttonRef, ...props });
}
function Input({ onChange, density, inset, className, ...props }) {
  return h('input', { ...props, class: 'field', onInput: onChange });
}
function Avatar({ bot, className }) {
  const size = className.includes('size-full') ? '100%' : className.includes('size-5') ? 20 : 26;
  return h(BotAvatar, { bot, size });
}
const icon = name => () => h(Icon, { name, size: 'sm' });
const views = new Map();
function connect({ bindGroupView, messages }) {
  function translate(key, fallback, params = {}) {
    const name = key.replace(/^bots\.groups\./, '');
    const value = messages[getLang()]?.[name] ?? messages.en[name] ?? fallback;
    return value.replace(/\{\{(\w+)\}\}/g, (_, field) => String(params[field] ?? ''));
  }
  const view = bindGroupView({
    h: renderElement, useState, useRef, useEffect, useId, translate, useTranslate: () => translate, useUiLanguageRevision: useLang,
    Button, Input, Popover: PickerPopup, PopoverTrigger: Trigger, PopoverContent: Content,
    Check: icon('check'), ChevronDown: icon('chevDown'), Search: icon('search'), Users: icon('users'),
    BotAvatar: Avatar, BotAvatarTile: ({ fallback }) => html`<span class="orca-more-faces">${fallback}</span>`,
    cn: (...classes) => classes.filter(Boolean).join(' '), botRefKey: bot => bot.id,
    readPrefersReducedMotion: reducedMotion, usePrefersReducedMotion: reducedMotion,
    useBotHostLabel: () => null, getTranslatedExecutionHostLabel: id => id,
    botErrorText: error => error.message, toast: { error: failed },
    callBotGroupRpc: async (room, method, { groupId, revision, replyMode }) => {
      if (method !== 'bots.groups.update' || groupId !== room.id) throw Error('Unexpected group operation');
      return room.saveReplyMode({ revision, replyMode });
    },
  });
  return { ...view, translate };
}

export function useOrcaGroupView(version) {
  const [loaded, setLoaded] = useState(null);
  useEffect(() => {
    let cancelled = false;
    const path = '/amb/api/groups/view.mjs' + (version ? '?v=' + encodeURIComponent(version) : '');
    if (!views.has(path)) views.set(path, import(path).then(connect));
    views.get(path).then(result => {
      if (!cancelled) setLoaded({ version, view: result });
    }).catch(() => {
      views.delete(path);
      if (!cancelled) failed(t('group.viewFailed'));
    });
    return () => { cancelled = true; };
  }, [version]);
  return loaded?.version === version ? loaded?.view : null;
}

export function OrcaMembers({ view, bots, picked, toggle, busy }) {
  const [query, setQuery] = useState('');
  const [lastPicked, setLastPicked] = useState('');
  const label = useId();
  const showFilter = bots.length >= view.FILTER_FROM;
  const visible = view.filterByName(bots, showFilter ? query : '', bot => bot.name);
  const selected = picked.map(id => bots.find(bot => bot.id === id)).filter(Boolean);
  return html`<div class="orca-members">
    <div class="orca-members-heading">
      <span id=${label}>${t('group.sheet.members')}</span>
      <span class="muted">${view.translate('bots.groups.picked', '{{count}} picked', { count: selected.length })}</span>
      <span class="orca-faces"><${view.BotGroupFaceCluster} members=${selected} compact /></span>
    </div>
    ${showFilter && html`<div class="orca-filter"><${view.BotPickFilter} value=${query} onChange=${setQuery} compact /></div>`}
    <${view.BotPickRows} role="group" labelledBy=${label} compact>
      ${visible.map(bot => html`<${view.BotGroupMemberRow} key=${bot.id} bot=${bot} purpose=${bot.description || null}
        on=${picked.includes(bot.id)} pop=${lastPicked === bot.id} disabled=${busy} showHost=${false} compact
        onToggle=${() => { setLastPicked(picked.includes(bot.id) ? '' : bot.id); toggle(bot.id); }} />`)}
      ${!visible.length && html`<span class="muted">${t('group.noMatch')}</span>`}
    <//>
  </div>`;
}

export function PeerLine({ view, event, text }) {
  if (!event || !view) return text;
  let message;
  if (event.kind === 'asked' || event.kind === 'told') {
    message = { author: { kind: 'owner' }, turns: [{ botName: event.to }], requester: { name: event.from, told: event.kind === 'told' } };
  } else if (event.kind === 'answers') {
    message = { author: { kind: 'bot', name: event.reader }, turns: [], answeredBy: { name: fmtList(event.peers) } };
  } else if (event.kind === 'paused') {
    message = { pausedAfter: event.count };
  } else return text;
  return h(view.BotGroupPeerRequestLine, { message });
}

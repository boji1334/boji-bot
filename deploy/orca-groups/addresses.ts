// Adapt Chinese punctuation and adjacent CJK text to upstream's address boundaries.
// The owner post and session transcript always retain their original spelling.
export function addresses(text: string, members: { name: string }[]): string {
  if (!text.includes('@')) return text;
  const candidates = [...members.map(m => m.name.trim()), '所有人', '全体成员', 'all', 'everyone']
    .filter(Boolean).sort((a, b) => b.length - a.length);
  return text.replace(/(?<![\w.@])@/gu, (at, offset: number) => {
    const tail = text.slice(offset + 1);
    const name = candidates.find(n => tail.slice(0, n.length).toLowerCase() === n.toLowerCase() &&
      !(/[a-z0-9_]$/i.test(n) && /^[a-z0-9_]/i.test(tail.slice(n.length))));
    if (!name) return at;
    return /\p{Script=Han}/u.test(text[offset - 1] ?? '') ? ' @' : '@';
  }).replace(/@(?:所有人|全体成员|all)(?=$|[^a-z0-9_])/giu, '@everyone')
    .replace(new RegExp('@(' + [...candidates, 'everyone'].map(n => n.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&')).join('|') + ')(?=[\\p{Script=Han}，。！？：；、）])', 'giu'), '@$1 ');
}

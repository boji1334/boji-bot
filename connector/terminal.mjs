/** Dependency-free terminal feedback. Protocol stdout and redirected logs stay clean. */
export function cleanText(value, secrets = []) {
  let text = String(value ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x1f\x7f]/g, ' ');
  for (const secret of secrets) if (secret) text = text.replaceAll(secret, '[redacted]');
  return text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@').replace(/Bearer\s+[\w.~-]+/gi, 'Bearer [redacted]');
}
export function createTerminal({ stream = process.stderr, env = process.env, now = Date.now, interval = 100, timers = globalThis } = {}) {
  const animated = !!stream.isTTY && !env.CI && env.TERM !== 'dumb' && !Object.hasOwn(env, 'NO_COLOR') && env.BOJI_NO_ANIMATION !== '1';
  const icons = env.TERM !== 'dumb' && env.BOJI_ASCII !== '1';
  const frames = icons ? ['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'] : ['|', '/', '-', '\\'];
  const secrets = [];
  let active;
  const safe = v => cleanText(v, secrets);
  const elapsed = start => ((now() - start) / 1000).toFixed(1) + 's';
  const clear = () => { if (active && animated) stream.write('\r\x1b[2K'); };
  function line(message, icon = '•') {
    clear();
    stream.write((icons ? icon : icon === '❌' ? '[!]' : icon === '✅' ? '[ok]' : '-') + ' ' + safe(message) + '\n');
    if (active && animated) active.render();
  }
  function begin(label, { step, total, icon = '🧩' } = {}) {
    if (active) throw Error('Finish the current terminal stage first');
    const title = (step ? `[${step}/${total}] ` : '') + safe(label);
    const start = now();
    let tick = 0, timer, finished = false;
    const task = { render() {
      const message = `${frames[tick++ % frames.length]} ${title} · ${elapsed(start)}`;
      const limit = Math.max(16, (stream.columns || 100) - 2);
      let width = 0, clipped = '';
      for (const ch of message) { width += ch.codePointAt(0) > 255 ? 2 : 1; if (width > limit - 1) { clipped += '…'; break; } clipped += ch; }
      stream.write('\r\x1b[2K' + clipped);
    } };
    active = task;
    if (animated) { task.render(); timer = timers.setInterval(() => task.render(), interval); timer.unref?.(); }
    else stream.write((icons ? icon : '>') + ' ' + title + '\n');
    function finish(ok, message) {
      if (finished) return;
      finished = true;
      if (timer) timers.clearInterval(timer);
      clear(); active = undefined;
      line(`${title}${message ? ' — ' + message : ''} (${elapsed(start)})`, ok ? '✅' : '❌');
    }
    return { succeed: message => finish(true, message), fail: message => finish(false, message) };
  }
  return {
    animated,
    secret(value) { if (value) secrets.push(String(value)); },
    info: message => line(message, 'ℹ️'),
    warn: message => line(message, '⚠️'),
    success: message => line(message, '✅'),
    error: message => line(message, '❌'),
    heading(message) { line(message, '🤖'); },
    begin,
    async task(label, fn, options) {
      const task = begin(label, options);
      try { const result = await fn(); task.succeed(); return result; }
      catch (e) { task.fail(); throw e; }
    },
  };
}

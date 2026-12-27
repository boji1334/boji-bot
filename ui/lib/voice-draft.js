// The recognizer revises a cumulative transcript. After an edit, only the
// untouched suffix belongs to it. Keep the original speech at the boundary
// even if a later partial temporarily retracts the corrected word.
function followingSpeech(spoken, suffix, transcript) {
  if (transcript.startsWith(spoken)) return transcript.slice(spoken.length);

  // A revised word may have a different length. Prefer the unchanged words
  // just after the edit when they uniquely identify the boundary.
  if (suffix.trim().length >= 2) {
    const at = transcript.indexOf(suffix);
    if (at >= 0 && at === transcript.lastIndexOf(suffix)) return transcript.slice(at);
  }

  // A new clause can reformat earlier steps, whitespace and punctuation.
  // Count spoken characters rather than slicing at a stale display offset.
  const formatting = /[\s，。！？、；：,.?!;:]/u; // i18n-ignore: input language
  let remaining = 0;
  for (const char of spoken) if (!formatting.test(char)) remaining++;
  let offset = 0;
  for (const char of transcript) {
    if (!remaining) break;
    if (!formatting.test(char)) remaining--;
    offset += char.length;
  }
  return transcript.slice(offset);
}

export function createVoiceDraft(initial) {
  let fixed = initial;
  let spoken = "";
  let suffix = "";
  let transcript = "";
  let value = initial;
  let checkpoint = initial;
  let separator = "";

  function edit(text, caret = 0) {
    if (text === value) return false;
    // Use the caret to disambiguate repeated words, e.g. deleting one “好”.
    let kept = 0;
    const limit = Math.min(value.length - fixed.length, text.length - caret);
    while (kept < limit && value.at(-1 - kept) === text.at(-1 - kept)) kept++;
    if (kept < value.length - fixed.length) {
      spoken = transcript.slice(0, transcript.length - kept);
      suffix = text.slice(text.length - kept);
    }
    fixed = text.slice(0, text.length - kept);
    value = text;
    // Cancel discards subsequent dictation but keeps deliberate corrections.
    checkpoint = spoken ? text : fixed;
    return true;
  }

  function recognize(text) {
    if (!transcript && !spoken) separator = fixed && !/\s$/.test(fixed) ? " " : "";
    transcript = text ? separator + text : "";
    let tail = followingSpeech(spoken, suffix, transcript);
    const cleared = fixed.trim() === initial.trim();
    if (spoken && (cleared || !fixed.trim() || /[\n，。！？,.?!]$/.test(fixed))) { // i18n-ignore: input language
      tail = tail.replace(/^[，。！？,.?!]+\s*/, ""); // i18n-ignore: input language
    }
    if (!fixed || /\s$/.test(fixed)) tail = tail.trimStart();
    else if (cleared && spoken.trim() && tail && !/^\s/.test(tail)) tail = " " + tail;
    value = fixed + tail;
    return value;
  }

  return {
    edit, recognize,
    get checkpoint() { return checkpoint; },
    get hasMessage() { return !!value.trim() && value.trim() !== initial.trim(); },
  };
}

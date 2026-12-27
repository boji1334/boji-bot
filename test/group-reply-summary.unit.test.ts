import { describe, expect, it } from 'vitest';
// @ts-expect-error Native browser projection.
import { savedGroupReplyParts } from '../ui/lib/group-live-reply.js';
// @ts-expect-error Original copy/clipboard projection.
import { shownText } from '../ui/lib/chat-timeline.js';
import { zh, en } from '../src/i18n/messages/runtime.js';
import ja from '../src/i18n/locales/ja/runtime.js';
import ko from '../src/i18n/locales/ko/runtime.js';
import ru from '../src/i18n/locales/ru/runtime.js';

describe('group reply summary boundary', () => {
  it('uses the persisted fields, independently of prose or Markdown, and preserves the original copy', () => {
    const notes = Array.from({length: 38}, (_, i) => `Update ${i + 1}: **done**`);
    const answer = 'Same opening as updates\n\n| Item | Result |\n| --- | --- |\n| A | 1 |';
    const row = { interim: notes, text: answer, steps: 817 }, before = shownText(row);
    expect(savedGroupReplyParts(row)).toEqual({notes, answer, hasSummary: true});
    expect(shownText(row)).toBe(before);
    expect(savedGroupReplyParts({...row, interim: [...notes, answer]})).toEqual({notes, answer, hasSummary: true});
  });
  it('leaves ordinary answers alone, separates answers after commands, and does not manufacture a result', () => {
    expect(savedGroupReplyParts({text: 'Hello'}).hasSummary).toBe(false);
    expect(savedGroupReplyParts({text: 'Hello', interim: ['Hello']}).hasSummary).toBe(false);
    expect(savedGroupReplyParts({text: 'Hello', steps: 2}).hasSummary).toBe(true);
    expect(savedGroupReplyParts({text: '', interim: ['done'], steps: 8})).toEqual({notes:['done'],answer:'',hasSummary:false});
    expect(savedGroupReplyParts({text: '  ', steps: 8}).hasSummary).toBe(false);
    expect(savedGroupReplyParts({text: 'Unconfirmed', steps: 8, live: true}).hasSummary).toBe(false);
    expect(savedGroupReplyParts({kind: 'error', text: 'Failure', interim: ['before']})).toEqual({notes:['before'],answer:'',hasSummary:false});
  });
  it('does not label stored runtime stop and no-reply notices as a summary in any supported locale', () => {
    for (const dict of [zh, en, ja, ko, ru]) {
      if (typeof dict.stoppedByUser !== 'string') throw new Error('Expected a plain stop notice');
      const stop = dict.stoppedByUser.replace('{d}', '12').replace('{restarted}', '');
      for (const text of [stop,dict.doneNoText,dict.jobDoneNoText]) {
        expect(savedGroupReplyParts({text, interim:['previous'], steps:3})).toEqual({notes:['previous'],answer:text,hasSummary:false});
      }
    }
    expect(savedGroupReplyParts({text:'已中止旧作业，新作业的最终结果如下。',interim:['a']}).hasSummary).toBe(true);
  });
});

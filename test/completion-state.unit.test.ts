import{describe,it,expect}from'vitest';
// @ts-expect-error Pure browser-independent reducer.
import{successfulReply,createCompletionTracker}from'../ui/lib/completion-state.js';
const task=(key:string,at=1)=>({id:'a',botId:'bot',title:'Goal',updatedAt:at,stage:{key,group:key==='ready'||key==='stopped'?'ended':key==='failed'||key.startsWith('needs')?'needs':'working'}});
describe('completion notifications require real terminal evidence',()=>{
 it('does not replay old completed tasks after a reload',()=>{expect(createCompletionTracker().tasks([task('ready')])).toEqual([]);});
 it('emits a goal completion only for ready and deduplicates further polls',()=>{const c=createCompletionTracker();c.tasks([task('working')]);expect(c.tasks([task('ready',2)])).toMatchObject([{kind:'goal',botId:'bot',taskId:'a'}]);expect(c.tasks([task('ready',3)])).toEqual([]);});
 it.each(['stopped','working/queued','working/asking'])('never calls %s a completed goal',key=>{const c=createCompletionTracker();c.tasks([task('working')]);expect(c.tasks([task(key,2)])).toEqual([]);});
 it.each(['failed','needs-you/answer','needs-you/budget'])('marks %s as attention, not success',key=>{const c=createCompletionTracker();c.tasks([task('working')]);expect(c.tasks([task(key,2)])).toMatchObject([{kind:'attention'}]);});
 it('does not infer completion from a missing task or a partial bot snapshot',()=>{const c=createCompletionTracker();c.tasks([task('working')]);expect(c.tasks([])).toEqual([]);expect(c.tasks([task('working',3)])).toEqual([]);});
 it('busy to idle only requests verification, it never emits success',()=>{const c=createCompletionTracker();expect(c.agent({busy:['b']},10000)).toEqual([]);expect(c.agent({busy:[]},11000)).toEqual([{botId:'b',since:7000}]);expect(c.agent({busy:[]},12000)).toEqual([]);});
 it.each(['⚠️ network error','已中止（处理了 1 分钟）。','Stopped (ran for 2 minutes).','Partial answer\n\n（已中止）','Partial answer (stopped)'])('rejects errors and user cancellations: %s',content=>{expect(successfulReply({id:1,role:'assistant',createdAt:20,content},10)).toBe(false);});
 it('rejects user messages, empty answers and stale historical answers',()=>{expect(successfulReply({id:1,role:'user',createdAt:20,content:'hello'},10)).toBe(false);expect(successfulReply({id:1,role:'assistant',createdAt:20,content:''},10)).toBe(false);expect(successfulReply({id:1,role:'assistant',createdAt:9,content:'old'},10)).toBe(false);});
 it('recognizes a saved reply without treating its prose as a goal result',()=>{expect(successfulReply({id:2,role:'assistant',createdAt:20,content:'The goal is still running.'},10)).toBe(true);});
});

import {describe,it,expect} from 'vitest';
// @ts-expect-error Browser-native projection without runtime dependencies.
import {conversationWork} from '../ui/lib/conversation-work.js';
// @ts-expect-error Browser-native projection.
import {activityUpdatedAt} from '../ui/lib/task-progress.js';
describe('current conversation task projection',()=>{
 const task={createdAt:10,updatedAt:100,latest:'previous failed experiment',live:{since:1000}},run={id:'new-run',startedAt:1000};
 it('does not present a previous run report as the current progress',()=>{const p=conversationWork(task,run,[],2000);expect(p.notes).toEqual([]);expect(p.reportIsCurrent).toBe(false);});
 it('uses public summaries but never publishes private model reasoning',()=>{const p=conversationWork(task,run,[{id:'old',at:500,kind:'model',status:'ok',summary:'old public text'},{id:'new',at:1100,kind:'model',status:'ok',summary:'Checked three existing checkpoints',output:'PRIVATE_REASONING_CONTENT'}],2000);expect(p.notes).toEqual(['Checked three existing checkpoints']);expect(JSON.stringify(p.notes)).not.toContain('PRIVATE_REASONING_CONTENT');expect(p.steps).toHaveLength(1);});
 it('accepts reports from the current run and labels silence without inventing work',()=>{const p=conversationWork({...task,updatedAt:1200,latest:'Validation is waiting for the current job'},run,[],125000);expect(p.reportIsCurrent).toBe(true);expect(p.notes).toEqual(['Validation is waiting for the current job']);expect(p.quiet).toBe(true);});
 it('counts fresh streamed updates on a still-running command',()=>{const steps=[{at:1000,updatedAt:9000,status:'running',kind:'tool'}];expect(activityUpdatedAt(steps)).toBe(9000);expect(conversationWork(task,run,steps,120000).quiet).toBe(false);});
 it('does not present generic tool-call or thinking labels as assistant feedback',()=>{const steps=['调用：exec_command','调用了: exec_command','仅思考','Thinking only','Calls: exec_command'].map((summary,i)=>({id:String(i),kind:'model',status:'ok',summary,at:1100+i}));expect(conversationWork(task,run,steps,2000).notes).toEqual([]);});
});

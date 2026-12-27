import { describe, expect, it } from 'vitest';
// @ts-expect-error Browser-native modules.
import { createGroupFollowups, groupTurnSegments, groupItemOrder, mergeGroupTurn } from '../ui/lib/group-live-reply.js';
const q=(mid:number,at:number,text=`Q${mid}`)=>({id:`m${mid}`,mid,at,text,role:'user',conv:'group:test'});
const op=(id:string,at:number,status='running')=>({id,kind:'tool',title:'bash',at,status});
const bot=(turnId='T1',startedAt=100)=>({live:true,id:'live'+turnId,turnId,botId:'b',conv:'b:web:group:test',afterMessageId:1,at:startedAt,startedAt});
const record = ()=>{const map=new Map();return {getItem:(k:string)=>map.get(k),setItem:(k:string,v:string)=>map.set(k,v),removeItem:(k:string)=>map.delete(k)};};
const describeRows=(turn:any)=>groupTurnSegments(turn).map((p:any)=>[p.anchorMid??null,p.segmentRows.map((r:any)=>r.group?.id??r.message?.text??r.reply?.text??r.text)]);

describe('group follow-up boundaries',()=>{
  it('keeps the old command in place, splits a growing answer twice, and routes new operations after the right question',()=>{
    const track=createGroupFollowups('g',record());const q2=q(2,150),q3=q(3,200);
    const before={...bot(),text:'A',textAt:110,activity:[op('one',125)],files:[{path:'one'}],prompts:[{requestId:'P'}]};
    track.beforePost([before],1,q2.text);track.history([q2]);
    const [middle]=track.observe([{...before,text:'AB',activity:[op('one',125,'ok'),op('two',160)],files:[...before.files,{path:'two'}]}]);
    track.beforePost([middle],2,q3.text);track.history([q2,q3]);const [end]=track.observe([{...middle,text:'ABC',activity:[...middle.activity,op('three',210)]}]);
    expect(describeRows(end)).toEqual([[null,['A','one']],[2,['B','two']],[3,['C','three']]]);
    const parts=groupTurnSegments(end);expect(parts.filter((p:any)=>!p.historyPart)).toHaveLength(1);
    expect(parts.flatMap((p:any)=>p.prompts)).toEqual([{requestId:'P'}]);expect(parts.map((p:any)=>p.files.map((f:any)=>f.path))).toEqual([['one'],['two'],[]]);
    expect([q2,q3,...parts,bot('fresh',205)].sort(groupItemOrder).map(i=>i.id)).toEqual(['liveT1','m2','liveT1:after:2','m3','liveT1:after:3','livefresh']);
  });
  it('rebuilds a timestamped snapshot and keeps offsets across page reload without persisting body text or paths',()=>{
    const store=record(), t=createGroupFollowups('g',store), user=q(2,150);
    const turn={...bot(),assistantMessages:[{id:'native',turnId:'120',at:120,timelineAt:120,text:'prefix-original',status:'streaming',phase:'commentary'}],files:[{path:'/private/example'}]};
    t.history([user]);t.observe([turn]);const later={...turn,assistantMessages:[{...turn.assistantMessages[0],text:'prefix-original and suffix'}],activity:[op('late',170)]};
    const recovered=createGroupFollowups('g',store);recovered.history([user]);expect(describeRows(recovered.observe([later])[0])).toEqual([[null,['prefix-original']],[2,[' and suffix','late']]]);
    const canonical={...turn,assistantMessages:[],interim:['prefix-original and suffix'],interimMarks:[{at:120}]};expect(describeRows(recovered.observe([canonical])[0])).toEqual([[null,['prefix-original']],[2,[' and suffix']]]);
    const saved=store.getItem('boji:group-followups:1:g');expect(saved).not.toMatch(/prefix-original|private|Q2/);
    const other=createGroupFollowups('other',store);other.history([user]);expect(describeRows(other.observe([later])[0])).toEqual([[null,['prefix-original and suffix']],[2,['late']]]);
  });
  it('handles legacy untimed rows, non-append replacements, collisions and real new turns without fabricating history',()=>{
    const t=createGroupFollowups('g',record());const user=q(2,150);const old={...bot(),text:'draft',interim:['old note'],activity:[op('existing',120)]};t.history([user]);const [seamed]=t.observe([old]);
    const changed={...seamed,text:'new final',interim:['old note','fresh note'],activity:[op('existing',120,'ok'),op('new',150)]};expect(describeRows(changed)).toEqual([[null,['old note','existing']],[2,['fresh note','new','new final']]]);
    const fresh=bot('new',150);expect(t.observe([fresh])).toEqual([fresh]);
    const noRows={...bot('empty'),text:'',activity:[]};expect(describeRows(t.observe([noRows])[0])).toEqual([[2,[]]]);
  });
  it('keeps parallel turns separate and labels only confirmed saved receipts',()=>{
    const store=record(),t=createGroupFollowups('g',store),user=q(7,155);const a={...bot(),text:'old A final',textAt:110};const b={...bot('B',120),botId:'b2',conv:'other',text:'B',textAt:122};t.history([user]);const [ar,br]=t.observe([a,b]);
    expect(describeRows(ar)[0][1]).toEqual(['old A final']);expect(describeRows(br)[0][1]).toEqual(['B']);
    const saved={...a,mid:8,at:175,role:'assistant'}, freshSaved={...saved,mid:12,at:200,text:'new answer'};
    t.settle(ar,[saved,freshSaved], [{...bot('new',180),afterMessageId:8}]);expect(t.previousResult(saved)).toBe(true);expect(t.previousResult(freshSaved)).toBe(false);
    expect(t.previousResult({...saved,mid:9,groupSourceId:1})).toBe(true);
    expect(createGroupFollowups('g',store).previousResult(saved)).toBe(true);
    expect(mergeGroupTurn([ar],{id:'T1',botId:'b',conversationId:a.conv,startedAt:100,text:a.text,afterMessageId:1})[0].followups[0].mid).toBe(7);
  });
});

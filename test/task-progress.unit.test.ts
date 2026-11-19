import {describe,it,expect}from'vitest';
// @ts-expect-error Browser-native projection.
import {currentTaskRun,activityUpdatedAt}from'../ui/lib/task-progress.js';
describe('task execution evidence',()=>{
 it('chooses the live run without confusing old failures with current work',()=>{
  const runs=[{id:'older',state:'ended',startedAt:10},{id:'active',state:'running',startedAt:20},{id:'other',state:'running',startedAt:30}];
  expect(currentTaskRun({live:{runId:'active'}},runs).id).toBe('active');expect(currentTaskRun({},runs).id).toBe('other');expect(runs[0].id).toBe('older');
 });
 it('never invents an active run from a task title, report or old completed run',()=>{
  expect(currentTaskRun({latest:'GPU is running'},[{id:'finished',state:'ended',startedAt:10}])).toBeNull();
  expect(currentTaskRun({},[])).toBeNull();
 });
 it('reports actual operation timestamps instead of treating the task start as a heartbeat',()=>{
  expect(activityUpdatedAt([{at:100,status:'ok',ms:50},{at:200,status:'running',ms:99999}])).toBe(200);
  expect(activityUpdatedAt([{at:100,status:'ok',ms:150},{at:200,status:'ok',ms:3}])).toBe(250);expect(activityUpdatedAt([])).toBe(0);
 });
});

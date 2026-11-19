import{describe,it,expect}from'vitest';
// @ts-expect-error Native browser projection.
import{operationPreview}from'../ui/lib/reply-process.js';
describe('readable command summaries preserve the actual records',()=>{
 it('shortens the PowerShell invocation but leaves its full data untouched',()=>{const summary='"C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command "Get-Content report.md"',step={kind:'tool',title:'bash',summary};expect(operationPreview(step)).toBe('Get-Content report.md');expect(step.summary).toBe(summary);});
 it('does not treat a command name ending in -command as an invocation flag',()=>{expect(operationPreview({kind:'tool',title:'bash',summary:'fixture-command post-hint'})).toBe('fixture-command post-hint');});
 it('leaves non-command tool arguments verbatim',()=>{const summary='Search: -Command reference';expect(operationPreview({kind:'tool',title:'webSearch',summary})).toBe(summary);});
 it('shows the real UTF-8 command inside a connector launcher without changing the record',()=>{
  const command='Get-Content 报告.json; Get-Process -Id 34988',encoded=Buffer.from(JSON.stringify({command,session:'fixture'})).toString('base64');
  const step={kind:'tool',title:'bash',summary:'"powershell.exe" -Command "& node codex-command…',input:JSON.stringify({command:`& 'node.exe' 'C:\\connector\\codex-command.mjs' '${encoded}'`})},before=JSON.stringify(step);
  expect(operationPreview(step)).toBe(command);expect(JSON.stringify(step)).toBe(before);
 });
 it('keeps the original summary for malformed connector arguments',()=>{
  expect(operationPreview({kind:'tool',title:'bash',summary:'original',input:'not-json'})).toBe('original');
 });
});

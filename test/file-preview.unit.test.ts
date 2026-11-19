import{describe,it,expect}from'vitest';
// @ts-expect-error Browser-native helper.
import{isMarkdownFile,readPreview}from'../ui/lib/file-preview.js';
describe('delivered Markdown preview',()=>{
 it('recognizes Markdown extensions without treating arbitrary files as Markdown',()=>{expect(isMarkdownFile({name:'计划.MD'})).toBe(true);expect(isMarkdownFile({name:'report.markdown'})).toBe(true);expect(isMarkdownFile({name:'weights.pt'})).toBe(false);});
 it('decodes split UTF-8 characters while streaming and removes the BOM',async()=>{const bytes=new TextEncoder().encode('\uFEFF# 三种子结果'),stream=new ReadableStream({start(c){c.enqueue(bytes.slice(0,5));c.enqueue(bytes.slice(5,9));c.enqueue(bytes.slice(9));c.close();}});expect(await readPreview(new Response(stream))).toBe('# 三种子结果');});
 it('rejects large declared or streamed bodies before rendering',async()=>{await expect(readPreview(new Response('x',{headers:{'content-length':'3000000'}}))).rejects.toThrow('PREVIEW_SIZE');await expect(readPreview(new Response(new Uint8Array(2*1024*1024+1)))).rejects.toThrow('PREVIEW_SIZE');});
 it('retains HTTP failures and respects cancellation',async()=>{await expect(readPreview(new Response('failure',{status:403}))).rejects.toThrow('HTTP 403');const ac=new AbortController();ac.abort();await expect(readPreview(new Response('abc'),ac.signal)).rejects.toMatchObject({name:'AbortError'});});
});

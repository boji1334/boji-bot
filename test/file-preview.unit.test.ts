import{describe,it,expect,vi}from'vitest';
// @ts-expect-error Browser-native helper.
import{canPreviewDraft,isMarkdownFile,previewDraftAttachment,previewKind,readPreview,readPreviewBytes}from'../ui/lib/file-preview.js';
describe('delivered Markdown preview',()=>{
 it('recognizes Markdown extensions without treating arbitrary files as Markdown',()=>{expect(isMarkdownFile({name:'计划.MD'})).toBe(true);expect(isMarkdownFile({name:'report.markdown'})).toBe(true);expect(isMarkdownFile({name:'weights.pt'})).toBe(false);});
 it('decodes split UTF-8 characters while streaming and removes the BOM',async()=>{const bytes=new TextEncoder().encode('\uFEFF# 三种子结果'),stream=new ReadableStream({start(c){c.enqueue(bytes.slice(0,5));c.enqueue(bytes.slice(5,9));c.enqueue(bytes.slice(9));c.close();}});expect(await readPreview(new Response(stream))).toBe('# 三种子结果');});
 it('rejects large declared or streamed bodies before rendering',async()=>{await expect(readPreview(new Response('x',{headers:{'content-length':'3000000'}}))).rejects.toThrow('PREVIEW_SIZE');await expect(readPreview(new Response(new Uint8Array(2*1024*1024+1)))).rejects.toThrow('PREVIEW_SIZE');});
 it('retains HTTP failures and respects cancellation',async()=>{await expect(readPreview(new Response('failure',{status:403}))).rejects.toThrow('HTTP 403');const ac=new AbortController();ac.abort();await expect(readPreview(new Response('abc'),ac.signal)).rejects.toMatchObject({name:'AbortError'});});
});

describe('spreadsheet attachment dispatch and limits', () => {
  it('recognizes xlsx without treating old Excel or ZIP as the same format', () => {
    expect(previewKind({name: '实验表.XLSX'})).toBe('xlsx');
    expect(previewKind({name: 'old.xls'})).toBe('details');
    expect(previewKind({name: 'reports.zip'})).toBe('zip');
  });
  it('bounds actual member expansion even without a declared content length', async () => {
    const stream = new ReadableStream({start(controller) { controller.enqueue(Uint8Array.of(1, 2, 3)); controller.close(); }});
    await expect(readPreviewBytes(new Response(stream), undefined, 2)).rejects.toThrow('PREVIEW_SIZE');
  });
});


describe("composer attachment preview", () => {
  it("opens the selected local bytes, not a conversation path or a filename lookup", () => {
    const bus = new EventTarget(); const selections: CustomEvent[] = [];
    bus.addEventListener("amb-file-preview", e => selections.push(e as CustomEvent));
    vi.stubGlobal("window", bus);
    try {
      const a = new File(["a"], "same.txt", {type:"text/plain"});
      const b = new File(["b"], "same.txt", {type:"text/plain"});
      const opener = {};
      previewDraftAttachment({id:"a",file:a}, opener); previewDraftAttachment({id:"b",file:b}, opener);
      expect(selections.map(e=>e.detail.draftId)).toEqual(["a","b"]);
      expect(selections[0].detail.localFile).toBe(a); expect(selections[1].detail.localFile).toBe(b);
      expect(selections[1].detail.opener).toBe(opener); expect(selections[1].detail).not.toHaveProperty("conv");
      for (const item of [null,{file:{name:"x"}},{file:a,pending:true},{file:a,missing:true}]) {
        expect(canPreviewDraft(item)).toBe(false); previewDraftAttachment(item,opener);
      }
      expect(selections).toHaveLength(2);
    } finally { vi.unstubAllGlobals(); }
  });
  it("dispatches Office documents to their text readers; SVG and HTML remain text", () => {
    for (const [file,kind] of [["note.DOCX","docx"],["slides.PPTX","pptx"],["draft.html","text"],["drawing.svg","text"],["old.doc","details"]]) {
      expect(previewKind({name:file})).toBe(kind);
    }
  });
});

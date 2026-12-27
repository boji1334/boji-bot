// Browser contract shared by the local app regression and the read-only release checks.
import assert from 'node:assert/strict';
import {previewWorkbookFixture, zipPreviewParts} from './lib/preview-workbook-fixture.mjs';

const relNS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const rels = (kind, target) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${relNS}/${kind}" Target="${target}"/></Relationships>`;
function officeFile(slides) {
  const part = slides ? 'ppt/presentation.xml' : 'word/document.xml';
  const parts = {'_rels/.rels': rels('officeDocument', part)};
  if (slides) {
    parts[part] = `<p:presentation xmlns:p="urn:ppt" xmlns:r="${relNS}"><p:sldIdLst><p:sldId id="256" r:id="r1"/></p:sldIdLst></p:presentation>`;
    parts['ppt/_rels/presentation.xml.rels'] = rels('slide','slides/slide1.xml');
    parts['ppt/slides/slide1.xml'] = '<p:sld xmlns:p="urn:ppt" xmlns:a="urn:draw"><p:cSld><a:p><a:r><a:t>Slide fixture 123</a:t></a:r></a:p></p:cSld></p:sld>';
  } else {
    parts[part] = '<w:document xmlns:w="urn:word"><w:body><w:p><w:r><w:t>Word fixture 456</w:t></w:r></w:p></w:body></w:document>';
  }
  return zipPreviewParts(parts);
}
function pdfFile() {
  let s='%PDF-1.4\n'; const offsets=[0];
  for (const [i,body] of ['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 240] >>'].entries()) {
    offsets.push(Buffer.byteLength(s));s+=`${i+1} 0 obj\n${body}\nendobj\n`;
  }
  const at=Buffer.byteLength(s);return Buffer.from(s+`xref\n0 4\n0000000000 65535 f \n${offsets.slice(1).map(v=>String(v).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${at}\n%%EOF`);
}

// 'open' changes the hash inside the existing isolated browser context. No send action is used.
export async function checkDraftAttachmentPreview({page,open,mark}) {
  const composer = page.locator('.composer'); const area=composer.locator('textarea');
  const card=name=>composer.locator('.composer-attachment').filter({has:page.getByText(name,{exact:true})});
  const openButton=name=>card(name).locator('button.attachment-open');
  const panel=page.locator('.file-preview'); const close=panel.locator('.file-preview-head button');
  const input=composer.locator('input[type=file]'); const name='draft-preview-image.png', duplicate='draft-preview-repeat.txt';
  const findText = (selector,text)=>panel.locator(selector).getByText(text,{exact:true}).waitFor();
  const count=async n=>{await page.waitForFunction(count=>document.querySelectorAll('.composer .composer-attachment').length===count,n);};
  const textFile=(n,s,m='text/plain')=>({name:n,mimeType:m,buffer:Buffer.from(s)});
  const check=async (label,ok=true)=>{assert(ok,label);mark(label)};
  for (const kind of ['chat','group']) {
    await open(kind);await count(0);const text=`preview fixture (${kind}) — keep my draft`;
    await area.fill(text);
    await area.evaluate(async(e,name)=>{
      const c=document.createElement('canvas');c.width=96;c.height=52;const g=c.getContext('2d');g.fillStyle='#72b59e';g.fillRect(0,0,96,52);
      const png=await new Promise(resolve=>c.toBlob(resolve,'image/png'));const files=new DataTransfer();files.items.add(new File([png],name,{type:'image/png'}));
      if(e.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:files})))throw Error('Paste handler did not accept the image');
    },name);
    const thumb=card(name).locator('.attachment-open img');await thumb.click();const image=panel.locator('img.file-preview-image');await image.waitFor();
    const owned=await image.getAttribute('src'),thumbnail=await thumb.getAttribute('src');
    await check(kind+': clicking a pasted thumbnail shows the correct original pixels',await image.evaluate(el=>el.naturalWidth===96&&el.naturalHeight===52)&&owned.startsWith('blob:')&&owned!==thumbnail);
    await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});await count(1);
    await page.waitForFunction(url=>window.__previewRevokes?.has(url),owned);
    await check(kind+': Esc retains composer text', await area.inputValue()===text);
    await check(kind+': Esc retains the original thumbnail', await thumb.evaluate(el=>el.naturalWidth===96&&!window.__previewRevokes.has(el.src)));
    await page.waitForFunction(()=>document.activeElement?.matches('.composer .attachment-open'));
    await check(kind+': Esc returns focus to the preview button');
    await card(name).getByText(name,{exact:true}).click();await image.waitFor();await close.click();await panel.waitFor({state:'detached'});
    await openButton(name).focus();await page.keyboard.press('Enter');await image.waitFor();await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});
    await check(kind+': filename and keyboard Enter open the preview without sending');
    await input.setInputFiles([textFile(duplicate,'First copy in '+kind),textFile(duplicate,'Second copy in '+kind)]);await count(3);
    await openButton(duplicate).nth(0).click();await findText('.file-preview-body','First copy in '+kind);
    await openButton(duplicate).nth(1).click();await findText('.file-preview-body','Second copy in '+kind);
    await card(duplicate).nth(0).locator('.attachment-remove').click();await count(2);await findText('.file-preview-body','Second copy in '+kind);
    await card(duplicate).locator('.attachment-remove').click();await count(1);await panel.waitFor({state:'detached'});
    await check(kind+': duplicate names have independent previews; removing affects only the intended file',await area.inputValue()===text);
    await page.reload({waitUntil:'domcontentloaded'});await thumb.waitFor();await openButton(name).click();await image.waitFor();
    await check(kind+': a restored pending attachment can be previewed after reload',await area.inputValue()===text&&await image.evaluate(el=>el.naturalWidth===96));
    const other=kind==='chat'?'group':'chat';await open(other);await panel.waitFor({state:'detached'});await check(kind+': a different conversation does not inherit the panel or file',await card(name).count()===0);
    await open(kind);await thumb.waitFor();await page.setViewportSize({width:390,height:844});await openButton(name).tap();await image.waitFor();
    await page.waitForFunction(()=>{const b=document.querySelector('.file-preview')?.getBoundingClientRect();return b&&b.x>=-1&&b.right<=innerWidth+1&&b.width>280});
    await check(kind+': tap opens a mobile drawer that fits the screen');
    await close.tap();await panel.waitFor({state:'detached'});await card(name).locator('.attachment-remove').tap();await count(0);
    await check(kind+': mobile removal alone never opens a preview; unsent text is intact',await area.inputValue()===text&&await panel.count()===0);
    await area.fill('');await page.setViewportSize({width:1440,height:950});
  }
  await open('chat');await count(0);
  const raw='<strong>fixture markup, shown literally</strong>';
  const files=[textFile('draft-preview.xlsx',previewWorkbookFixture(),'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
    textFile('draft-preview.docx',officeFile(false),'application/vnd.openxmlformats-officedocument.wordprocessingml.document'),
    textFile('draft-preview.pptx',officeFile(true),'application/vnd.openxmlformats-officedocument.presentationml.presentation'),
    textFile('draft-preview.html',raw,'text/html'),textFile('draft-preview.zip',zipPreviewParts({'inside.txt':'archive fixture'}),'application/zip'),
    textFile('draft-preview.csv','header,count\nwidgets,21','text/csv'),textFile('draft-preview.md','# Draft heading\n\nA paragraph.','text/markdown'),textFile('draft-preview.pdf',pdfFile(),'application/pdf')];
  await input.setInputFiles(files);await count(8);
  for(const [ext,label] of [['xlsx','合成汇总'],['docx','Word fixture 456'],['pptx','Slide fixture 123'],['html',raw],['zip','inside.txt'],['csv','widgets'],['md','Draft heading']]) {
    await card('draft-preview.'+ext).getByText('draft-preview.'+ext,{exact:true}).click();await findText('.file-preview-body',label);
    if(ext==='html')assert.equal(await panel.locator('.file-preview-text strong').count(),0);
    if(ext==='xlsx'){const picker=panel.locator('select');await picker.selectOption({label:'逐种子记录'});await findText('.file-preview-body','记录 1');}
    await check('Local '+ext+' content is readable');
  }
  await openButton('draft-preview.pdf').click();const viewer=await page.evaluate(()=>navigator.pdfViewerEnabled===true);
  if(viewer){await panel.locator('iframe[src^="blob:"]').waitFor();}else await panel.locator('.file-preview-details').waitFor();
  await check('Local PDF uses a blob viewer when supported; otherwise shows explicit file details');
  await close.click();for(const file of files){await card(file.name).locator('.attachment-remove').click();}await count(0);
  await input.setInputFiles(textFile('draft-preview.bin',Buffer.from([4,3,2,1]),'application/octet-stream'));await openButton('draft-preview.bin').click();await panel.locator('.file-preview-details').waitFor();
  await check('Unsupported format displays details without navigating or sending');await close.click();await card('draft-preview.bin').locator('.attachment-remove').click();await count(0);
}

// Run directly with: node scripts/test-draft-attachment-preview-browser.mjs [built-UI-directory]
// Importers (including a read-only deployment check) may reuse just the interaction contract above.
if (process.argv[1] && (await import('node:url')).pathToFileURL(process.argv[1]).href === import.meta.url) {
  const {default:fs}=await import('node:fs'),{default:path}=await import('node:path'),{tmpdir}=await import('node:os'),{pathToFileURL}=await import('node:url');
  const {chromium}=await import(process.env.BOJI_PLAYWRIGHT_MODULE ? pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href : 'playwright');
  const {App}=await import('../dist/src/app.js'),{loadConfig}=await import('../dist/src/config.js');
  const ui=path.resolve(process.argv[2]||process.env.BOJI_DRAFT_UI_DIR||'build/web-ui');assert(fs.existsSync(path.join(ui,'index.html')),'Build the web UI or pass its directory');
  process.env.AMB_CATALOG='off';process.env.AMB_PWSH_AUTO_INSTALL='0';const token='local-draft-preview-fixture';
  const app=new App(loadConfig({dataDir:fs.mkdtempSync(path.join(tmpdir(),'boji-draft-attachment-preview-')),env:{AMB_AGENT:'off',AMB_UI_PORT:'0',AMB_UI_TOKEN:token,AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture',AMB_DEFAULT_MODEL:'fixture'}}),{printQrToTerminal:false});
  let browser;try{
    for(const id of ['default','companion'])app.store.createBot({id,name:id,defaultModel:'fixture'});
    const ids={chat:'default',group:app.store.createGroup('Preview fixtures', ['default','companion']).id};await app.start();const origin=new URL(app.web.url).origin;
    browser=await chromium.launch({headless:true});const ctx=await browser.newContext({hasTouch:true,serviceWorkers:'block',viewport:{width:1440,height:950}});await ctx.request.get(origin+'/?token='+token);
    await ctx.addInitScript(()=>{localStorage.setItem('amb-lang','zh-CN');const revoked=window.__previewRevokes=new Set(),revoke=URL.revokeObjectURL.bind(URL);URL.revokeObjectURL=url=>{revoked.add(String(url));return revoke(url);};});
    const writes=[],errors=[];let reads=0;await ctx.route('**/*',r=>{const req=r.request(),u=new URL(req.url());if(['blob:','data:'].includes(u.protocol))return r.continue();if(u.origin!==origin)return r.abort();if(!['GET','HEAD'].includes(req.method())){writes.push(u.pathname);return r.abort();}if(u.pathname.endsWith('/file')){reads++;return r.abort();}if(u.pathname==='/'||u.pathname.startsWith('/amb/static/built/'))return r.fulfill({path:path.join(ui,u.pathname==='/'?'index.html':u.pathname.slice('/amb/static/'.length))});return r.continue();});
    const page=await ctx.newPage();page.setDefaultTimeout(12000);page.on('pageerror',e=>errors.push(e.message));const open=async kind=>{const hash='/'+kind+'/'+ids[kind];if(page.url()==='about:blank')await page.goto(origin+'/#'+hash,{waitUntil:'domcontentloaded'});else await page.evaluate(h=>{location.hash=h},hash);await page.locator(`[data-screen="${kind}"] .composer textarea`).waitFor();};
    await checkDraftAttachmentPreview({page,open,mark:name=>console.log('ok:',name)});assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);assert.equal(reads,0);console.log('No upload, send, or attachment API request.');
  }finally{await browser?.close();await app.stop();}
}

import {previewWorkbookFixture} from './lib/preview-workbook-fixture.mjs';
import fs from 'node:fs';import path from 'node:path';import os from 'node:os';import assert from 'node:assert/strict';import{pathToFileURL}from'node:url';import{App}from'../dist/src/app.js';import{loadConfig}from'../dist/src/config.js';
const{chromium}=await import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE)),out=process.env.BOJI_FILE_REPORT_DIR||'build/sculpt-preview-20261117/file-browser',ui=process.env.BOJI_FILE_UI_DIR||'build/web-ui';fs.mkdirSync(out,{recursive:true});const report={ok:false,checks:[],errors:[],writes:[]},check=(s,v=true)=>{assert(v,s);report.checks.push(s);};let app,browser,page,fail=false;
const csv = 'seed,label,note\r\n3440,"defect, A","line 1\nline ""2"""' + '\r\n';
const zip = Buffer.from('UEsDBBQAAAAIAA0Kc13/q2/nDwAAAA0AAAAWAAAAcmVwb3J0cy9zZWVkLTM0NDAuanNvbqtWynUMULIyM9YzsagFAFBLAwQUAAAICAANCnNdeQIaggoAAAAIAAAAEgAAAHJlcG9ydHMv57uT5p6cLmNzditOTU3RyXUMAABQSwECFAAUAAAACAANCnNd/6tv5w8AAAANAAAAFgAAAAAAAAAAAAAAgAEAAAAAcmVwb3J0cy9zZWVkLTM0NDAuanNvblBLAQIUABQAAAgIAA0Kc115AhqCCgAAAAgAAAASAAAAAAAAAAAAAACAAUMAAAByZXBvcnRzL+e7k+aenC5jc3ZQSwUGAAAAAAIAAgCEAAAAfQAAAAAA', 'base64');
const figureMath = String.raw`\[
\Delta = \mathrm{candidate}-\mathrm{reference}
\]`;
const formulaDocument = [
  '# 公式预览',
  String.raw`行内 $x_i$ 与 \(y^2\)。`,
  figureMath,
  String.raw`$$\frac{1}{2}$$`,
  String.raw`行内 \(\includegraphics{https://example.invalid/image.png}\)`,
  String.raw`错误公式 \(\unsupportedFormula{x}\)。`,
].join('\n\n');
const imageWidth = 900, imageHeight = 500;
const previewImage = Buffer.alloc(54 + imageWidth * imageHeight * 3, 0x68);
previewImage.fill(0, 0, 54);
previewImage.write('BM');
previewImage.writeUInt32LE(previewImage.length, 2);
previewImage.writeUInt32LE(54, 10);
previewImage.writeUInt32LE(40, 14);
previewImage.writeUInt32LE(imageWidth, 18);
previewImage.writeUInt32LE(imageHeight, 22);
previewImage.writeUInt16LE(1, 26);
previewImage.writeUInt16LE(24, 28);
const workbook = previewWorkbookFixture();
const extra = {'实验数据总表.xlsx':workbook,'损坏工作簿.xlsx':Buffer.from('not a workbook'),'results.csv':csv,'bundle.zip':zip,'weights.pt':Buffer.from([1,2,3]),'formula.md':formulaDocument,'preview.bmp':previewImage};
function addSwitchFixture(app) {
 app.store.createBot({id:'second',name:'第二个会话'});
 const conv=app.store.ensureConversation('second','web','console');
 for(let i=0;i<30;i++)app.store.addMessage(conv.id,'assistant',`旧回复 ${i}`);
 app.store.addMessage(conv.id,'assistant','第二个会话的历史记录');
 const group=app.store.createGroup('慢速切换验收',['default','second']);
 for(let i=0;i<30;i++)app.store.addMessage(`group:${group.id}`,'user',`旧群聊消息 ${i}`);
 app.store.addMessage(`group:${group.id}`,'user','群聊的历史记录');
 const member=app.store.ensureConversation('default','web',`group:${group.id}`);
 app.store.addMessage(member.id,'assistant','群组表格验收',undefined,{files:[path.join(app.workspaces.active('default').root,'实验数据总表.xlsx')]});
 return group;
}

try{process.env.AMB_CATALOG='off';process.env.AMB_PWSH_AUTO_INSTALL='0';app=new App(loadConfig({dataDir:fs.mkdtempSync(path.join(os.tmpdir(),'boji-file-preview-')),env:{AMB_AGENT:'off',AMB_UI_PORT:'0',AMB_UI_TOKEN:'preview-fixture',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture'}}),{printQrToTerminal:false});app.store.createBot({id:'default',name:'预览测试'});const conv=app.store.ensureConversation('default','web','console');app.store.addMessage(conv.id,'user','查看计划');app.store.addMessage(conv.id,'assistant','计划已交付。\n'+figureMath,undefined,{files:['plan.md','second.MD','slow.md','empty.md','large.md',...Object.keys(extra)].map(name=>path.join(app.workspaces.active('default').root,name))});const workspace=app.workspaces.active('default').root;for(const name of ['plan.md','second.MD','slow.md','empty.md','large.md'])fs.writeFileSync(path.join(workspace,name),name);for(const [name,body] of Object.entries(extra))fs.writeFileSync(path.join(workspace,name),body);await app.start();const origin=new URL(app.web.url).origin;
 browser=await chromium.launch({headless:true,args:['--no-proxy-server','--mute-audio']});const ctx=await browser.newContext({viewport:{width:1560,height:1000}});await ctx.addInitScript(()=>{localStorage.setItem('amb-lang','zh-CN');localStorage.setItem('amb-theme','dark');});page=await ctx.newPage();page.setDefaultTimeout(12000);page.on('pageerror',e=>report.errors.push(e.message));await page.route('**/amb/static/built/**',r=>r.fulfill({path:path.resolve(ui+'/' +new URL(r.request().url()).pathname.slice('/amb/static/'.length))}));await page.route(origin+'/',r=>r.fulfill({path:path.resolve(ui+'/index.html'),contentType:'text/html'}));await page.route('**/amb/api/**',async r=>{const req=r.request(),u=new URL(req.url());if(!['GET','HEAD'].includes(req.method())){report.writes.push(u.pathname);return r.abort();}if(u.pathname.endsWith('/file')){const name=path.basename(u.searchParams.get('path'));if(Object.hasOwn(extra,name))return r.continue();if(name==='slow.md'){await new Promise(resolve=>setTimeout(resolve,1000));return r.fulfill({body:'# STALE_SLOW_RESULT'}).catch(()=>{});}if(name==='large.md')return r.fulfill({body:'x',headers:{'content-length':'3000000'}});if(name==='empty.md')return r.fulfill({body:''});if(name==='second.MD')return r.fulfill({status:fail?503:200,body:fail?'error':'# 第二份文件\n\n已切换。'});return r.fulfill({contentType:'text/markdown',body:'# 实验计划\n\n**已完成**与接下来的安排。\n\n| 方法 | mAP@0.50:0.95 ± SD | AP50 | AP75 | crazing | inclusion | patches | pitted_surface | rolled-in_scale | scratches | recall@0.50 (small targets) | precision@0.50 (small targets) |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n| 三种子测试方案 | 46.63 ± 0.04 | 79.96 | 46.36 | 17.38 | 48.63 | 60.30 | 57.74 | 34.86 | 60.89 | 62.44 | 68.15 |\n\n- 保留原权重\n- 检查结果\n\n```python\nprint("result")\n```\n\n<script>window.PREVIEW_XSS=true</script>\n\n[bad](javascript:alert(1))'});}return r.continue();});await ctx.request.get(origin+'/?token=preview-fixture');await page.goto(origin+'/#/chat/default',{waitUntil:'domcontentloaded'});const card=name=>page.locator('.chat-col .file-previewable').filter({hasText:name}),panel=page.locator('.file-preview');await card('plan.md').waitFor();
 for (const name of ['plan.md', ...Object.keys(extra)]) {
   const actions = card(name).locator('.file-card-actions');
   check('Visible independent actions for '+name, await actions.evaluate(e=>Number(getComputedStyle(e).opacity)===1)
     && await actions.getByRole('button',{name:'预览',exact:true}).isVisible()
     && await actions.getByRole('link',{name:'下载',exact:true}).isVisible());
 }
 let downloads=0;page.on('download',()=>downloads++);
 await card('results.csv').getByText('results.csv',{exact:true}).click();
 check('Clicking the filename does not open or download',await panel.count()===0&&downloads===0&&ctx.pages().length===1);
 const preview = name => card(name).getByRole('button',{name:'预览',exact:true}).click();
 const close = () => panel.getByRole('button',{name:'关闭',exact:true}).click();
 const chatMath = page.locator('.reply-answer .math-display math');
 await chatMath.waitFor();
 check('Chat visibly typesets the candidate formula', await chatMath.evaluate(e =>
   e.namespaceURI === 'http://www.w3.org/1998/Math/MathML' &&
   e.querySelector('mo')?.getBoundingClientRect().width > 0 && e.textContent.includes('Δ')));
 await preview('formula.md');
 await panel.locator('.math-display math mfrac').waitFor();
 check('Markdown preview renders inline formulas, display formulas and fractions',
   await panel.locator('.math-display math').count() === 2 &&
   await panel.locator('.math-inline math msub').count() === 1 &&
   await panel.locator('.math-inline math msup').count() === 1);
 check('Invalid or untrusted TeX stays readable without loading external images',
   await panel.locator('img').count() === 0 &&
   (await panel.innerText()).includes(String.raw`\unsupportedFormula{x}`));
 await close();
 await preview('preview.bmp');
 const frame = panel.locator('.file-preview-image-viewport');
 const bitmap = frame.locator('img');
 await bitmap.waitFor({state:'visible'});
 const initial = await bitmap.boundingBox(), viewport = await frame.boundingBox();
 check('Image opens fitted inside the right preview', initial.width <= viewport.width + 1 && initial.height <= viewport.height + 1);
 const x = initial.x + initial.width * 0.4, y = initial.y + initial.height * 0.5;
 await page.mouse.move(x,y);
 await page.mouse.wheel(0,-440);
 await page.waitForFunction(w => document.querySelector('.file-preview-image').getBoundingClientRect().width > w * 2, initial.width);
 const enlarged = await bitmap.boundingBox();
 check('Wheel zoom keeps the image point under the cursor on the overflowing axis', Math.abs((x - enlarged.x) / enlarged.width - 0.4) < 0.01);
 await page.mouse.down();
 await page.mouse.move(20,20,{steps:8});
 const edge = await bitmap.boundingBox();
 check('Dragging outside the frame keeps the image at the frame edge', Math.abs(edge.x + edge.width - viewport.x - viewport.width) < 1.5 &&
   Math.abs(edge.y - viewport.y) < 1.5 && await frame.evaluate(el => !el.contains(document.elementFromPoint(20,20))));
 await page.mouse.up();
 await page.mouse.move(x,y);
 check('Releasing outside the frame ends the drag', await frame.getAttribute('data-dragging') === null);
 await page.mouse.wheel(0,700);
 await page.waitForFunction(w => Math.abs(document.querySelector('.file-preview-image').getBoundingClientRect().width - w) < 1, initial.width);
 check('Wheel down restores the fitted image and the panel remains unscrolled', await frame.evaluate(el =>
   el.parentElement.scrollTop === 0 && el.parentElement.scrollLeft === 0 && Math.abs(el.getBoundingClientRect().top - el.firstElementChild.getBoundingClientRect().top) < 1));
 await page.mouse.wheel(0,-1400);
 await page.waitForFunction(w => document.querySelector('.file-preview-image').getBoundingClientRect().width > w * 6, initial.width);
 await page.setViewportSize({width:1100,height:850});
 await page.waitForFunction(() => {
   const clip = document.querySelector('.file-preview-image-viewport');
   const frame = clip.getBoundingClientRect(), bitmap = clip.firstElementChild.getBoundingClientRect();
   return frame.width < 420 && bitmap.left <= frame.left + 1 && bitmap.right >= frame.right - 1 && bitmap.top <= frame.top + 1 && bitmap.bottom >= frame.bottom - 1;
 });
 check('A zoomed image stays bounded when the panel narrows');
 await close();
 await page.setViewportSize({width:1560,height:1000});
 await preview('preview.bmp');
 await bitmap.waitFor({state:'visible'});
 check('Reopening the image restores its default fit', Math.abs((await bitmap.boundingBox()).width - initial.width) < 1);
 await close();
 check('Workbook parser is lazy until an Excel attachment is opened', !(await page.evaluate(() => performance.getEntriesByType('resource').some(r => r.name.includes('spreadsheet-preview-')))));
 await preview('实验数据总表.xlsx');
 const sheet = panel.getByRole('combobox',{name:'工作表'});
 await panel.getByRole('cell',{name:'合成汇总',exact:true}).waitFor();
 check('XLSX displays 24 visible tabs but hides private worksheets', await sheet.locator('option').count()===24);
 check('Rich text and literal markup remain text, with column positions and empty rows preserved',
   await panel.locator('tbody tr').count()===3 && await panel.locator('tbody tr:first-child td').nth(1).innerText()==='' &&
   await panel.locator('tbody tr:first-child td').nth(2).innerText()==='文字 <原样>');
 check('Stored numeric values, standard percentage formatting and formulas display without recalculation',
   await panel.getByRole('cell',{name:'40.15%',exact:true}).count()===1 && await panel.getByRole('cell',{name:'9',exact:true}).count()===1 &&
   await panel.getByRole('cell',{name:'=3+7',exact:true}).count()===1);
 await sheet.selectOption({label:'逐种子记录'});
 await panel.getByRole('cell',{name:'记录 1',exact:true}).waitFor();
 check('A large worksheet renders 80 rows at a time and horizontally scrolls wide columns',
   await panel.locator('tbody tr').count()===80 && await panel.locator('.file-workbook-grid').evaluate(el=>el.scrollWidth>el.clientWidth) &&
   await panel.getByRole('columnheader',{name:'AA',exact:true}).count()===1);
 const forward = panel.getByRole('button',{name:'下一页'});
 await forward.click();
 await panel.getByRole('cell',{name:'记录 81',exact:true}).waitFor();
 check('Next page can reach all 1,749 rows', await panel.getByText('81–160 / 1749',{exact:true}).count()===1);
 for(let i=0;i<20;i++) await forward.click();
 await panel.getByRole('cell',{name:'最后一行验收',exact:true}).waitFor();
 check('The last page does not omit the final rows', await forward.isDisabled() && await panel.locator('tbody tr').count()===69);
 await sheet.selectOption({label:'对照 1'});
 await panel.getByText('文档内容为空',{exact:true}).waitFor();
 await sheet.selectOption({label:'先看这里'});
 await panel.getByRole('cell',{name:'合成汇总',exact:true}).waitFor();
 check('Sheet switches reset the page and retain the original download link', (await panel.getByRole('link',{name:'下载',exact:true}).getAttribute('href')).includes(encodeURIComponent('实验数据总表.xlsx')) && downloads===0);
 await page.screenshot({path:out+'/workbook-desktop.png'});
 await close();
 await preview('损坏工作簿.xlsx');
 await panel.getByRole('alert').waitFor();
 check('Invalid XLSX gracefully keeps the original download', await panel.getByRole('link',{name:'下载',exact:true}).count()===1);
 await close();
 await preview('results.csv');
 await panel.getByRole('cell',{name:'defect, A',exact:true}).waitFor();
 check('CSV opens as a table with quoted commas and multiline cells intact',await panel.getByRole('cell',{name:/line "2"/}).count()===1&&downloads===0);
 await close();
 await preview('bundle.zip');
 await panel.getByText('reports/结果.csv',{exact:true}).waitFor();
 check('ZIP shows the actual archive directory without downloading',await panel.getByText('reports/seed-3440.json',{exact:true}).count()===1&&downloads===0);
 await close();
 await preview('weights.pt');
 await panel.getByText('此文件的内容无法在线预览，可以下载查看。',{exact:true}).waitFor();
 check('Unsupported formats open a details panel with an explicit download link',await panel.getByRole('link',{name:'下载',exact:true}).count()===1&&downloads===0);
 await close();
 const saved=page.waitForEvent('download');
 await card('results.csv').getByRole('link',{name:'下载',exact:true}).click();
 const download=await saved;
 check('Only an explicit download saves the original file',download.suggestedFilename()==='results.csv'&&fs.readFileSync(await download.path(),'utf8')===csv&&downloads===1);
 await card('plan.md').getByRole('button',{name:'预览',exact:true}).click();await panel.getByRole('heading',{name:'实验计划',exact:true}).waitFor();check('Markdown renders as headings, table, list and code',await panel.locator('table').count()===1&&await panel.locator('li').count()===2&&await panel.locator('pre code').count()===1);check('Preview sits beside a still usable conversation',await panel.evaluate(e=>e.getBoundingClientRect().left>800)&&await page.locator('.composer textarea').isVisible());check('Markdown cannot run scripts or javascript links',await page.evaluate(()=>!window.PREVIEW_XSS)&&await panel.locator('a[href^="javascript:"]').count()===0&&await panel.locator('script').count()===0);await page.screenshot({path:out+'/desktop.png'});
 const separator=page.getByRole('separator',{name:'调整文档预览宽度',exact:true});
 const width=()=>panel.evaluate(e=>e.getBoundingClientRect().width);
 const settle=expected=>page.waitForFunction(w=>Math.abs(document.querySelector('.file-preview').getBoundingClientRect().width-w)<2,expected);
 const drag=async dx=>{const box=await separator.boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width/2+dx,box.y+box.height/2,{steps:8});};
 await separator.waitFor({state:'visible'});
 await separator.hover();check('Preview boundary exposes a column resize cursor',await separator.evaluate(e=>getComputedStyle(e).cursor==='col-resize'));
 const originalWidth=await width();await drag(-180);await settle(originalWidth+180);
 check('Dragging left widens the document immediately without a layout transition',await page.evaluate(()=>document.documentElement.hasAttribute('data-resizing')&&getComputedStyle(document.querySelector('.app')).transitionDuration==='0s'));
 await page.mouse.up();await page.screenshot({path:out+'/desktop-resized.png'});
 check('Pointer release saves the chosen preview width and clears drag state',await page.evaluate(()=>!document.documentElement.hasAttribute('data-resizing')&&JSON.parse(localStorage.getItem('amb-prefs')).previewW>750));
 await drag(160);await page.mouse.up();await settle(originalWidth+20);check('Dragging right narrows the same preview');
 await separator.focus();await page.keyboard.press('Shift+ArrowLeft');await settle(originalWidth+52);await page.keyboard.press('ArrowRight');await settle(originalWidth+44);check('Keyboard arrows adjust preview width in small and large steps');
 await page.keyboard.press('Home');await settle(320);check('Preview has a minimum width');
 await page.keyboard.press('End');await page.waitForFunction(()=>document.querySelector('.main').getBoundingClientRect().width>=419&&document.querySelector('.file-preview').getBoundingClientRect().width>800);check('Maximum preview width preserves room for the conversation');
 await separator.dblclick();await settle(originalWidth);check('Double-click restores the default preview width',await page.evaluate(()=>!JSON.parse(localStorage.getItem('amb-prefs')||'{}').previewW));
 await drag(-120);await page.mouse.up();await settle(originalWidth+120);
 await panel.getByRole('button',{name:'关闭',exact:true}).click();await card('plan.md').getByRole('button',{name:'预览',exact:true}).click();await panel.getByRole('heading',{name:'实验计划',exact:true}).waitFor();await settle(originalWidth+120);check('Closing and reopening remembers the selected width');
 await page.reload({waitUntil:'domcontentloaded'});await card('plan.md').getByRole('button',{name:'预览',exact:true}).click();await panel.getByRole('heading',{name:'实验计划',exact:true}).waitFor();await settle(originalWidth+120);check('A full reload restores the preview width from browser preferences');
 const tableLayout=await panel.locator('.table-scroll').evaluate(e=>({overflows:e.scrollWidth>e.clientWidth,cells:[...e.querySelectorAll('th,td')].every(cell=>getComputedStyle(cell).whiteSpace==='nowrap')}));
 check('Wide result tables retain complete headings and numeric values',tableLayout.overflows&&tableLayout.cells);
 await panel.locator('.table-scroll').evaluate(e=>{e.scrollLeft=100;});check('Wide tables scroll horizontally inside the document',await panel.locator('.table-scroll').evaluate(e=>e.scrollLeft>0)&&await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 await page.setViewportSize({width:1100,height:1000});await page.waitForFunction(() => {
   const app = document.querySelector('.app');
   const sidebar = parseFloat(getComputedStyle(app).getPropertyValue('--side-col'));
   const available = innerWidth - sidebar - 420;
   return Math.abs(document.querySelector('.file-preview').getBoundingClientRect().width - available) <= 1
     && document.querySelector('.main').getBoundingClientRect().width >= 419;
 });check('Narrow desktop windows clamp saved widths and retain a draggable divider',await separator.isVisible());
 const narrowWidth=await width();await drag(40);await page.mouse.up();await settle(narrowWidth-40);check('Dragging after a window resize starts from the displayed width without jumping');
 await page.setViewportSize({width:1560,height:1000});await separator.focus();await page.keyboard.press('Enter');await settle(originalWidth);
 await drag(-40);await page.waitForFunction(()=>document.documentElement.hasAttribute('data-resizing'));await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});await page.mouse.up();await page.waitForFunction(()=>!document.documentElement.hasAttribute('data-resizing'));check('Closing a preview during dragging releases global pointer and selection state');
 await card('plan.md').getByRole('button',{name:'预览',exact:true}).click();await panel.getByRole('heading',{name:'实验计划',exact:true}).waitFor();

 await panel.getByRole('button',{name:'关闭',exact:true}).click();await card('slow.md').getByRole('button',{name:'预览',exact:true}).click();await card('second.MD').getByRole('button',{name:'预览',exact:true}).click();await panel.getByRole('heading',{name:'第二份文件',exact:true}).waitFor();await page.waitForTimeout(1100);check('Switching documents cancels and ignores stale content',!(await panel.innerText()).includes('STALE_SLOW_RESULT'));await page.keyboard.press('Escape');await panel.waitFor({state:'detached'});await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='预览');check('Escape closes preview and restores focus',await panel.count()===0&&await card('second.MD').getByRole('button',{name:'预览',exact:true}).evaluate(e=>document.activeElement===e));
 fail=true;await card('second.MD').getByRole('button',{name:'预览',exact:true}).click();await panel.getByRole('alert').waitFor();fail=false;await panel.getByRole('button',{name:'重试',exact:true}).click();await panel.getByRole('heading',{name:'第二份文件',exact:true}).waitFor();check('A failed read keeps download available and retries',await panel.getByRole('link',{name:'下载',exact:true}).count()===1);await panel.getByRole('button',{name:'关闭',exact:true}).click();await card('large.md').getByRole('button',{name:'预览',exact:true}).click();await panel.getByRole('alert').waitFor();check('Large documents are bounded with an actionable message',(await panel.innerText()).includes('2 MiB'));await panel.getByRole('button',{name:'关闭',exact:true}).click();await card('empty.md').getByRole('button',{name:'预览',exact:true}).click();await panel.getByText('文档内容为空').waitFor();check('Empty files have a clear state');await panel.getByRole('button',{name:'关闭',exact:true}).click();
 await page.setViewportSize({width:390,height:844});await card('plan.md').scrollIntoViewIfNeeded();check('Mobile does not require hover',await card('plan.md').getByRole('button',{name:'预览',exact:true}).isVisible());await card('plan.md').getByRole('button',{name:'预览',exact:true}).click();await panel.getByRole('heading',{name:'实验计划',exact:true}).waitFor();check('Mobile hides the desktop divider',!(await separator.isVisible()));report.readerStyle=await panel.evaluate(e=>({bg:getComputedStyle(e).backgroundColor,colorPanel:getComputedStyle(e).getPropertyValue('--color-panel'),height:e.getBoundingClientRect().height}));check('Mobile reader fits and independently scrolls',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)&&await panel.evaluate(e=>e.getBoundingClientRect().width<=innerWidth+1));await page.waitForTimeout(300);await page.screenshot({path:out+'/mobile.png'});check('Downloads retain the exact original attachment URL',await panel.getByRole('link',{name:'下载',exact:true}).getAttribute('href')===`/amb/api/conversations/${encodeURIComponent(conv.id)}/file?path=${encodeURIComponent(path.join(workspace,'plan.md'))}`);
 await close();
 await preview('实验数据总表.xlsx');
 await panel.getByRole('cell',{name:'合成汇总',exact:true}).waitFor();
 await sheet.selectOption({label:'逐种子记录'});
 await panel.getByRole('cell',{name:'记录 1',exact:true}).waitFor();
 check('Mobile workbook keeps the sheet switcher and wide grid inside the drawer',
   await panel.evaluate(el=>el.scrollWidth<=innerWidth+1) && await panel.locator('.file-workbook-grid').evaluate(el=>el.scrollWidth>el.clientWidth));
 await page.screenshot({path:out+'/workbook-mobile.png'});
 await close();

 if(process.env.BOJI_TEST_CONVERSATION_SWITCH === '1') {
   const group = addSwitchFixture(app);
   await page.setViewportSize({width:1560,height:1000});
   await page.reload({waitUntil:'domcontentloaded'});
   await preview('plan.md');
   await panel.getByRole('heading',{name:'实验计划',exact:true}).waitFor();
   await page.evaluate(()=>{
     window.switchViolations=[];
     const observer=new MutationObserver(()=>{
       const chat=document.querySelector('.main .chat');
       if(!chat?.textContent.includes('第二个会话'))return;
       if(document.querySelector('.file-preview'))window.switchViolations.push('previous preview');
       if(chat.querySelector('.chat-skel'))window.switchViolations.push('fast placeholder');
       const ready=chat.querySelector('.chat-col.ready');
       if(ready&&getComputedStyle(ready).animationName!=='none')window.switchViolations.push('history animation');
     });
     observer.observe(document.querySelector('.app'),{childList:true,subtree:true,attributes:true,attributeFilter:['class']});
     window.stopSwitchCheck=()=>observer.disconnect();
   });
   await page.locator('button.thread').filter({has:page.getByText('第二个会话',{exact:true})}).click();
   await page.locator('.chat-col.ready').getByText('第二个会话的历史记录',{exact:true}).waitFor();
   const atLatest = () => page.waitForFunction(() => {
     const chat=document.querySelector('.main .chat-scroll');
     return chat?.scrollHeight > chat.clientHeight && chat.scrollHeight-chat.scrollTop-chat.clientHeight <= 2;
   });
   const checkLateLayout = async () => {
     const adjustment = await page.evaluateHandle(() => {
       const block=document.createElement('div');
       block.style.cssText='height:450px;flex:none';
       document.querySelector('.chat-col.ready').append(block);
       return block;
     });
     await atLatest();
     assert.ok(await adjustment.evaluate(block=>block.isConnected));
     await adjustment.evaluate(block=>block.remove());
     await adjustment.dispose();
   };
   await atLatest();
   check('A fast switch keeps the previous preview and loading placeholder out of the new chat', await page.evaluate(()=>{
     window.stopSwitchCheck(); return window.switchViolations.length===0;
   }));
   await checkLateLayout();
   check('Switching into a direct chat lands at the end and keeps the latest reply in view through late layout');
   const groupEndpoint=origin+'/amb/api/groups/'+group.id;
   let release;
   const gate=new Promise(resolve=>{release=resolve;});
   await page.route(groupEndpoint,async r=>{await gate;await r.continue();},{times:1});
   try {
     await page.locator('button.thread').filter({has:page.getByText('慢速切换验收',{exact:true})}).click();
     await page.locator('[data-screen="group"] .chat-skel').waitFor();
     check('Only a slow history read shows a placeholder in the destination', await panel.count()===0 &&
       await page.locator('.chat-col').getByText('第二个会话的历史记录',{exact:true}).count()===0);
   } finally {release();}
   await page.locator('[data-screen="group"] .chat-col.ready').getByText('群聊的历史记录',{exact:true}).waitFor();
   await atLatest();
   await checkLateLayout();
   const scroll=page.locator('.main .chat-scroll');
   await scroll.evaluate(el=>el.scrollTop=0);
   await page.locator('.to-bottom').waitFor();
   await scroll.evaluate(el=>el.firstElementChild.style.paddingBottom='450px');
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   check('Opening a group lands at the end, and explicitly scrolling up leaves the reader in place', await scroll.evaluate(el=>el.scrollTop===0));
   await preview('实验数据总表.xlsx');
   await panel.getByRole('cell',{name:'合成汇总',exact:true}).waitFor();
   check('Team chat attachment uses the same working XLSX preview');
   await close();
   await page.goBack();
   await page.locator('.chat-col.ready').getByText('第二个会话的历史记录',{exact:true}).waitFor();
   await atLatest();
   check('Browser Back restores the correct chat', await panel.count()===0);
 }
 check('No model/task/file mutations or browser exceptions',!report.writes.length&&!report.errors.length);report.ok=true;
}catch(e){report.error=String(e.stack||e);report.layout=await page?.evaluate(()=>({width:document.querySelector('.file-preview')?.getBoundingClientRect().width,track:getComputedStyle(document.querySelector('.app')).getPropertyValue('--panel-track'),prefs:localStorage.getItem('amb-prefs'),drag:document.documentElement.dataset.resizing})).catch(()=>null);await page?.screenshot({path:out+'/failure.png'}).catch(()=>{});process.exitCode=1;}finally{await browser?.close();await app?.stop();fs.writeFileSync(out+'/browser-report.json',JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}

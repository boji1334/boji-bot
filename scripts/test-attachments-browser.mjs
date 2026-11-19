/** Real UI -> raw upload -> runtime -> model payload -> persisted history. No paid requests. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { App } from '../dist/src/app.js';
import { loadConfig } from '../dist/src/config.js';
const modulePath=process.env.BOJI_PLAYWRIGHT_MODULE||'playwright';
const {chromium}=await import(modulePath.includes(':\\')||modulePath.startsWith('/')?pathToFileURL(modulePath).href:modulePath);
process.env.AMB_CATALOG='off';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-attachments-browser-'));
const out=path.resolve('build/attachments-browser');fs.mkdirSync(out,{recursive:true});
const report={ok:false,checks:[],browserErrors:[],modelCalls:[],paidModelRequests:0};
const check=(s,b=true)=>{assert.ok(b,s);report.checks.push(s);};
let release;
const app=new App(loadConfig({dataDir:path.join(root,'data'),env:{AMB_UI_PORT:'0',AMB_AGENT:'off',AMB_UI_TOKEN:'attachments-browser-fixture',AMB_DEFAULT_MODEL:'gpt-5-fixture',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture'}}),{printQrToTerminal:false});
app.models.listModels=async()=>['gpt-5-fixture'];
app.models.streamChat=async(req,onDelta)=>{
 const payload=JSON.stringify(req.messages);report.modelCalls.push({hasText:payload.includes('FILE_SECRET_7'),hasImage:payload.includes('data:image/png;base64,'),hasDocx:payload.includes('DOCX_READ_OK'),hasXlsx:payload.includes('XLSX_READ_OK'),hasPdf:payload.includes('PDF_READ_OK')});
 if(JSON.stringify(req.messages.at(-1)?.content).includes('WAIT_FOR_FIXTURE'))await new Promise(r=>release=r);
 const result=payload.includes('FILE_SECRET_7')?'已实际读取 FILE_SECRET_7':'附件已读取';onDelta(result);return result;
};
let browser;
try{
 await app.start();const origin=new URL(app.web.url).origin;
 browser=await chromium.launch({headless:true});const page=await browser.newPage({viewport:{width:1440,height:1050}});
 page.on('pageerror',e=>report.browserErrors.push(e.stack||e.message));
 await page.addInitScript(()=>{localStorage.setItem('amb-lang','zh-CN');localStorage.setItem('amb-theme','dark');});
 await page.goto(origin+'/?token=attachments-browser-fixture#/chat/default');
 const ta=page.locator('.composer textarea');await ta.waitFor();
 check('visible file-selection entry exists',await page.getByRole('button',{name:'添加图片或文件',exact:true}).count()===1);
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfOQAAAAASUVORK5CYII=','base64');
 const paste=async(files)=>page.evaluate(fs=>{const dt=new DataTransfer();for(const f of fs)dt.items.add(new File([Uint8Array.from(atob(f.data),c=>c.charCodeAt(0))],f.name,{type:f.type}));const ev=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:dt});const allow=document.querySelector('.composer textarea').dispatchEvent(ev);return {prevented:!allow};},files);
 const pasted=await paste([{name:'clipboard.png',type:'image/png',data:png.toString('base64')}]);await page.locator('.composer-attachment img').waitFor();check('clipboard PNG is intercepted and previewed',pasted.prevented);
 const plain=await page.evaluate(()=>{const d=new DataTransfer();d.setData('text/plain','普通粘贴');const e=new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:d});return document.querySelector('.composer textarea').dispatchEvent(e);});check('ordinary text paste remains native',plain);
 await page.getByRole('button',{name:'移除 clipboard.png'}).click();check('attachment can be removed before sending',await page.locator('.composer-attachment').count()===0);
 await page.locator('input[type=file]').setInputFiles([{name:'测试.txt',mimeType:'text/plain',buffer:Buffer.from('文件原文 FILE_SECRET_7')},{name:'screenshot.png',mimeType:'image/png',buffer:png}]);
 check('picker accepts multiple files and previews both',await page.locator('.composer-attachment').count()===2);
 await ta.fill('WAIT_FOR_FIXTURE 读取文字和图片');await page.getByRole('button',{name:'发送',exact:true}).click();
 await page.waitForFunction(()=>document.querySelectorAll('.msg-row.user .msg-files a').length>=2);
 check('accepted attachments replace drafts with real downloadable files',await page.locator('.composer-attachment').count()===0);
 await page.reload();await page.locator('.msg-row.user .msg-files a').first().waitFor();
 check('refresh during generation retains input attachments',await page.locator('.msg-row.user .msg-files a').count()===2);
 release?.();await page.waitForFunction(()=>!document.querySelector('.send.stop'));
 check('actual model request contains file text and image data',report.modelCalls[0]?.hasText&&report.modelCalls[0]?.hasImage);
 await page.reload();await page.locator('.msg-row.user .file-card').first().waitFor();
 check('completed history still shows downloadable file and image',await page.locator('.msg-row.user .msg-files a').count()===2);
 const href=await page.locator('.msg-row.user a.file-card').first().getAttribute('href');const dl=await page.request.get(origin+href);check('history download returns original content',dl.status()===200&&(await dl.text()).includes('FILE_SECRET_7'));
 await page.evaluate(()=>{const dt=new DataTransfer();dt.items.add(new File(['拖放测试 FILE_SECRET_7'],'drop.txt',{type:'text/plain'}));document.querySelector('.composer').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));});
 await page.locator('.composer-attachment').waitFor();check('drop adds a file without navigating away',page.url().includes('#/chat/default'));
 await page.getByRole('button',{name:'发送',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.composer-attachment')&&!document.querySelector('.send.stop'));
 check('a file can be sent without any typed text',app.store.listMessages('default:web:console').filter(m=>m.role==='user').length===2);
 await page.locator('input[type=file]').setInputFiles({name:'retry.txt',mimeType:'text/plain',buffer:Buffer.from('retry FILE_SECRET_7')});await ta.fill('保留我的草稿');
 await page.route('**/chat/uploads',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'fixture upload failure'})}));
 await page.getByRole('button',{name:'发送',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('.attachment-hint[role=status]'));
 check('failed upload preserves draft and attachment',await ta.inputValue()==='保留我的草稿'&&await page.locator('.composer-attachment').count()===1);
 await page.unroute('**/chat/uploads');await page.screenshot({path:path.join(out,'attachments-dark-desktop.png'),fullPage:true});
 for(const width of [390,320]){await page.setViewportSize({width,height:850});await page.waitForTimeout(150);check(width+'px composer has no horizontal overflow',await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(out,'attachments-dark-'+width+'.png'),fullPage:true});}
 // Real Office ZIP fixtures verify byte parsing rather than a mocked extraction response.
 const generated=spawnSync(process.platform==='win32'?'python':'python3',['-c',String.raw`import zipfile,io,json,base64
out={}
for ext,member,xml in [('docx','word/document.xml','<w:document xmlns:w="x"><w:p><w:r><w:t>DOCX_READ_OK</w:t></w:r></w:p></w:document>'),('xlsx','xl/worksheets/sheet1.xml','<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="inlineStr"><is><t>XLSX_READ_OK</t></is></c></row></sheetData></worksheet>')]:
 b=io.BytesIO()
 with zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED) as z:z.writestr(member,xml)
 out[ext]=base64.b64encode(b.getvalue()).decode()
print(json.dumps(out))`],{encoding:'utf8'});assert.equal(generated.status,0,generated.stderr);
 const fixtureFiles=JSON.parse(generated.stdout);
 for(const [ext,data]of Object.entries(fixtureFiles)){
  const uploaded=await fetch(origin+'/amb/api/bots/default/chat/uploads',{method:'POST',headers:{'x-amb-token':'attachments-browser-fixture','content-type':'application/octet-stream','x-upload-name':encodeURIComponent('阅读测试.'+ext)},body:Buffer.from(data,'base64')}).then(r=>r.json());
  const r=await fetch(origin+'/amb/api/bots/default/chat',{method:'POST',headers:{'x-amb-token':'attachments-browser-fixture','content-type':'application/json'},body:JSON.stringify({text:'读取文档',uploads:[uploaded.id]})});assert.equal(r.status,200);await r.json();check(ext+' contents actually enter the model request',report.modelCalls.at(-1)[ext==='docx'?'hasDocx':'hasXlsx']);
 }
 check('no browser runtime errors',report.browserErrors.length===0);report.ok=true;
}finally{release?.();await browser?.close();await app.stop();fs.writeFileSync(path.join(out,'report.json'),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}

/** Isolated Linux/Windows server acceptance, including actual PDF/Office parsing and workspace file reads. */
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';import {spawnSync}from'node:child_process';
import {App}from'../dist/src/app.js';import{loadConfig}from'../dist/src/config.js';import{WebUploads}from'../dist/src/web/uploads.js';
process.env.AMB_CATALOG='off';
const root=fs.mkdtempSync(path.join(os.tmpdir(),'boji-attachment-smoke-'));
const report={ok:false,checks:[],paidModelRequests:0,platform:process.platform};const check=(s,b=true)=>{assert.ok(b,s);report.checks.push(s);};
const token='isolated-attachment-smoke';const app=new App(loadConfig({dataDir:root,env:{AMB_AGENT:'off',AMB_UI_PORT:'0',AMB_UI_TOKEN:token,AMB_DEFAULT_MODEL:'gpt-5-fixture',AMB_MAGPIE_BASE_URL:'http://127.0.0.1:9/v1',AMB_MAGPIE_API_KEY:'fixture'}}));
let payload,modelCalls=0;app.models.listModels=async()=>['gpt-5-fixture'];app.models.streamChat=async(req,delta)=>{modelCalls++;payload=req;delta('fixture reply');return'fixture reply';};
let origin;
const request=async(url,body)=>{const r=await fetch(origin+'/amb/api'+url,{method:body?'POST':'GET',headers:{'x-amb-token':token,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});return{status:r.status,data:await r.json()};};
const upload=async(name,bytes)=>{const r=await fetch(origin+'/amb/api/bots/default/chat/uploads',{method:'POST',headers:{'x-amb-token':token,'content-type':'application/octet-stream','x-upload-name':encodeURIComponent(name)},body:bytes});assert.equal(r.status,201);return r.json();};
function pdf(){const text='BT /F1 14 Tf 72 720 Td (PDF_READ_OK) Tj ET';const objs=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${text.length} >>\nstream\n${text}\nendstream`];let s='%PDF-1.4\n';const offsets=[0];objs.forEach((o,i)=>{offsets.push(Buffer.byteLength(s));s+=`${i+1} 0 obj\n${o}\nendobj\n`;});const start=Buffer.byteLength(s);s+=`xref\n0 6\n0000000000 65535 f \n`+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('');return Buffer.from(s+`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`);}
try{
 await app.start();origin=new URL(app.web.url).origin;
 const output=spawnSync(process.platform==='win32'?'python':'python3',['-c',String.raw`import zipfile,io,json,base64
out={}
for ext,member,xml in [('docx','word/document.xml','<w:document xmlns:w="x"><w:p><w:r><w:t>DOCX_READ_OK</w:t></w:r></w:p></w:document>'),('xlsx','xl/worksheets/sheet1.xml','<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row><c t="inlineStr"><is><t>XLSX_READ_OK</t></is></c></row></sheetData></worksheet>'),('pptx','ppt/slides/slide1.xml','<a:sld xmlns:a="x"><a:p><a:r><a:t>PPTX_READ_OK</a:t></a:r></a:p></a:sld>')]:
 b=io.BytesIO()
 with zipfile.ZipFile(b,'w',zipfile.ZIP_DEFLATED) as z:z.writestr(member,xml)
 out[ext]=base64.b64encode(b.getvalue()).decode()
print(json.dumps(out))`],{encoding:'utf8'});assert.equal(output.status,0,output.stderr);
 const formats=[['txt',Buffer.from('TXT_READ_OK 原文'),'TXT_READ_OK'],['docx',Buffer.from(JSON.parse(output.stdout).docx,'base64'),'DOCX_READ_OK'],['xlsx',Buffer.from(JSON.parse(output.stdout).xlsx,'base64'),'XLSX_READ_OK'],['pptx',Buffer.from(JSON.parse(output.stdout).pptx,'base64'),'PPTX_READ_OK']];
 if(process.platform==='linux')formats.push(['pdf',pdf(),'PDF_READ_OK']);
 for(const [ext,bytes,key]of formats){const u=await upload('文档.'+ext,bytes);const r=await request('/bots/default/chat',{text:'读取附件内容',uploads:[u.id]});check(ext+' is read as content, not merely its filename',r.status===200&&JSON.stringify(payload.messages.at(-1)).includes(key));const message=app.store.listMessages('default:web:console').filter(m=>m.role==='user').at(-1);check(ext+' original saved in selected workspace',fs.readFileSync(message.files[0]).equals(bytes));}
 const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jfOQAAAAASUVORK5CYII=','base64');const image=await upload('截图.png',png);await request('/bots/default/chat',{uploads:[image.id]});check('PNG bytes reach the actual vision request',JSON.stringify(payload.messages.at(-1)).includes('data:image/png;base64,'));
 // Exercise the agent seam with a real fs read of the uploaded original, not the text preview.
 const originalHost=app.agent.host,originalTurn=app.agent.runTurn;
 Object.defineProperty(app.agent,'available',{configurable:true,value:true});const workspace=app.workspaces.directory(app.workspaces.active('default'));
 app.agent.host=()=>({state:'running',workspace});app.agent.runTurn=async(_bot,req)=>{req.observer?.onStart?.();const p=req.text.match(/inbox\/[a-zA-Z0-9._-]+-agent-read\.bin/)[0];const read=fs.readFileSync(path.join(workspace,p),'utf8');return{text:'实际文件内容：'+read};};
 try{const u=await upload('agent-read.bin',Buffer.from('AGENT_FS_READ_OK'));const r=await request('/bots/default/chat',{text:'用工具读取原件',uploads:[u.id]});check('agent can read the uploaded original from its actual selected workspace',r.data.reply?.includes('AGENT_FS_READ_OK'));}
 finally{app.agent.host=originalHost;app.agent.runTurn=originalTurn;delete app.agent.available;}
 const isolated=await upload('bound.txt',Buffer.from('scope'));const sig=app.workspaces.active('default').id;app.store.db.prepare('UPDATE bot_workspaces SET revision=revision+1 WHERE id=?').run(sig);check('changed workspace revision rejects a stale upload handle',(await request('/bots/default/chat',{text:'x',uploads:[isolated.id]})).status===409);
 const staged=new WebUploads(root);await staged.cleanup();const expired=path.join(staged.root,'e'.repeat(48)+'.upload');fs.writeFileSync(expired,'expired');fs.utimesSync(expired,new Date(Date.now()-2*86400000),new Date(Date.now()-2*86400000));const formal=path.join(workspace,'inbox','formal-retention.txt');fs.writeFileSync(formal,'preserve');await staged.cleanup();check('cleanup removes expired temporary upload',!fs.existsSync(expired));check('cleanup preserves actual inbox files and conversation history',fs.existsSync(formal)&&app.store.listMessages('default:web:console').length>0);staged.close();
 check('no paid model calls',report.paidModelRequests===0);report.fixtureModelCalls=modelCalls;report.ok=true;
}finally{await app.stop();console.log(JSON.stringify(report,null,2));}

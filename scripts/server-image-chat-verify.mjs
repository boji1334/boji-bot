/** Read-only verification of an already-sent image test. No paid calls and no bot/model writes. */
import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
let raw='';for await(const chunk of process.stdin)raw+=chunk;
const config=JSON.parse(raw);raw='';
const base=config.url.replace(/\/$/,'');
const output=path.resolve(config.output);await fs.mkdir(output,{recursive:true});
const report={ok:false,checkedAt:new Date().toISOString(),botId:config.botId,expectedModel:config.expectedModel,checks:[],paidModelRequests:0,botWrites:[],desktopControlled:false};
const playwright=await import('playwright').catch(error=>{if(!process.env.BOJI_PLAYWRIGHT_MODULE)throw error;return import(pathToFileURL(process.env.BOJI_PLAYWRIGHT_MODULE).href);});
let browser,page,phase='login';
const check=(name,value=true)=>{assert.ok(value,name);report.checks.push(name);};
try{
  browser=await playwright.chromium.launch({headless:true});
  const context=await browser.newContext({viewport:{width:1440,height:1050},locale:'zh-CN',colorScheme:'dark'});
  page=await context.newPage();page.setDefaultTimeout(30000);
  await page.route('**/amb/api/**',route=>{
    if(route.request().method()==='GET')return route.continue();
    report.botWrites.push({method:route.request().method(),path:new URL(route.request().url()).pathname});return route.abort();
  });
  await page.goto(base+'/',{waitUntil:'domcontentloaded'});
  await page.getByLabel('访问令牌',{exact:true}).fill(config.token);config.token='';
  await page.getByRole('button',{name:'进入',exact:true}).click();
  await page.locator('.app').waitFor();
  const get=async suffix=>{const response=await context.request.get(base+'/amb/api'+suffix);assert.equal(response.status(),200);return response.json();};
  phase='read-saved-test';
  const [history,{bot},agent]=await Promise.all([get(`/bots/${config.botId}/chat`),get(`/bots/${config.botId}`),get('/agent')]);
  report.botName=bot.name;report.model=history.model||bot.defaultModel;
  check('The same existing image bot and selected model are retained',report.model===config.expectedModel);
  check('The image chat has completed and is idle',!history.live?.length&&!agent.busy?.includes(config.botId));
  const userMessages=history.messages.filter(message=>message.role==='user'&&message.content===config.prompt);
  check('Exactly one labeled image test is present',userMessages.length===1);
  const index=history.messages.findIndex(message=>message.id===userMessages[0].id);
  const answer=history.messages[index+1];
  check('The saved assistant answer includes an image',answer?.role==='assistant'&&answer.files?.some(file=>file.image&&!file.gone));
  const file=answer.files.find(file=>file.image&&!file.gone);
  report.userMessageId=userMessages[0].id;report.answerMessageId=answer.id;report.answerText=answer.content;report.file={name:file.name,size:file.size,image:file.image};
  const imageSuffix=`/amb/api/conversations/${encodeURIComponent(history.conversationId)}/file?path=${encodeURIComponent(file.path)}`;
  const imageResponse=await context.request.get(base+imageSuffix);
  check('The real generated image is downloadable with HTTP 200',imageResponse.status()===200&&imageResponse.headers()['content-type']?.startsWith('image/'));
  const bytes=await imageResponse.body();
  report.imageBytes=bytes.length;
  await fs.writeFile(path.join(output,'chat-kitten.png'),bytes);
  await page.goto(base+`/#/chat/${config.botId}`,{waitUntil:'domcontentloaded'});
  const visible=async()=>{
    await page.locator('.composer textarea').waitFor();
    await page.locator('.chat-skel').waitFor({state:'detached'});
    const picture=page.locator('.msg-files .msg-img img').filter({visible:true}).last();
    await picture.scrollIntoViewIfNeeded();
    await page.waitForFunction(()=>{const image=[...document.querySelectorAll('.msg-files .msg-img img')].at(-1);return image?.complete&&image.naturalWidth>0;});
    check('Visible image source matches the file saved for this exact test',await picture.getAttribute('src')===imageSuffix);
    return picture;
  };
  phase='visible-before-refresh';
  let picture=await visible();
  report.image=await picture.evaluate(image=>({width:image.naturalWidth,height:image.naturalHeight,complete:image.complete}));
  check('The generated image is actually decoded and visible',await picture.isVisible()&&report.image.width>0);
  await page.screenshot({path:path.join(output,'image-chat-success.png'),fullPage:true});
  phase='visible-after-refresh';
  await page.reload({waitUntil:'domcontentloaded'});
  picture=await visible();
  check('The same image remains visible after refresh',await picture.isVisible()&&await picture.evaluate(image=>image.complete&&image.naturalWidth>0));
  await page.screenshot({path:path.join(output,'image-chat-after-refresh.png'),fullPage:true});
  check('Read-only verification made zero model calls and zero bot/configuration writes',report.botWrites.length===0);
  report.ok=true;
}catch(error){report.phase=phase;report.error=error.message;await page?.screenshot({path:path.join(output,'image-readback-failure.png'),fullPage:true}).catch(()=>{});process.exitCode=1;}
finally{await fs.writeFile(path.join(output,'image-readback-report.json'),JSON.stringify(report,null,2)+'\n');await browser?.close();}
console.log(JSON.stringify(report));

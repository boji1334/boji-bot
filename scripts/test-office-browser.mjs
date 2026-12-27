/** Actual App/API + headless browser acceptance. All activity is an isolated fixture. No model requests. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { App } from "../dist/src/app.js";
import { loadConfig } from "../dist/src/config.js";
import { BOT_AVATARS } from "../dist/src/agent/settings.js";
const modulePath = process.env.BOJI_PLAYWRIGHT_MODULE || 'playwright';
const pw = await import(path.isAbsolute(modulePath) ? pathToFileURL(modulePath).href : modulePath);
const { chromium } = pw.chromium ? pw : pw.default;
process.env.AMB_CATALOG = "off";
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "boji-office-browser-"));
const out = path.resolve(process.env.BOJI_OFFICE_REPORT_DIR || "build/office-browser"); fs.mkdirSync(out, { recursive: true });
const ui = path.resolve(process.env.BOJI_OFFICE_UI_DIR || "build/web-ui");
const token = "office-isolated-browser-fixture";
const app = new App(loadConfig({ dataDir: path.join(temp, "data"), env: {
  AMB_UI_PORT: "0", AMB_AGENT: "off", AMB_UI_TOKEN: token, AMB_DEFAULT_MODEL: "fixture",
  AMB_MAGPIE_BASE_URL: "http://127.0.0.1:9/v1", AMB_MAGPIE_API_KEY: "fixture",
} }), { printQrToTerminal: false });
for (const [id, name] of [["working", "代码小助手"], ["waiting", "等审批的 Bot"], ["idle", "休息中的画家"], ["offline", "办公室电脑"]]) {
  app.store.createBot({ id, name, defaultModel: "fixture", settings: { avatar: ({working:"blue",waiting:"yellow",idle:"boji",offline:"law"})[id] } });
  app.workspaces.active(id);
}
const conversation = app.store.ensureConversation("idle", "web", "console");
app.store.addMessage(conversation.id, "user", "既有会话，不要创建新会话");
app.runtime.busyBots = () => ["working"];
const offline = app.workspaces.active("offline");
app.store.db.prepare("INSERT INTO execution_devices(id,name,kind) VALUES('office-fixture-pc','办公室 Windows','connector')").run();
app.store.db.prepare("UPDATE bot_workspaces SET device_id='office-fixture-pc' WHERE id=?").run(offline.id);
const report = { ok: false, checks: [], browserErrors: [], modelRequests: [] };
const check = (s, condition = true) => { assert.ok(condition, s); report.checks.push(s); };
let browser;
try {
  await app.start();
  app.store.insertApproval({ id: "office-approval", code: "FIXTURE1", kind: "approval", botId: "waiting", conversationId: "waiting:web:console", sessionId: "fixture", tool: "write", detail: "isolated fixture only", reason: "fixture approval", payload: "{}", createdAt: Date.now(), expiresAt: Date.now() + 3600000, blocking: true });
  app.workspaces.bindApproval("office-approval", "waiting");
  const origin = new URL(app.web.url).origin;
  const unauth = await fetch(origin + "/amb/api/agent?office=1");
  check("office snapshot requires authentication", unauth.status === 401 || unauth.status === 403);
  const authenticated = await fetch(origin + "/amb/api/agent?office=1", { headers: { "x-amb-token": token } }).then(r => r.json());
  check("real API includes office only when requested", authenticated.office?.agents?.working.state === "working");
  const normal = await fetch(origin + "/amb/api/agent", { headers: { "x-amb-token": token } }).then(r => r.json());
  check("ordinary polling payload remains unchanged", !("office" in normal));
  check("API maps actual pending approval to waiting", authenticated.office.agents.waiting.state === "waiting");
  check("API distinguishes offline PC", authenticated.office.agents.offline.state === "offline");
  check("API exposes no device credentials", !JSON.stringify(authenticated.office).match(/token_hash|privateKey|password|secret|config/));

  browser = await chromium.launch({ channel: process.env.BOJI_OFFICE_BROWSER_CHANNEL, headless: true, args: ["--no-proxy-server", "--enable-unsafe-swiftshader"] });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1050 } });
  await context.addInitScript(() => { localStorage.setItem("amb-lang", "zh-CN"); if(!localStorage.getItem("amb-theme"))localStorage.setItem("amb-theme", "light"); });
  const page = await context.newPage(); page.setDefaultTimeout(20000);
  page.on("pageerror", e => report.browserErrors.push(e.stack || e.message));
  page.on("console", m => { if(m.type()==="error") (report.consoleErrors ??= []).push([m.text(),m.location().url.split("?")[0]]); });
  let polls=0; const sceneRequests=[];
  page.on("request", r => { if(r.url().includes("/amb/api/agent"))polls++; if(r.url().includes("office-scene-engine-"))sceneRequests.push(r.url()); if(r.method()==="POST" && /\/(chat|generate|completions)(?:[/?]|$)/.test(r.url()))report.modelRequests.push(r.url()); });
  await page.route("**/amb/static/built/**", r => r.fulfill({path:path.join(ui,new URL(r.request().url()).pathname.slice("/amb/static/".length))}));
  await page.route(origin+"/",r=>r.fulfill({path:path.join(ui,"index.html"),contentType:"text/html"}));
  await context.request.get(origin+"/?token="+token); await page.goto(origin+"/#/chat/idle",{waitUntil:"domcontentloaded"}); await page.locator(".workspace-chip").first().waitFor();
  check("Ordinary chat does not download Three.js or the scene",sceneRequests.length===0);
  await page.getByRole("button",{name:"智能体工作台",exact:true}).click();await page.locator('.office-stage[data-ready="true"]').waitFor();
  const scene = fn => page.evaluate(`(${fn.toString()})(document.querySelector('.office-canvas').__officeScene)`);
  await page.locator('.office-station[data-state="working"]').waitFor(); await page.waitForFunction(()=>document.querySelector('.office-canvas').__officeScene.metrics.frames>2);
  check("Renderer uses a real WebGL 3D scene",await scene(e=>e.renderer.isWebGLRenderer&&e.scene.isScene));
  check("Scene remains an on-demand chunk",sceneRequests.length===1);
  check("All real identities are present",await scene(e=>Object.keys(e.chars).length===4&&e.chars.idle.a.avatar.key==="boji"&&e.chars.working.a.avatar.key==="blue"));
  check("Real work, approval, idle and offline states reach characters",await scene(e=>e.chars.working.mode==="work"&&e.chars.waiting.mode==="ask"&&e.chars.idle.mode==="idle"&&e.chars.offline.mode==="sleep"));
  check("Idle agent starts in the lounge rather than at a workstation",await scene(e=>e.chars.idle.spot&&e.chars.idle.pos.distanceTo(e.chars.idle.seat.pos)>2));
  const firstClock=await scene(e=>({second:e.floor.screen.userData.clock.second,time:e.floor.screen.userData.clock.time,texture:e.floor.screen.userData.tex.uuid}));
  check("Wall display contains a padded 24-hour clock",/^\d{2}:\d{2}:\d{2}$/.test(firstClock.time));
  await page.waitForFunction(second=>document.querySelector('.office-canvas').__officeScene.floor.screen.userData.clock.second>=second+2,firstClock.second,{timeout:6000,polling:100});const secondClock=await scene(e=>({second:e.floor.screen.userData.clock.second,texture:e.floor.screen.userData.tex.uuid}));
  check("Wall clock advances every second without allocating textures",secondClock.second-firstClock.second>=2&&secondClock.second-firstClock.second<=3&&firstClock.texture===secondClock.texture);
  check("Added office furnishings are present in the baked scene",await scene(e=>e.floor.decorations.length>=6));
  await page.waitForFunction(()=>document.querySelector('.office-canvas').__officeScene.floor.artwork.ready);
  report.artwork=await scene(e=>{
    const a=e.floor.artwork,m=a.material;
    return {ready:a.ready,placement:a.placement,source:a.source,width:a.width,height:a.height,pixels:[m.map.image.width,m.map.image.height],roughness:m.roughness};
  });
  check("Geometric print is framed in the requested left-wall position",report.artwork.ready&&report.artwork.placement==='left-wall-clock-right'&&report.artwork.source==='geometric-print');
  check("Artwork preserves portrait proportions, matte paper and bounded GPU size",Math.abs(report.artwork.width/report.artwork.height-384/746)<.01&&report.artwork.roughness===1&&report.artwork.pixels[0]===384&&report.artwork.pixels[1]===746);
  check("Material refinement removes floating label ornaments",await scene(e=>!e.floor.signAtlas&&e.floor.decorations.includes('natural-materials')));
  check('The studio has two independent floors and a seated owner outside the bot roster',await scene(e=>
    e.floors.length===2 && e.office.group.visible && !e.lounge.group.visible &&
    !e.office.rest.length && !e.lounge.seats.length && !e.office.billiards && e.owner.model.sit===1 &&
    e.owner.label.element.textContent==='波吉' && e.office.decorations.includes('glass-office')));
  const switchFloor = async n => {
    await page.locator('.office-floor-select button').nth(n).click();
    await page.waitForFunction(n=>document.querySelector('.office-canvas').__officeScene.floorIndex===n,n);
  };
  const takeLift = async level => {
    const {x,y} = await scene(e => {
      const lift = e.floor.lift;
      const point = lift.cabin.clone().set(-13.48, 3.6, lift.lobby.z).project(e.camera);
      const rect = e.cv.getBoundingClientRect();
      return {x:rect.left + (point.x + 1) * rect.width / 2, y:rect.top + (1 - point.y) * rect.height / 2};
    });
    await page.mouse.click(x,y);
    await page.waitForFunction(n=>document.querySelector('.office-canvas').__officeScene.floorIndex===n,level);
  };
  await takeLift(1);
  await takeLift(0);
  check('The lift in the scene can be clicked in both directions');
  await page.locator('.office-owner').click();
  await page.waitForFunction(()=>document.querySelector('.office-canvas').__officeScene.followOwner);
  report.ownerTour = await scene(e => {
    const c = e.owner, phases = [];
    let drinks = false, visits = false, followed = true, rides = 0, maxStep = 0, throughGlass = false;
    for (let n=0; n<2700; n++) {
      const prior = c.pos.clone(), oldLevel = c.level;
      e.t += .05;
      e._update(.05);
      maxStep = Math.max(maxStep, c.pos.distanceTo(prior));
      if (c.level !== oldLevel) {
        if (e.floor.lift.slide !== 0 || c.pos.distanceTo(e.floor.lift.cabin) > .01) throw Error('lift crossed before closing');
        rides++;
      }
      if (oldLevel === 0 && prior.z < -1.1 && c.pos.z < -1.1 && (prior.x - 4.15) * (c.pos.x - 4.15) < 0) throughGlass = true;
      if (oldLevel === 0 && (prior.z + 1.1) * (c.pos.z + 1.1) < 0 && prior.x > 6.14) throughGlass = true;
      followed &&= e.floorIndex === c.level && c.model.root.parent === e.floor.inner;
      visits ||= c.phase === 'visit' && !c.path.length && c.visiting === 'working' && c.pos.distanceTo(e.chars.working.pos) < 2;
      drinks ||= c.level === 1 && c.model.cup.visible && c.model.sit > .9;
      if (phases.at(-1) !== c.phase) phases.push(c.phase);
      if (drinks && c.phase === 'desk' && !c.path.length && c.model.sit > .98) break;
    }
    return {phases, drinks, visits, followed, rides, maxStep, throughGlass, back:c.phase === 'desk' && !c.path.length && c.model.sit > .98};
  });
  const tour = report.ownerTour;
  check('Boji walks to the occupied workstation and has tea before sitting back down',tour.visits && tour.drinks && tour.back);
  check('Owner tracking crosses two closed lift doors with no jumps or glass shortcuts',tour.followed && tour.rides===2 && tour.maxStep<.12 && !tour.throughGlass);
  await page.locator('.office-owner').click();
  await switchFloor(1);
  check('The divider separates the full ping pong rally from both pool players',await scene(e=>{
    const table = e.lounge.rest.filter(s=>s.activity==='pingpong');
    const pool = e.lounge.rest.filter(s=>s.activity==='billiards');
    const screen = e.lounge.obstacles.find(o=>o.maxX-o.minX<.2 && o.maxZ-o.minZ>8 && o.minX<0);
    return screen && table.length===2 && pool.length===2 && table.every(s=>s.pos.x > screen.maxX + 2) &&
      pool.every(s=>s.pos.x < screen.minX-.7) && Math.abs(table[0].pos.z-table[1].pos.z)>6;
  }));
  report.routeFailures=await scene(e=>{
    const failures=[], room=e.lounge, door=room.quietDoor;
    for(const [i,s] of room.rest.entries()){
      const sport=['pingpong','badminton','billiards'].includes(s.activity);
      const start=s.approach.clone().set(door.x+(sport?2:-2),0,0);
      const route=room.route(start,s.approach),end=route.at(-1);
      if(!end || Math.hypot(end.x-s.approach.x,end.z-s.approach.z)>.05 || (s.pos.x<door.x)!==sport) failures.push(i);
      let previous=start;
      for (const point of route) {
        const fraction=(door.x-previous.x)/(point.x-previous.x);
        if(fraction>=0 && fraction<=1 && Math.abs(previous.z+(point.z-previous.z)*fraction)>door.opening-.37) failures.push(i);
        previous=point;
      }
    }
    return failures;
  });
  check('Every activity is in the right room and the only crossing is the acoustic door',report.routeFailures.length===0);
  check('The two door leaves open for an approaching guest and close after departure',await scene(e=>{
    const room=e.lounge,door=room.quietDoor;
    room.updateDoor([{level:1,model:true,pos:{x:door.x,z:0}}],1);
    const opened=door.panels[1].position.z>door.opening;
    room.updateDoor([],1);
    return opened && door.slide<.01;
  }));

  report.billiards=await scene(e=>{
    const original=structuredClone(e.agents),idle=e.chars.idle,game=e.floor.billiards;
    let seed = 1;
    game.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    idle.poolCooldown=0;e._nextBreak(idle,'billiards');idle.wander=150;
    let aimed=false,moved=false,steps=0;const cueStart=[game.balls[0].x,game.balls[0].z];
    while(game.shots<2&&steps++<1200){e.t+=.05;e._update(.05);aimed ||= idle.model.cue.visible&&idle.model.rig.rotation.x>.10;moved ||= Math.hypot(game.balls[0].x-cueStart[0],game.balls[0].z-cueStart[1])>.03;}
    const solo={shots:game.shots,mode:game.mode,aimed,moved};
    e.chars.waiting.preferredActivity='billiards';
    e.setData({agents:original.map(a=>a.id==='waiting'?{...a,status:'idle',pending:0}:a)});
    idle.wander=e.chars.waiting.wander=150;
    steps=0;const first=game.shots;
    while(game.shots<first+5&&steps++<2100){e.t+=.05;e._update(.05);}
    const paired=game.log.filter(s=>s.mode==='duo'&&s.shot>first);
    const duo={mode:game.mode,players:game.players.slice(),shots:paired.map(s=>s.player),
      turns:paired.every((s,i)=>!i||(s.player===paired[i-1].player)===(paired[i-1].potted&&!paired[i-1].foul)),
      bothHolding:[idle,e.chars.waiting].every(c=>c.model.cue.visible)};
    e.setData({agents:original.map(a=>a.id==='waiting'?{...a,status:'working',pending:0}:a)});
    const leaveAt=game.shots;steps=0;
    while((game.shots<=leaveAt||e.chars.waiting.path.length||e.chars.waiting.pose!=='sit')&&steps++<1200){e.t+=.05;e._update(.05);}
    const afterPartnerLeaves={mode:game.mode,stillPlaying:game.shots>leaveAt,partnerAtWork:e.chars.waiting.pose==='sit'&&e.chars.waiting.activity==='work'&&!e.chars.waiting.spot};
    e.setData({agents:original});
    return {solo,duo,afterPartnerLeaves,balls:game.balls.length};
  });
  check("A lone bot walks to the table, aims with a cue and actually strikes moving balls",report.billiards.solo.mode==='solo'&&report.billiards.solo.shots>=2&&report.billiards.solo.aimed&&report.billiards.solo.moved);
  check("Two bots share the table and keep legal pots",report.billiards.duo.mode==='duo'&&new Set(report.billiards.duo.shots).size===2&&report.billiards.duo.turns);
  check("A partner can return to work while the remaining bot continues solo",report.billiards.afterPartnerLeaves.mode==='solo'&&report.billiards.afterPartnerLeaves.stillPlaying&&report.billiards.afterPartnerLeaves.partnerAtWork);
  check("Pool replaces the exercise mats and is placed in the open middle",await scene(e=>e.floor.decorations.includes('billiards-table')&&!e.floor.decorations.includes('stretch-mats')&&e.floor.billiards.balls.length===16));
  check("The shipped 3D bundle clears all fifteen balls and reracks", await scene(e => {
    let seed = 1;
    const match = new e.floor.billiards.constructor(() => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
    match.setPlayers(["idle"]);
    for (let step = 0; step < 3000 && match.phase !== "cleared"; step++) match.update(.05);
    if (match.balls.filter(ball => ball.id && ball.pocketed).length !== 15) return false;
    for (let step = 0; step < 34; step++) match.update(.05);
    return match.balls.every(ball => !ball.pocketed);
  }));
  check("The pool mesh skips repeat GPU uploads when ball positions stay fixed", await scene(e => {
    e.floor.updatePoolMeshes();
    const version = e.floor.poolBalls.instanceMatrix.version;
    e.floor.updatePoolMeshes();
    return e.floor.poolBalls.instanceMatrix.version === version;
  }));
  report.breakRhythm=await scene(e=>{
    const original=structuredClone(e.agents);
    e.setData({agents:original.map(a=>a.id==='waiting'?{...a,status:'idle',pending:0}:a)});
    const ids=['idle','waiting'],stats=Object.fromEntries(ids.map(id=>[id,{visits:[],activities:[],poolSeconds:0}]));
    for(const id of ids){const c=e.chars[id];if(c.activity==='billiards')e._nextBreak(c);c.poolCooldown=0;e._nextBreak(c,'billiards');stats[id].activities.push({at:0,activity:c.activity});stats[id].visits.push({start:0,end:null});}
    let workingStayed=true,duo=false,solo=false,cooldownViolation=false;
    for(let n=1;n<=9000;n++){
      const at=n/10;for(const id of ids)if(e.chars[id].activity==='billiards')stats[id].poolSeconds+=.1;
      e.t+=.1;e._update(.1);duo ||= e.floor.billiards.mode==='duo';solo ||= e.floor.billiards.mode==='solo';
      workingStayed &&= e.chars.working.activity==='work';
      for(const id of ids){const c=e.chars[id],s=stats[id],prior=s.activities.at(-1).activity;cooldownViolation ||= c.activity==='billiards'&&c.poolCooldown>0;
        if(c.activity!==prior){s.activities.push({at,activity:c.activity});if(prior==='billiards')s.visits.at(-1).end=at;if(c.activity==='billiards')s.visits.push({start:at,end:null});}
      }
    }
    for(const s of Object.values(stats)){s.maxVisit=Math.max(...s.visits.filter(v=>v.end!==null).map(v=>v.end-v.start));s.minGap=Math.min(...s.visits.slice(1).map((v,i)=>v.start-s.visits[i].end));s.unique=[...new Set(s.activities.map(v=>v.activity))];s.poolFraction=s.poolSeconds/900;}
    e.setData({agents:original});return {seconds:900,stats,workingStayed,duo,solo,cooldownViolation};
  });
  check('Pool breaks end within 47 seconds including every aiming walk',Object.values(report.breakRhythm.stats).every(s=>s.maxVisit<=47.11&&s.visits.length>=2));
  check('Each bot spends at least four minutes away from pool between visits',Object.values(report.breakRhythm.stats).every(s=>s.minGap>=239.9)&&!report.breakRhythm.cooldownViolation);
  check('A fifteen-minute idle simulation uses every facility and spends under 20% playing pool',Object.values(report.breakRhythm.stats).every(s=>s.unique.length===8&&s.poolFraction<.2));
  check('Long-running breaks retain solo and duo play while working bots stay at work',report.breakRhythm.solo&&report.breakRhythm.duo&&report.breakRhythm.workingStayed);

  // Real document reloads with animation paused make checkpoint continuity exact.
  await page.emulateMedia({reducedMotion:'reduce'});
  const poolBeforeReload=await scene(e=>{
    const c=e.chars.idle,g=e.floor.billiards;e.active=true;if(c.activity==='billiards')e._nextBreak(c);c.poolCooldown=0;e._nextBreak(c,'billiards');const start=g.shots;
    for(let n=0;n<600&&g.shots===start;n++){e.t+=.05;e._update(.05);}
    e.setActive(false);e.persist();return {shots:g.shots,balls:g.snapshot().balls,activity:c.activity,remaining:c.wander};
  });
  await page.reload({waitUntil:'domcontentloaded'});await page.locator('.office-stage[data-ready="true"]').waitFor();
  await switchFloor(1);
  report.reloadDuringPool=await scene(e=>({shots:e.floor.billiards.shots,balls:e.floor.billiards.snapshot().balls,activity:e.chars.idle.activity,remaining:e.chars.idle.wander}));
  check('Refreshing during a pool visit preserves balls, shot count and remaining break time',poolBeforeReload.shots>0&&JSON.stringify(report.reloadDuringPool)===JSON.stringify(poolBeforeReload));
  const cooldownBeforeReload=await scene(e=>{const c=e.chars.idle;e.active=true;c.wander=0;e._update(.1);e.setActive(false);e.persist();return {activity:c.activity,remaining:c.wander,cooldown:c.poolCooldown};});
  await page.reload({waitUntil:'domcontentloaded'});await page.locator('.office-stage[data-ready="true"]').waitFor();
  await switchFloor(1);
  report.reloadDuringCooldown=await scene(e=>{const c=e.chars.idle;return {activity:c.activity,remaining:c.wander,cooldown:c.poolCooldown};});
  check('Refreshing after pool keeps the current activity and the personal cooldown',cooldownBeforeReload.activity!=='billiards'&&cooldownBeforeReload.cooldown>=240&&JSON.stringify(report.reloadDuringCooldown)===JSON.stringify(cooldownBeforeReload));
  check('A pool invitation cannot override a restored cooldown',await scene(e=>{e._nextBreak(e.chars.idle,'billiards');return e.chars.idle.activity!=='billiards'&&e.chars.idle.poolCooldown>0;}));
  await page.emulateMedia({reducedMotion:'no-preference'});await scene(e=>{e.active=true;});
  report.chineseStudio = await scene(e=>{
    const c=e.chars.idle,visits=[],before=[c.x,c.y];
    for(let activity=0;activity<9;activity++){
      c.poolCooldown=0;e._nextBreak(c);e._update(.05);
      let steps=0;while((c.path.length||c.departure)&&steps++<1400){e.t+=.05;e._update(.05);}
      for(let settle=0;settle<25;settle++){e.t+=.05;e._update(.05);}
      visits.push({activity:c.activity,arrived:!c.path.length,pose:c.pose,book:c.model.book.visible,cup:c.model.cup.visible,cue:c.model.cue.visible,racket:c.model.bat?.visible});
    }
    return {visits,before,stations:e.floor.rest.length,seats:e.office.seats.length,decorations:e.floor.decorations,geometry:e.renderer.info.memory.geometries};
  });
  check("Idle rotation reaches both sports and all six other activities",new Set(report.chineseStudio.visits.map(v=>v.activity)).size===8&&report.chineseStudio.visits.every(v=>v.arrived));
  check("Reading actually holds an open book",report.chineseStudio.visits.some(v=>v.activity==='read'&&v.book));
  check("Tea station actually holds a cup",report.chineseStudio.visits.some(v=>v.activity==='tea'&&v.cup));
  check("Sofa supports a seated nap",report.chineseStudio.visits.some(v=>v.activity==='nap'&&v.pose==='sit'));
  check("Billiards activity equips a real cue rather than idle standing",report.chineseStudio.visits.some(v=>v.activity==='billiards'&&v.pose==='stand'&&v.cue));
  check("Eight workstations preserve spare reserved activity capacity",report.chineseStudio.stations>20&&report.chineseStudio.seats===8);
  check('Both sports equip rackets on arrival',['badminton','pingpong'].every(activity=>report.chineseStudio.visits.some(v=>v.activity===activity&&v.racket)));
  await switchFloor(0);
  report.ergonomics=await scene(e=>{
    for(let i=0;i<70;i++){e.t+=.05;e._update(.05);}e.scene.updateMatrixWorld(true);
    const c=e.chars.working,wrists=c.model.hands.map(h=>{const p=h.getWorldPosition(c.pos.clone());return {height:p.y,reach:c.seat.pos.z-p.z,lateral:Math.abs(p.x-c.seat.pos.x)};});
    return {wrists,chairSlide:c.seat.chair.slide,chairBatches:e.floor.chairMeshes.length,instances:e.floor.chairMeshes.map(m=>m.count),screenPixels:[c.seat.display.material.map.image.width,c.seat.display.material.map.image.height]};
  });
  check('Working wrists actually meet the keyboard instead of typing in midair',report.ergonomics.wrists.every(h=>Math.abs(h.height-1.28)<.04&&Math.abs(h.reach-.55)<.04&&h.lateral<.3));
  check('Eight moving ergonomic chairs use two shared instanced batches',report.ergonomics.chairBatches===2&&report.ergonomics.instances.every(n=>n===8)&&report.ergonomics.chairSlide<.01);
  check('Laptop displays share a small readable work surface',report.ergonomics.screenPixels[0]===256&&report.ergonomics.screenPixels[1]===160);
  await switchFloor(1);
  check('Pausing freezes exact character and furniture poses during clock-only redraws',await scene(e=>{
    const c=e.chars.idle;c.poolCooldown=0;e._nextBreak(c,'tea');for(let n=0;n<1400&&(c.path.length||c.departure);n++){e.t+=.05;e._update(.05);}for(let n=0;n<30;n++){e.t+=.05;e._update(.05);}
    const pose=()=>JSON.stringify({arms:c.model.arms.map(a=>a.quaternion.toArray()),cup:c.model.cup.quaternion.toArray(),rig:c.model.rig.position.toArray(),chairs:e.floor.seats.map(s=>[s.chair.slide,s.chair.swivel]),bamboo:e.floor.motion.map(g=>g.rotation.z)});
    const before=pose();e.setActive(false);e._update(0);const identical=pose()===before;e.setActive(true);return identical;
  }));
  const transitions=await scene(e=>{
    const original=structuredClone(e.agents),c=e.chars.idle;
    e.setData({agents:original.map(a=>a.id==='idle'?{...a,status:'working'}:a)});
    let frames=0;while((c.path.length||c.departure||c.pose!=='sit')&&frames++<1800){e.t+=.05;e._update(.05);}
    const working=c.level===0&&c.model.root.parent===e.office.inner&&c.pose==='sit'&&Math.hypot(c.pos.x-c.seat.pos.x,c.pos.z-c.seat.pos.z)<.05&&!c.spot;
    e.setData({agents:original});return {working,frames};
  });
  check("Starting work immediately seats the bot on the office floor",transitions.working&&transitions.frames===0);
  await switchFloor(0);
  await scene(e=>e.fit());
  report.cameraFraming=await scene(e=>{
    e.camera.updateMatrixWorld(true);const points=[[-15.4,0,-10.4],[15.4,0,-10.4],[-15.4,0,10.4],[15.4,0,10.4],[-15,7,-10],[-15,7,10],[15,7,-10]].map(p=>e.controls.target.clone().set(...p).project(e.camera));
    return {zoom:e.camera.zoom,maxX:Math.max(...points.map(p=>p.x)),minX:Math.min(...points.map(p=>p.x)),maxY:Math.max(...points.map(p=>p.y)),minY:Math.min(...points.map(p=>p.y))};
  });
  check('The full-office camera fills the available space with all edges visible',report.cameraFraming.maxX<=.92&&report.cameraFraming.minX>=-.92&&report.cameraFraming.maxY<=.92&&report.cameraFraming.minY>=-.92&&Math.max(report.cameraFraming.maxX-report.cameraFraming.minX,report.cameraFraming.maxY-report.cameraFraming.minY)>1.79);
  const canvas=page.locator('.office-canvas'),zoomBefore=await scene(e=>e.camera.zoom);await canvas.focus();await canvas.press('+');
  check('Keyboard zoom works from the focused scene',await scene(e=>e.camera.zoom)>zoomBefore);
  const targetBefore=await scene(e=>e.controls.target.x);await canvas.press('ArrowRight');check('Keyboard camera panning works',Math.abs(await scene(e=>e.controls.target.x)-targetBefore)>.1);await canvas.press('Home');
  const headPoint=await scene(e=>{e.scene.updateMatrixWorld(true);const c=e.chars.working,p=c.model.head.getWorldPosition(c.pos.clone()).project(e.camera),r=e.cv.getBoundingClientRect();return {x:r.left+(p.x+1)*r.width/2,y:r.top+(1-p.y)*r.height/2};});
  await page.mouse.dblclick(headPoint.x,headPoint.y);await page.waitForTimeout(900);
  report.focusResult=await scene(e=>({selected:e.selected,zoom:e.camera.zoom,motion:!!e.cameraMotion,target:e.controls.target.toArray(),position:e.chars.working.pos.toArray()}));
  check('Double-clicking a character selects it and smoothly frames its actual position',await scene(e=>e.selected==='working'&&e.camera.zoom>=1.9&&!e.cameraMotion&&Math.hypot(e.controls.target.x-e.chars.working.pos.x,e.controls.target.z-e.chars.working.pos.z)<.01));
  await page.screenshot({path:path.join(out,'studio-work-detail.png')});
  await canvas.focus();await canvas.press('Escape');await page.waitForFunction(()=>!document.querySelector('.office-canvas').__officeScene.selected);check('Escape clears selection without leaving the office',await scene(e=>!e.selected));await canvas.press('Home');
  await page.screenshot({path:path.join(out,"studio-light-desktop.png")});
  await page.getByRole('button',{name:'切换至深色模式',exact:true}).click();await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');await page.waitForTimeout(400);await page.screenshot({path:path.join(out,"studio-dark-desktop.png")});
  check("Footer theme toggle updates both app and scene",await scene(e=>e.dark===true));
  await page.locator('.office-station[data-bot-id="idle"] .office-seat').click();await page.locator('.office-bot-detail').waitFor();check("Selection opens the correct existing bot",(await page.locator('.office-bot-detail').innerText()).includes('休息中的画家'));
  // Camera transitions intentionally run at 60 fps. Sample the steady scene on the browser clock.
  await page.waitForFunction(() => {
    const engine = document.querySelector('.office-canvas').__officeScene;
    return !engine.cameraMotion && performance.now() > (engine.cameraActiveUntil || 0);
  });
  const pollBefore = polls;
  report.performance = await scene(async e => {
    const frames = e.metrics.frames, start = performance.now();
    await new Promise(resolve => setTimeout(resolve, 2200));
    return {
      sampleFrames: e.metrics.frames - frames, sampleMs: performance.now() - start,
      metrics: {...e.metrics}, canvasPixels: e.cv.width * e.cv.height,
      geometryCount: e.renderer.info.memory.geometries, textureCount: e.renderer.info.memory.textures,
    };
  });
  check("Canvas resolution is bounded", report.performance.canvasPixels <= 2001000);
  check("Steady animation uses a bounded 24 or 30 fps schedule",
    [24,30].includes(report.performance.metrics.targetFps) && report.performance.sampleFrames > 0 && report.performance.sampleFrames <= 70);
  check("Animation creates no per-frame API traffic", polls - pollBefore <= 2);
  await page.getByRole('button',{name:'暂停动效',exact:true}).click();await page.waitForTimeout(500);const f=await scene(e=>({frames:e.metrics.frames,t:e.t,second:e.floor.screen.userData.clock.second,pool:JSON.stringify(e.floor.billiards.balls)}));await page.waitForTimeout(1250);const paused=await scene(e=>({frames:e.metrics.frames,t:e.t,second:e.floor.screen.userData.clock.second,pool:JSON.stringify(e.floor.billiards.balls)}));check("Paused characters stay still while the wall clock keeps ticking",paused.t===f.t&&paused.frames-f.frames<=2&&paused.second>f.second);check("Pausing animation also freezes every billiard ball",paused.pool===f.pool);
  await scene(e=>e.persist());const pos=await scene(e=>({x:e.chars.idle.x,y:e.chars.idle.y}));await page.reload({waitUntil:'domcontentloaded'});await page.locator('.office-stage[data-ready="true"]').waitFor();await page.waitForFunction(()=>document.querySelector('.office-canvas').__officeScene.chars.idle?.mode==='idle');
  await switchFloor(1);
  check("Refresh retains theme choice",await page.evaluate(()=>document.documentElement.dataset.theme==='dark'));
  check("Refresh preserves lounge position",await page.evaluate(p=>{const c=document.querySelector('.office-canvas').__officeScene.chars.idle;return Math.hypot(c.x-p.x,c.y-p.y)<.2},pos));
  await page.getByRole('button',{name:'切换至浅色模式',exact:true}).click();await page.setViewportSize({width:390,height:844});await page.waitForTimeout(400);check("Phone has no horizontal overflow",await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(out,"studio-light-mobile.png")});

  await page.setViewportSize({width:1500,height:1050});
  await page.getByRole('button',{name:'开启动效',exact:true}).click();
  await scene(e=>{e.chars.idle.wander=0;e.invalidate()});const walkBefore=await scene(e=>[e.chars.idle.x,e.chars.idle.y]);
  // A seated bot first stands up (.65 s). Wait for observed travel rather than
  // racing that transition against an 800 ms timer on a software WebGL renderer.
  await page.waitForFunction(p=>{const c=document.querySelector('.office-canvas').__officeScene.chars.idle;return Math.hypot(c.x-p[0],c.y-p[1])>.05;},walkBefore,{timeout:5000});check("Idle characters really walk along room routes");
  await page.emulateMedia({reducedMotion:'reduce'});await page.waitForTimeout(300);check("System reduced-motion preference pauses 3D animation",await scene(e=>!e.active));await page.emulateMedia({reducedMotion:'no-preference'});
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});Object.defineProperty(document,'visibilityState',{configurable:true,get:()=> 'hidden'});document.dispatchEvent(new Event('visibilitychange'))});await page.waitForTimeout(400);const hiddenFrames=await scene(e=>e.metrics.frames);await page.waitForTimeout(500);check("Visibility-change handling stops continuous GPU drawing",await scene(e=>e.metrics.frames)===hiddenFrames);await page.evaluate(()=>{delete document.hidden;delete document.visibilityState;document.dispatchEvent(new Event('visibilitychange'))});
  await scene(e=>{window.fixtureAgents=structuredClone(e.agents);e.setData({agents:Array.from({length:53},(_,i)=>({...window.fixtureAgents[0],id:'large-fixture-'+i,name:'Agent '+i,status:'idle',pending:0}))});});await page.waitForTimeout(200);
  check("Large rosters keep at most twenty detailed characters on screen",await scene(e=>Object.keys(e.chars).length===53&&Object.values(e.chars).filter(c=>c.model).length===20));
  check('All twenty desks are reachable from the study and lead to the lift',await scene(e=>{
    const room=e.office, lobby=room.lift.lobby;
    return room.seats.every(seat=>{
      const stop=lobby.clone().set(seat.pos.x+.82,0,seat.lane);
      return room.route(room.ownerApproach,stop).at(-1)?.distanceTo(stop)<.05 &&
        room.route(stop,lobby).at(-1)?.distanceTo(lobby)<.05;
    });
  }));
  await scene(e=>e.setPage(2));await page.waitForTimeout(150);check("Roster paging exposes the remainder of a large roster",await scene(e=>Object.values(e.chars).filter(c=>c.model).length===13&&e.page===2&&e.floorIndex===1));
  await scene(e=>e.select({type:'agent',id:'large-fixture-1'}));await page.waitForTimeout(150);check("Selecting an agent switches to its actual floor",await scene(e=>e.floorIndex===1&&e.page===0&&!!e.chars['large-fixture-1'].model));
  check("Floor changes release old static geometry",await scene(e=>e.renderer.info.memory.geometries<90));
  report.rallies = await scene(e => {
    const courts = e.lounge.courts;
    const games = courts.map(court => {
      let seed = 133;
      const game = court.game;
      game.setPlayers(null, null);
      game.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
      return { activity: court.activity, strokes: [], hit: false, jumped: false, points: 0 };
    });
    for (const c of Object.values(e.chars)) if (c.model) c.wander = 150;
    for (let i = 0; i < 1800; i++) {
      e.t += .04;
      e._update(.04);
      courts.forEach(({ game, ball }, index) => {
        const stats = games[index];
        if (game.phase === 'point' && game.elapsed < .04) stats.points++;
        if (game.phase !== 'flight' || !ball.visible || game.elapsed >= .04) return;
        const { kind, side } = game.last;
        const actor = e.chars[side === 1 ? game.right : game.left];
        if (!stats.strokes.includes(kind)) stats.strokes.push(kind);
        if (kind !== 'smash') return;
        stats.jumped ||= actor.model.rig.position.y > .26;
        const centre = actor.model.bat.children[1].getWorldPosition(actor.pos.clone());
        const contact = ball.parent.localToWorld(actor.pos.clone().copy(game.last));
        stats.hit ||= centre.distanceTo(contact) < .20;
      });
    }
    return games;
  });
  check('Both courts move, return, smash and score with a real pair', report.rallies.length === 2 &&
    report.rallies.every(game => game.strokes.includes('serve') && game.strokes.length >= 4 && game.hit && game.points > 1));
  check('Overhead badminton smashes lift both feet', report.rallies.find(g => g.activity === 'badminton').jumped);
  await scene(e=>{e.setData({agents:window.fixtureAgents});delete window.fixtureAgents});
  await switchFloor(0);
  await page.waitForTimeout(250);const resourceBaseline=await scene(e=>({...e.renderer.info.memory}));
  for(let i=0;i<2;i++){
    await scene(e=>window.previousEngine=e);await page.locator('.side .thread').filter({hasText:'休息中的画家'}).click();await page.locator('.composer textarea').waitFor();check('Leaving scene releases renderer '+i,await page.evaluate(()=>window.previousEngine.dead));
    await page.locator('button.office-nav').filter({hasText:'智能体工作台'}).click();await page.locator('.office-stage[data-ready="true"]').waitFor();await page.waitForTimeout(180);
  }
  await page.evaluate(()=>delete window.previousEngine);report.navigationResources={before:resourceBaseline,after:await scene(e=>({...e.renderer.info.memory}))};check("Repeated navigation keeps GPU resources bounded",report.navigationResources.after.geometries<80&&report.navigationResources.after.geometries<=resourceBaseline.geometries+2&&report.navigationResources.after.textures<=10+await scene(e=>Object.values(e.chars).filter(c=>c.model).length));
  const rawPage=await context.newPage();rawPage.on('pageerror',e=>report.browserErrors.push(e.message));await rawPage.goto(origin+'/#/office',{waitUntil:'domcontentloaded'});await rawPage.locator('.office-stage[data-ready="true"]').waitFor();check("Desktop/source mode also resolves local Three.js modules",await rawPage.evaluate(()=>document.querySelector('.office-canvas').__officeScene.renderer.isWebGLRenderer));await rawPage.close();
  check("No model request was started by the visualization",report.modelRequests.length===0);check("No browser exceptions",report.browserErrors.length===0);report.ok=true;
} catch(e){report.error=String(e.stack||e);process.exitCode=1;}finally{await browser?.close();await app.stop();fs.writeFileSync(path.join(out,"browser-report.json"),JSON.stringify(report,null,2));console.log(JSON.stringify(report,null,2));}


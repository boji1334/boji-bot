import fs from 'node:fs';
import path from 'node:path';
import {CodexUpdateControl, newer, readJson, saveJson} from './codex-update-control.mjs';
import {installedVersion} from './mac-native-package.mjs';

export function reference(base) {
  const text=fs.readFileSync(path.join(base,'app/dist/src/web/orca-release.js'),'utf8');
  const tag=text.match(/ORCA_REFERENCE_TAG\s*=\s*["'](v\d+\.\d+\.\d+)["']/)?.[1];
  if (!tag) throw Error('Orca 网页适配版本未知');
  return tag;
}
export function orcaPackage(base, tag) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag)) return null;
  const dir=path.join(base,'updates/orca-web-releases',tag);
  const manifest=readJson(path.join(dir,'release.json'));
  return manifest?.tag===tag && Array.isArray(manifest.files) && manifest.files.length ? {dir,manifest} : null;
}
export function groupsVersion(base) {
  const release = readJson(path.join(base, 'app/vendor/orca-groups/release.json'));
  if (!/^v\d+\.\d+\.\d+$/.test(release?.tag) || !/^[a-f0-9]{40}$/.test(release?.commit)) {
    throw Error('Orca 群聊引擎版本未知');
  }
  return release.tag;
}
export class MacUpdateControl extends CodexUpdateControl {
  constructor(opts) {
    super(opts);
    const self=this;
    this.plan={get version(){return self.selection().target;},notes:[]};
  }
  async check() {
    if (this.inflight) return this.inflight;
    this.checking=true;
    this.inflight=(async()=>{
      const [codex,orca]=await Promise.allSettled([this.fetchLatest(),fetch('https://api.github.com/repos/stablyai/orca/releases/latest',{headers:{'user-agent':'boji-bot'},signal:AbortSignal.timeout(10000)}).then(async r=>{
        if(!r.ok)throw Error('Orca 发布查询失败');
        const body=await r.json();
        if(body.draft||body.prerelease||!/^v\d+\.\d+\.\d+$/.test(body.tag_name))throw Error('Orca 正式版本未知');
        return body.tag_name;
      })]);
      if (codex.status==='fulfilled') this.release.latest=codex.value;
      if (orca.status==='fulfilled') this.release.orcaLatest=orca.value;
      this.checkError=[codex,orca].filter(v=>v.status==='rejected').map(v=>v.reason.message).join(' / ');
      this.release.checkedAt=Date.now();
      saveJson(path.join(this.directory,'release.json'),this.release);
    })().finally(()=>{this.checking=false;this.inflight=null;});
    return this.inflight;
  }
  selection() {
    const current=installedVersion(this.base), currentOrca=reference(this.base);
    if (!current) throw Error('找不到已启用的 Mac mini Codex');
    const latest=this.release.latest||'', orcaLatest=this.release.orcaLatest||'';
    const version=newer(latest,current)?latest:current;
    const orcaGroupsCurrent = groupsVersion(this.base);
    const orcaGroupsTarget = /^v\d+\.\d+\.\d+$/.test(orcaLatest) && newer(orcaLatest.slice(1), orcaGroupsCurrent.slice(1))
      ? orcaLatest : orcaGroupsCurrent;
    const tag = newer(orcaGroupsTarget.slice(1), currentOrca.slice(1)) ? orcaGroupsTarget : currentOrca;
    const canInstall = version !== current || tag !== currentOrca || orcaGroupsTarget !== orcaGroupsCurrent;
    return {
      current, latest, orcaCurrent: currentOrca, orcaLatest, orcaTarget: tag,
      orcaGroupsCurrent, orcaGroupsTarget, canInstall, available: canInstall,
      target: [version, tag, orcaGroupsTarget].join('+'),
    };
  }
  status() {
    return {...super.status(),...this.selection(),scope:'macmini-web',notes:[]};
  }
}

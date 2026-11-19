import fs from 'node:fs';
import path from 'node:path';
/** Small STORE ZIP builder: a connector is auditable source, not an opaque executable. */
export function connectorBundle(root:string, options:{server?:string}={}):Buffer {
  const files: Array<[string,Buffer]> = [];
  for(const name of ['codex-command.mjs','codex-install.mjs','codex/package.json','codex/package-lock.json','codex-runtime.mjs','codex-hook.mjs','codex-mcp.mjs','cli.mjs','watchdog.mjs','engine.mjs','stdio.mjs','terminal.mjs','install-runtime.mjs','ssh-discovery.mjs','install-windows.ps1','双击安装.cmd','README.md'])files.push([name,fs.readFileSync(path.join(root,'connector',name))]);
  for(const name of ['package.json','package-lock.json'])files.push(['runtime/'+name,fs.readFileSync(path.join(root,'dsh-runtime',name))]);
  for(const name of fs.readdirSync(path.join(root,'dsh-runtime','plugins')))if(name.endsWith('.mjs'))files.push(['runtime/plugins/'+name,fs.readFileSync(path.join(root,'dsh-runtime','plugins',name))]);
  if(options.server){const u=new URL(options.server);if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.search||u.hash||u.pathname!=='/')throw new Error('Invalid connector server origin');files.push(['bootstrap.json',Buffer.from(JSON.stringify({server:u.origin})+'\n')]);}
  const crc=(b:Buffer)=>{let c=0xffffffff;for(const n of b){c^=n;for(let i=0;i<8;i++)c=c&1?(c>>>1)^0xedb88320:c>>>1;}return(c^0xffffffff)>>>0;};
  const chunks:Buffer[]=[],central:Buffer[]=[];let offset=0;
  for(const[name,data]of files){const nameBytes=Buffer.from(name);const header=Buffer.alloc(30);header.writeUInt32LE(0x04034b50);header.writeUInt16LE(20,4);header.writeUInt16LE(0x800,6);header.writeUInt32LE(crc(data),14);header.writeUInt32LE(data.length,18);header.writeUInt32LE(data.length,22);header.writeUInt16LE(nameBytes.length,26);const cd=Buffer.alloc(46);cd.writeUInt32LE(0x02014b50);cd.writeUInt16LE(20,4);header.copy(cd,6,4,28);cd.writeUInt32LE(offset,42);central.push(cd,nameBytes);chunks.push(header,nameBytes,data);offset+=header.length+nameBytes.length+data.length;}
  const directory=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);end.writeUInt32LE(directory.length,12);end.writeUInt32LE(offset,16);return Buffer.concat([...chunks,directory,end]);
}

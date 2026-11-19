import {build} from 'esbuild';import fs from 'node:fs/promises';
const dest='ui/vendor/xterm';await fs.mkdir(dest,{recursive:true});
await build({stdin:{contents:"export {Terminal} from '@xterm/xterm';export {FitAddon} from '@xterm/addon-fit';",resolveDir:process.cwd(),sourcefile:'xterm-entry.js'},bundle:true,minify:true,format:'esm',target:'es2022',outfile:dest+'/terminal.js',legalComments:'eof'});
await fs.copyFile('node_modules/@xterm/xterm/css/xterm.css',dest+'/xterm.css');
await fs.copyFile('node_modules/@xterm/xterm/LICENSE',dest+'/LICENSE');
console.log('Vendored terminal and fit addon for native modules and lazy browser bundles.');

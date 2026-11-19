/** Export the original robot icon to desktop/package/browser icon formats without changing its artwork. */
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');

if (!process.versions.electron) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), [__filename], { cwd: root, env, stdio: 'inherit', windowsHide: true });
  child.on('error', error => { console.error(error.message); process.exitCode = 1; });
  child.on('exit', code => { process.exitCode = code ?? 1; });
} else {
  const { app, nativeImage } = require('electron');
  app.disableHardwareAcceleration();
  app.whenReady().then(() => {
    const source = nativeImage.createFromPath(path.join(root, 'assets/branding/boji-bot.png'));
    const { width, height } = source.getSize();
    if (source.isEmpty() || width !== height || width < 1024) throw new Error('Expected a square Boji Bot logo of at least 1024 pixels.');
    const images = new Map();
    const png = size => {
      if (!images.has(size)) images.set(size, source.resize({ width: size, height: size, quality: 'best' }).toPNG());
      return images.get(size);
    };
    const outputs = [];
    const save = (relative, buffer) => {
      const file = path.join(root, relative);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, buffer);
      outputs.push(relative);
    };

    // All supported desktop targets run modern Windows, where PNG-compressed ICO frames are supported.
    const sizes = [16, 20, 24, 32, 40, 48, 64, 96, 128, 256];
    const frames = sizes.map(size => png(size));
    const directory = Buffer.alloc(6 + 16 * sizes.length);
    directory.writeUInt16LE(1, 2);
    directory.writeUInt16LE(sizes.length, 4);
    let offset = directory.length;
    sizes.forEach((size, index) => {
      const position = 6 + 16 * index;
      directory[position] = size % 256;
      directory[position + 1] = size % 256;
      directory.writeUInt16LE(1, position + 4);
      directory.writeUInt16LE(32, position + 6);
      directory.writeUInt32LE(frames[index].length, position + 8);
      directory.writeUInt32LE(offset, position + 12);
      offset += frames[index].length;
    });
    save('assets/icon.ico', Buffer.concat([directory, ...frames]));

    const chunk = (type, content) => {
      const header = Buffer.alloc(8);
      header.write(type, 0, 4, 'ascii');
      header.writeUInt32BE(content.length + 8, 4);
      return Buffer.concat([header, content]);
    };
    const macFrames = [['icp4',16],['icp5',32],['ic11',32],['ic12',64],['ic07',128],['ic13',256],['ic08',256],['ic14',512],['ic09',512],['ic10',1024]];
    const chunks = macFrames.map(([type, size]) => chunk(type, png(size)));
    const toc = chunk('TOC ', Buffer.concat(chunks.map(buffer => buffer.subarray(0, 8))));
    save('assets/icon.icns', chunk('icns', Buffer.concat([toc, ...chunks])));

    for (const size of [16,24,32,48,64,128,256,512]) save(`assets/icons/${size}x${size}.png`, png(size));
    for (const [file, size] of [
      ['assets/icon.png',256], ['assets/tray.png',18], ['assets/tray@2x.png',36],
      ['ui/assets/app-logo.png',256], ['ui/assets/favicon-32.png',32], ['ui/assets/favicon-64.png',64],
      ['ui/assets/apple-touch-icon.png',180],
    ]) save(file, png(size));

    // Confirm that Electron's Windows icon loader accepts the actual generated ICO.
    if (nativeImage.createFromPath(path.join(root, 'assets/icon.ico')).isEmpty()) throw new Error('Generated ICO did not load.');
    console.log(JSON.stringify({ source:'assets/branding/boji-bot.png', sourceSize:width, generated:outputs, icoFrames:sizes }));
    app.quit();
  }).catch(error => {
    console.error(error.stack || error.message);
    app.exit(1);
  });
}

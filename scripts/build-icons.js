'use strict';
// Draws VG Builder's logo files from the shapes below. Run: npm run icons
// (Electron renders the SVGs, so no other tools are needed.)
//   src/assets/icon.ico, icon.png, logo.svg   used by the app and the installer
//   docs/logo/*.svg, *.png                    for the README, web pages, print
// VG Builder.exe itself keeps Electron's icon: changing the exe would make
// Windows Smart App Control block it.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const YELLOW = '#f2c230';
const PALE = '#e9eeec';
const DARK = '#1f2927';

// "Player One": a hard-hatted builder with a D-pad eye and a button eye.
const HAT = 'M56 100A72 72 0 0 1 98 34.5V100H108V28A12 12 0 0 1 120 16H136A12 12 0 0 1 148 28V100H158V34.5A72 72 0 0 1 200 100H220A12 12 0 0 1 220 124H36A12 12 0 0 1 36 100Z';
const FACE = 'M52 138H204V204A34 34 0 0 1 170 238H86A34 34 0 0 1 52 204ZM84 158V174H68V194H84V210H104V194H120V174H104V158ZM140 184A22 22 0 1 0 184 184A22 22 0 1 0 140 184Z';
// For 24 px and below: no slits in the hat, bigger eyes, edges on a 16 px grid.
const HAT_SMALL = 'M112 32V16H144V32H160A48 48 0 0 1 208 80H240V112H16V80H48A48 48 0 0 1 96 32Z';
const FACE_SMALL = 'M48 128H208V200A24 24 0 0 1 184 224H72A24 24 0 0 1 48 200ZM80 144V160H64V176H80V192H96V176H112V160H96V144ZM144 168A24 24 0 1 0 192 168A24 24 0 1 0 144 168Z';

const wrap = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256"><title>VG Builder</title>${body}</svg>\n`;
const mark = (hat, face) => `<path fill="${hat}" d="${HAT}"/><path fill="${face}" fill-rule="evenodd" d="${FACE}"/>`;
const markSmall = (hat, face) => `<path fill="${hat}" d="${HAT_SMALL}"/><path fill="${face}" fill-rule="evenodd" d="${FACE_SMALL}"/>`;
const svgs = {
  symbolOnDark: wrap(mark(YELLOW, PALE)),
  symbolOnLight: wrap(mark('#d9a400', DARK)),
  black: wrap(mark('#000', '#000')),
  white: wrap(mark('#fff', '#fff')),
  tile: wrap(`<rect width="256" height="256" rx="52" fill="${DARK}"/><g transform="translate(29 28) scale(.775)">${mark(YELLOW, PALE)}</g>`),
  tileSmall: wrap(`<rect width="256" height="256" rx="32" fill="${DARK}"/>${markSmall(YELLOW, PALE)}`),
};

// 32-bit BMP entry (the format every Windows version reads at small sizes).
function bmpEntry(size, rgba) {
  const mask = Math.ceil(size / 32) * 4 * size;
  const b = Buffer.alloc(40 + size * size * 4 + mask);
  b.writeUInt32LE(40, 0);
  b.writeInt32LE(size, 4);
  b.writeInt32LE(size * 2, 8);
  b.writeUInt16LE(1, 12);
  b.writeUInt16LE(32, 14);
  b.writeUInt32LE(size * size * 4 + mask, 20);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const s = ((size - 1 - y) * size + x) * 4;
      const d = 40 + (y * size + x) * 4;
      b[d] = rgba[s + 2]; b[d + 1] = rgba[s + 1]; b[d + 2] = rgba[s]; b[d + 3] = rgba[s + 3];
    }
  }
  return b;
}
function ico(entries) {
  const head = Buffer.alloc(6 + entries.length * 16);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  let at = head.length;
  entries.forEach(({ size, data }, i) => {
    const o = 6 + i * 16;
    head[o] = head[o + 1] = size === 256 ? 0 : size;
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(data.length, o + 8);
    head.writeUInt32LE(at, o + 12);
    at += data.length;
  });
  return Buffer.concat([head, ...entries.map((e) => e.data)]);
}

app.setPath('userData', fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'vgb-icons-')));
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false });
  await w.loadURL('about:blank');
  const render = async (svg, size) => {
    const r = await w.webContents.executeJavaScript(`(async () => {
      const img = new Image(${size}, ${size});
      img.src = 'data:image/svg+xml;base64,${Buffer.from(svg.replace('<svg ', `<svg width="${size}" height="${size}" `)).toString('base64')}';
      await img.decode();
      const c = document.createElement('canvas'); c.width = c.height = ${size};
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, ${size}, ${size});
      return { png: c.toDataURL('image/png').split(',')[1], rgba: Array.from(x.getImageData(0, 0, ${size}, ${size}).data) };
    })()`);
    return { png: Buffer.from(r.png, 'base64'), rgba: r.rgba };
  };
  const out = (rel, data) => { fs.mkdirSync(path.dirname(path.join(ROOT, rel)), { recursive: true }); fs.writeFileSync(path.join(ROOT, rel), data); console.log('wrote', rel); };
  const entries = [];
  for (const size of [16, 20, 24, 32, 40, 48, 64, 128, 256]) {
    const r = await render(size <= 24 ? svgs.tileSmall : svgs.tile, size);
    entries.push({ size, data: size === 256 ? r.png : bmpEntry(size, r.rgba) });
  }
  out('src/assets/icon.ico', ico(entries));
  out('src/assets/icon.png', (await render(svgs.tile, 256)).png);
  out('src/assets/logo.svg', svgs.tile);
  out('docs/logo/app-icon.svg', svgs.tile);
  out('docs/logo/app-icon-small.svg', svgs.tileSmall);
  out('docs/logo/app-icon-1024.png', (await render(svgs.tile, 1024)).png);
  out('docs/logo/symbol-on-dark.svg', svgs.symbolOnDark);
  out('docs/logo/symbol-on-light.svg', svgs.symbolOnLight);
  out('docs/logo/symbol-black.svg', svgs.black);
  out('docs/logo/symbol-white.svg', svgs.white);
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });

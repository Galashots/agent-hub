// The desktop client packages artwork only. The existing room owns its server and data.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderIconPng } from './build-icons.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktop = path.join(root, 'desktop');
const icons = path.join(desktop, 'icons');
fs.mkdirSync(icons, { recursive: true });

const png512 = fs.readFileSync(path.join(root, 'src/public/assets/app-icon-512.png'));
fs.writeFileSync(path.join(icons, 'icon.png'), png512);
fs.copyFileSync(path.join(root, 'launcher/agent-hub.ico'), path.join(icons, 'icon.ico'));

// Pack native PNG representations into macOS ICNS: ic07 (128px), ic08 (256px), ic09 (512px).
const icnsEntries = [
  ['ic07', renderIconPng(128)],
  ['ic08', renderIconPng(256)],
  ['ic09', png512],
];
const chunks = icnsEntries.map(([type, data]) => {
  const head = Buffer.alloc(8);
  head.write(type, 0, 'ascii');
  head.writeUInt32BE(8 + data.length, 4);
  return Buffer.concat([head, data]);
});
const totalLength = 8 + chunks.reduce((sum, buf) => sum + buf.length, 0);
const icnsHeader = Buffer.alloc(8);
icnsHeader.write('icns', 0, 'ascii');
icnsHeader.writeUInt32BE(totalLength, 4);
fs.writeFileSync(path.join(icons, 'icon.icns'), Buffer.concat([icnsHeader, ...chunks]));

fs.copyFileSync(path.join(root, 'src/public/favicon.svg'), path.join(desktop, 'welcome/mark.svg'));

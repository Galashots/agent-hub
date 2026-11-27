// The desktop client packages artwork only. The existing room owns its server and data.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const desktop = path.join(root, 'desktop');
const icons = path.join(desktop, 'icons');
fs.mkdirSync(icons, { recursive: true });
const png = fs.readFileSync(path.join(root, 'src/public/assets/app-icon-512.png'));
fs.writeFileSync(path.join(icons, 'icon.png'), png);
fs.copyFileSync(path.join(root, 'launcher/agent-hub.ico'), path.join(icons, 'icon.ico'));
// ICNS ic09 is a 512x512 PNG representation.
const icns = Buffer.alloc(16);
icns.write('icns', 0); icns.writeUInt32BE(16 + png.length, 4);
icns.write('ic09', 8); icns.writeUInt32BE(8 + png.length, 12);
fs.writeFileSync(path.join(icons, 'icon.icns'), Buffer.concat([icns, png]));
fs.copyFileSync(path.join(root, 'src/public/favicon.svg'), path.join(desktop, 'welcome/mark.svg'));

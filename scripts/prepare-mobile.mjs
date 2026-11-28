// The mobile companion packages artwork only; users point it at their private Agent Hub room.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const mobile = path.join(root, 'mobile');
const icons = path.join(mobile, 'icons');

fs.mkdirSync(icons, { recursive: true });
fs.copyFileSync(path.join(root, 'src/public/assets/app-icon-512.png'), path.join(icons, 'icon.png'));
fs.copyFileSync(path.join(root, 'launcher/agent-hub.ico'), path.join(icons, 'icon.ico'));
fs.copyFileSync(path.join(root, 'src/public/favicon.svg'), path.join(mobile, 'welcome/mark.svg'));

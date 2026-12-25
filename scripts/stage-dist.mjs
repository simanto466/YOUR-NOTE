import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

const files = [
  'index.html',
  'styles.css',
  'i18n.js',
  'crypto.js',
  'markdown.js',
  'sketch.js',
  'app.js',
  'sw.js',
  'manifest.webmanifest'
];

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, 'assets'), { recursive: true });

for (const file of files) {
  fs.copyFileSync(path.join(root, file), path.join(dist, file));
}
for (const asset of fs.readdirSync(path.join(root, 'assets'))) {
  fs.copyFileSync(path.join(root, 'assets', asset), path.join(dist, 'assets', asset));
}
console.log('Staged web bundle into ./dist');

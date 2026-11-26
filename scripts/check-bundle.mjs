import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';

const dir = resolve('web/dist/assets');
const MAX_KB = 60;
let jsGz = 0;
let cssGz = 0;

for (const name of readdirSync(dir)) {
  const full = join(dir, name);
  if (!statSync(full).isFile()) continue;
  const gz = gzipSync(readFileSync(full)).length;
  if (name.endsWith('.js')) jsGz += gz;
  else if (name.endsWith('.css')) cssGz += gz;
}

const kb = (jsGz / 1024).toFixed(2);
console.log(`Web bundle gzipped: JS=${kb} KB (budget ${MAX_KB} KB), CSS=${(cssGz / 1024).toFixed(2)} KB`);
if (jsGz > MAX_KB * 1024) {
  console.error(`FAIL: JS bundle ${kb} KB exceeds ${MAX_KB} KB budget`);
  process.exit(1);
}

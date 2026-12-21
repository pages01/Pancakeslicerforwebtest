import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { zipSync } from 'fflate';

const folder = 'Adventurer 5M Suite/';
const files = {};
async function include(name) {
  const data = await readFile(name);
  const executable = name.endsWith('.command') || name.endsWith('.sh');
  const alreadyCompressed = /\.(wasm|gz|webp|drc)$/.test(name);
  files[folder + name] = [data, { level: alreadyCompressed ? 0 : 6, os: 3, attrs: ((executable ? 0o100755 : 0o100644) << 16) >>> 0 }];
}

async function includeTree(dir) {
  for (const entry of await readdir(dir, {withFileTypes:true})) {
    const file = dir + '/' + entry.name;
    if (['dist/downloads','public/wasm'].includes(file)) continue;
    if (entry.isDirectory()) await includeTree(file);
    else if (entry.isFile()) await include(file);
  }
}

for (const dir of ['dist','src','bridge','public','scripts','licenses','.github/workflows']) await includeTree(dir);
for (const name of ['Start Suite.command','.env.example','README.md','.gitignore','package.json','package-lock.json','index.html','tsconfig.json','vite.config.ts']) await include(name);

// Extracted packages are served at the local server root. Use relative asset
// URLs in the web build so a GitHub Pages prefix never leaks into this copy.
await mkdir('dist/downloads',{recursive:true});
await writeFile('dist/downloads/adventurer-5m-suite.zip', zipSync(files));

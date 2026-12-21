import { readFile, writeFile, unlink, access } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';

// Store the large engine as one compressed asset. The worker inflates it only
// when slicing starts, including on static hosts without Content-Encoding rules.
for (const kind of ['orca','pancake']) {
  const dir = 'dist/wasm/' + kind;
  const wasm = dir + '/slicer-mt.wasm';
  try { await access(wasm); }
  catch {
    if (kind === 'orca') throw new Error('Run npm run download:engine before building.');
    continue;
  }
  const bytes = await readFile(wasm);
  await writeFile(wasm + '.gz', gzipSync(bytes, { level: 9 }));
  await unlink(wasm);
}

import { cp, copyFile, readFile, writeFile } from 'node:fs/promises';

const project = new URL('../', import.meta.url);
const output = new URL('dist/', project);
await cp(new URL('public/', project), output, { recursive: true });
await Promise.all([
  copyFile(new URL('catalogue.mjs', project), new URL('catalogue.mjs', output)),
  copyFile(new URL('catalogue-net.mjs', import.meta.url), new URL('catalogue-net.mjs', output)),
]);
const index = new URL('index.html', output);
const html = await readFile(index, 'utf8');
const localMode = 'data-catalogue="local"';
if (!html.includes(localMode)) throw new Error('Missing catalogue mode in the HTML template.');
await writeFile(index, html.replace(localMode, 'data-catalogue="browser"'));

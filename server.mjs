import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { referencedCover, searchWorks, types } from './catalogue.mjs';
import { fetchCover, useSystemNetwork } from './catalogue-net.mjs';

const publicDir = fileURLToPath(new URL('./public/', import.meta.url));
const formats = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.avif': 'image/avif',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.ttf': 'font/ttf', '.otf': 'font/otf',
}));

function reply(res, status, value) {
  if (res.destroyed || res.headersSent) return;
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

function inside(root, file) {
  const rest = relative(root, file);
  return rest && rest !== '..' && !rest.startsWith('..' + sep) && !isAbsolute(rest);
}

async function sendFile(req, res, pathname) {
  let name;
  try { name = decodeURIComponent(pathname); } catch { return reply(res, 400, { error: 'invalid_path' }); }
  const pieces = name.split('/');
  if (/[\\:\u0000]/u.test(name) || pieces.some(piece => piece.startsWith('.'))) return reply(res, 404, { error: 'not_found' });
  const destination = resolve(publicDir, name === '/' ? 'index.html' : '.' + name);
  if (!inside(publicDir, destination)) return reply(res, 404, { error: 'not_found' });
  try {
    const [root, file] = await Promise.all([realpath(publicDir), realpath(destination)]);
    if (!inside(root, file)) return reply(res, 404, { error: 'not_found' });
    const info = await stat(file);
    if (!info.isFile()) return reply(res, 404, { error: 'not_found' });
    res.writeHead(200, {
      'Content-Type': formats.get(extname(file).toLowerCase()) || 'application/octet-stream',
      'Content-Length': info.size, 'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') res.end();
    else await pipeline(createReadStream(file), res);
  } catch (error) {
    reply(res, ['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : 500, { error: 'file_unavailable' });
  }
}

export function createFolioServer() {
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const { method } = req;
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      return reply(res, 405, { error: 'method_not_allowed' });
    }
    let url;
    try { url = new URL(req.url, 'http://localhost'); } catch { return reply(res, 400, { error: 'invalid_url' }); }
    if (url.pathname === '/api/health') return reply(res, 200, { service: 'folio' });
    if (!url.pathname.startsWith('/api/')) return sendFile(req, res, url.pathname);

    const client = new AbortController();
    res.once('close', () => client.abort());
    const signal = AbortSignal.any([client.signal, AbortSignal.timeout(18000)]);
    if (url.pathname === '/api/cover') {
      try {
        const small = url.searchParams.get('size') === 'small';
        const image = url.searchParams.get('image') || await referencedCover(url.searchParams.get('show'), url.searchParams.get('book'), small, signal);
        const cover = await fetchCover(image, signal);
        if (res.destroyed) return;
        if (!cover) return reply(res, 404, { error: 'cover_not_found' });
        res.writeHead(200, {
          'Content-Type': cover.type, 'Content-Length': cover.data.length, 'Cache-Control': 'private, max-age=86400',
        });
        res.end(method === 'HEAD' ? undefined : cover.data);
      } catch { reply(res, 503, { error: 'cover_unavailable' }); }
      return;
    }
    if (url.pathname !== '/api/search') return reply(res, 404, { error: 'not_found' });
    const type = url.searchParams.get('type');
    const query = (url.searchParams.get('q') || '').trim().replace(/\s+/gu, ' ');
    if (!types.has(type) || !query || query.length > 180) return reply(res, 400, { error: 'invalid_search' });
    try { reply(res, 200, await searchWorks(type, query, signal)); }
    catch { reply(res, 503, { error: 'catalogue_unavailable' }); }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4399);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PORT must be between 0 and 65535');
  useSystemNetwork();
  const ipv4 = createFolioServer();
  ipv4.once('error', error => { console.error('本地服务未能启动（' + error.code + '）'); process.exitCode = 1; });
  ipv4.listen(port, '127.0.0.1', () => {
    const bound = ipv4.address().port;
    console.log('年度私选集 · http://localhost:' + bound + '/');
    const ipv6 = createFolioServer();
    ipv6.on('error', error => {
      if (error.code !== 'EADDRNOTAVAIL' && error.code !== 'EAFNOSUPPORT') console.warn('IPv6 监听未启动（' + error.code + '）');
    });
    ipv6.listen({ port: bound, host: '::1', ipv6Only: true });
  });
}

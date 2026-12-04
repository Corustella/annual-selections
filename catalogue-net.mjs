import * as http from 'node:http';
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const identity = 'Folio/1.0 (personal annual selections; http://localhost:4399/)';
const rate = new Map([
  ['api.bgm.tv', 180], ['openlibrary.org', 1050], ['www.wikidata.org', 220],
  ['graphql.anilist.co', 2100], ['api.tvmaze.com', 350],
]);
const nextVisit = new Map();
const blockedUntil = new Map();

// Use the proxy the user has already selected for Windows when Node has no proxy environment.
export function useSystemNetwork() {
  if (typeof http.setGlobalProxyFromEnv !== 'function') return;
  let httpProxy = process.env.http_proxy || process.env.HTTP_PROXY;
  let httpsProxy = process.env.https_proxy || process.env.HTTPS_PROXY;
  if (!httpProxy && !httpsProxy && process.platform === 'win32') {
    const reg = (field) => execFileSync('reg.exe', [
      'query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', field,
    ], { windowsHide: true, timeout: 1500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .match(/REG_(?:DWORD|SZ)\s+([^\r\n]+)/)?.[1]?.trim();
    try {
      if (Number(reg('ProxyEnable')) !== 1) return;
      const value = reg('ProxyServer');
      if (!value) return;
      const schemes = value.includes('=') ? Object.fromEntries(value.split(';').map(pair => pair.split('='))) : { http: value, https: value };
      const address = value => !value ? undefined : value.includes('://') ? value : 'http://' + value;
      httpProxy = address(schemes.http);
      httpsProxy = address(schemes.https) || httpProxy;
    } catch { return; }
  }
  if (httpsProxy || httpProxy) {
    http.setGlobalProxyFromEnv({
      HTTP_PROXY: httpProxy || '', HTTPS_PROXY: httpsProxy || httpProxy || '',
      NO_PROXY: ['localhost', '127.0.0.1', '[::1]', process.env.no_proxy || process.env.NO_PROXY].filter(Boolean).join(','),
    });
  }
}

async function visit(url, signal, options) {
  const interval = rate.get(url.hostname);
  if (interval) {
    for (;;) {
      signal.throwIfAborted();
      if ((blockedUntil.get(url.hostname) || 0) > Date.now()) throw new Error('Catalogue rate limit');
      const wait = (nextVisit.get(url.hostname) || 0) - Date.now();
      if (wait <= 0) break;
      await delay(wait, undefined, { signal });
    }
    nextVisit.set(url.hostname, Date.now() + interval);
  }
  const response = await fetch(url, {
    ...options, redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
    headers: { 'User-Agent': identity, ...options.headers },
  });
  if (response.status === 429 || response.status === 503) {
    const wait = response.headers.get('retry-after');
    const time = wait && /^\d+$/.test(wait) ? Date.now() + Number(wait) * 1000 : Date.parse(wait || '');
    blockedUntil.set(url.hostname, Number.isFinite(time) ? time : Date.now() + 3500);
  }
  return response;
}

async function bytes(response, maximum) {
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maximum) {
    await response.body?.cancel();
    throw new Error('Source response unavailable');
  }
  let length = 0;
  const parts = [];
  for await (const chunk of response.body) {
    length += chunk.byteLength;
    if (length > maximum) throw new Error('Source response too large');
    parts.push(chunk);
  }
  return Buffer.concat(parts, length);
}

export function endpoint(base, params) {
  const url = new URL(base);
  url.search = new URLSearchParams(params);
  return url;
}

export async function json(url, signal, body) {
  const options = { headers: { Accept: 'application/json' } };
  if (body) {
    options.method = 'POST';
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  const result = await visit(new URL(url), signal, options);
  return JSON.parse((await bytes(result, 10 * 1024 * 1024)).toString('utf8'));
}

const imagePaths = new Map([
  ['lain.bgm.tv', /^\/(?:r\/\d+\/)?pic\/cover\//],
  ['s4.anilist.co', /^\/file\/anilistcdn\/media\/(?:anime|manga)\/cover\//],
  ['covers.openlibrary.org', /^\/b\/(?:id\/\d+|olid\/OL\d+[MW])-[SML]\.jpg$/],
  ['upload.wikimedia.org', /^\/wikipedia\/[\w-]+\/(?:thumb\/)?[a-f0-9]\/[a-f0-9]{2}\//],
  ['thumb.wikimedia.org', /^\/wikipedia\/[\w-]+\/thumb\/[a-f0-9]\/[a-f0-9]{2}\//],
  ['static.tvmaze.com', /^\/uploads\/images\/[a-z_]+\/\d+\/\d+\.[a-z]+$/i],
]);

function httpsImage(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return null;
    if (!imagePaths.get(url.hostname)?.test(url.pathname)) return null;
    url.hash = '';
    url.search = url.hostname === 'covers.openlibrary.org' ? '?default=false' : '';
    return url;
  } catch { return null; }
}

export function localCover(value) {
  const url = httpsImage(value);
  return url ? '/api/cover?' + new URLSearchParams({ image: url.href }) : '';
}

function archiveCover(url) {
  if (url.protocol !== 'https:' || url.port || url.username || url.password) return false;
  if (url.hostname !== 'archive.org' && !/^ia\d+\.[a-z0-9-]+\.archive\.org$/.test(url.hostname)) return false;
  return /^\/(?:download|serve)\/(?:[sml]_)?covers_/.test(url.pathname)
    || (url.pathname === '/view_archive.php' && /(?:^|\/)(?:[sml]_)?covers_[\d_]+/.test(url.searchParams.get('archive') || ''));
}

function imageType(data) {
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'image/png';
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  if (['GIF87a', 'GIF89a'].includes(data.toString('ascii', 0, 6))) return 'image/gif';
  if (data.toString('ascii', 4, 8) === 'ftyp' && ['avif','avis'].includes(data.toString('ascii', 8, 12))) return 'image/avif';
  return '';
}

export async function fetchCover(value, signal) {
  let url = httpsImage(value);
  if (!url) return null;
  const library = url.hostname === 'covers.openlibrary.org';
  for (let hop = 0; hop < 5; hop++) {
    const response = await visit(url, signal, { headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.1' } });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) return null;
      const next = new URL(location, url);
      if (!httpsImage(next.href) && !(library && archiveCover(next))) return null;
      url = next;
      continue;
    }
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel();
      return null;
    }
    const data = await bytes(response, 12 * 1024 * 1024);
    const type = imageType(data);
    return type ? { data, type } : null;
  }
  return null;
}

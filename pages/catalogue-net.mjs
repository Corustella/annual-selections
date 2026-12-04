const imageHosts = new Set([
  'lain.bgm.tv', 's4.anilist.co', 'covers.openlibrary.org',
  'upload.wikimedia.org', 'thumb.wikimedia.org', 'static.tvmaze.com',
]);

export function endpoint(base, params) {
  const url = new URL(base);
  url.search = new URLSearchParams(params);
  return url;
}

export async function json(input, signal, body) {
  const url = new URL(input);
  if (url.hostname === 'www.wikidata.org' || url.hostname.endsWith('.wikipedia.org')) {
    url.searchParams.set('origin', '*');
  }
  const init = {
    credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
    headers: { Accept: 'application/json' },
  };
  if (body !== undefined) {
    init.method = 'POST';
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  const response = await fetch(url, init);
  if (!response.ok) throw new Error('Source response unavailable');
  return response.json();
}

export function localCover(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.username || url.password || !imageHosts.has(url.hostname)) return '';
    if (url.hostname === 'covers.openlibrary.org') url.searchParams.set('default', 'false');
    return url.href;
  } catch { return ''; }
}

export async function lookup(type, query, requestSignal) {
  const { searchWorks, referencedCover } = await import('./catalogue.mjs');
  const signal = AbortSignal.any([requestSignal, AbortSignal.timeout(25000)]);
  const data = await searchWorks(type, query, signal);
  const works = await Promise.all(data.works.map(async work => {
    if (!work.cover.startsWith('/api/cover?')) return work;
    const params = new URLSearchParams(work.cover.split('?')[1]);
    try {
      const url = localCover(await referencedCover(params.get('show'), params.get('book'), false, signal));
      return { ...work, cover: url, thumbnail: url };
    } catch {
      signal.throwIfAborted();
      return { ...work, cover: '', thumbnail: '' };
    }
  }));
  return { ...data, works };
}

async function readImage(url, timeout) {
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(timeout) });
  if (!response.ok || !response.headers.get('Content-Type')?.startsWith('image/')) throw new Error('Cover unavailable');
  return response.blob();
}

export async function coverBlob(value) {
  const image = localCover(value);
  if (!image) throw new Error('Unknown catalogue image');
  if (new URL(image).hostname !== 'lain.bgm.tv') {
    try { return await readImage(image, 12000); } catch { /* Some catalogue CDNs only allow image embedding. */ }
  }
  // Only the public cover URL is sent to the image cache. Canvas can read its CORS response.
  return readImage(endpoint('https://wsrv.nl/', {
    url: image, w: 1440, h: 1440, fit: 'inside', we: 1, output: 'webp',
  }), 25000);
}

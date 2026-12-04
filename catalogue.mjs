import { endpoint, json, localCover } from './catalogue-net.mjs';

export const types = new Set(['anime', 'manga', 'novel', 'film']);
const limit = 10;
const unique = values => [...new Set(values.filter(Boolean))];
const year = value => String(value ?? '').match(/^\+?(\d{4})(?:\D|$)/)?.[1] || '';
const key = value => String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase();
const sameLanguage = tags => tags.length && tags.every(tag => tag === tags[0]) ? tags[0] : undefined;

// Han alone does not identify a language. Use a source's native-language context for those names only.
function nativeLanguage(text, context) {
  if (!text) return undefined;
  const kana = /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text);
  const hangul = /\p{Script=Hangul}/u.test(text);
  if (kana && hangul) return undefined;
  if (kana) return 'ja';
  if (hangul) return 'ko';
  return /\p{Script=Han}/u.test(text) ? context : undefined;
}

function languageTag(code) {
  if (!code || ['und', 'mul', 'zxx', 'mis'].includes(code)) return undefined;
  try { return Intl.getCanonicalLocales(code)[0]; } catch { return undefined; }
}

function bookCredit(box, names) {
  for (const name of names) {
    const value = box?.find(row => row.key === name)?.value;
    const pieces = (Array.isArray(value) ? value : [value]).map(entry => typeof entry === 'string' ? entry : entry?.v);
    const people = unique(pieces.map(person => typeof person === 'string' ? person.trim() : ''));
    if (people.length) return people.join('、');
  }
  return '';
}

async function bangumi(type, query, signal) {
  const animation = type === 'anime';
  const subject = animation ? 2 : 1;
  const payload = await json(endpoint('https://api.bgm.tv/v0/search/subjects', { limit: 20 }), signal, {
    keyword: query, sort: 'match', filter: { type: [subject] },
  });
  const works = [];
  for (const item of payload.data) {
    if (item.type !== subject || !Number.isInteger(item.id) || !item.name) continue;
    if (!animation && item.platform !== '漫画' && !item.meta_tags?.includes('漫画')) continue;
    let creator = bookCredit(item.infobox, animation ? ['导演', '监督', '監督', '总导演'] : ['作者']);
    if (!animation && !creator) {
      creator = unique([bookCredit(item.infobox, ['原作', '脚本']), bookCredit(item.infobox, ['作画', '漫画'])]).join('、');
    }
    const firstYear = [year(item.date)];
    if (!animation) firstYear.push(year(bookCredit(item.infobox, ['开始', '开始日', '連載開始日'])));
    const country = bookCredit(item.infobox, ['国家/地区', '地区', '国家', '製作国']);
    const regions = [...(item.meta_tags || []), ...country.split(/[、,，/／]/u)];
    const language = sameLanguage(regions.map(region => ({
      日本: 'ja', 韩国: 'ko', 韓國: 'ko', 中国: 'zh', 中国大陆: 'zh', 香港: 'zh', 台湾: 'zh', 中国香港: 'zh', 中国台湾: 'zh',
    })[region.trim()]).filter(Boolean));
    works.push({
      sourceId: 'bgm-' + item.id, title: item.name, localTitle: item.name_cn === item.name ? '' : item.name_cn || '',
      titleLang: nativeLanguage(item.name, language),
      creatorLang: sameLanguage(creator.split('、').map(name => nativeLanguage(name, language))),
      creator, year: firstYear.filter(Boolean).sort()[0] || '', source: 'Bangumi', sourceUrl: 'https://bgm.tv/subject/' + item.id,
      cover: localCover(item.images?.large || item.images?.medium || item.images?.common),
      thumbnail: localCover(item.images?.small || item.images?.common || item.images?.medium),
    });
  }
  const exact = work => [work.title, work.localTitle].some(name => key(name) === key(query));
  works.sort((a, b) => Number(exact(b)) - Number(exact(a)));
  return { works };
}

const mediaQuery = `query($title: String!, $kind: MediaType!) {
  Page(page: 1, perPage: 12) {
    media(search: $title, type: $kind, isAdult: false, sort: SEARCH_MATCH) {
      id format countryOfOrigin title { native romaji english } startDate { year } coverImage { medium large extraLarge }
      staff(perPage: 16, sort: RELEVANCE) { edges { role node { languageV2 name { native full } } } }
    }
  }
}`;

async function anilist(type, query, signal) {
  const anime = type === 'anime';
  const data = await json('https://graphql.anilist.co', signal, {
    query: mediaQuery, variables: { title: query, kind: anime ? 'ANIME' : 'MANGA' },
  });
  const works = [];
  const rows = data.data.Page.media;
  const exact = media => Object.values(media.title).some(name => key(name) === key(query));
  rows.sort((a, b) => Number(exact(b)) - Number(exact(a)));
  for (const media of rows) {
    if (!anime && !['MANGA', 'ONE_SHOT'].includes(media.format)) continue;
    const title = media.title.native || media.title.romaji || media.title.english;
    if (!title || !Number.isInteger(media.id)) continue;
    const roles = anime ? /^(?:chief |series )?director$/i : /^(?:story(?: & art)?|art|story and art)$/i;
    const people = (media.staff?.edges || []).filter(person => roles.test(person.role?.trim()));
    const origin = { JP: 'ja', KR: 'ko', CN: 'zh', TW: 'zh', HK: 'zh' }[media.countryOfOrigin];
    works.push({
      sourceId: 'al-' + media.id, title, localTitle: media.title.english === title ? '' : media.title.english || '',
      titleLang: nativeLanguage(media.title.native, origin),
      creatorLang: sameLanguage(people.map(({ node }) => nativeLanguage(node.name.native,
        node.languageV2 ? { Japanese: 'ja', Korean: 'ko', Chinese: 'zh', Mandarin: 'zh' }[node.languageV2] : origin))),
      creator: unique(people.map(person => person.node.name.native || person.node.name.full)).join('、'),
      year: year(media.startDate?.year), source: 'AniList', sourceUrl: 'https://anilist.co/' + type + '/' + media.id,
      cover: localCover(media.coverImage?.extraLarge || media.coverImage?.large),
      thumbnail: localCover(media.coverImage?.medium || media.coverImage?.large),
    });
  }
  return { works };
}

async function library(_type, query, signal) {
  const data = await json(endpoint('https://openlibrary.org/search.json', {
    q: query, fields: 'key,title,author_name,first_publish_year,cover_i,subject', limit: 16,
  }), signal);
  const works = [];
  for (const book of data.docs) {
    const id = book.key?.match(/^(?:\/works\/)?(OL\d+W)$/)?.[1];
    if (!id || !book.title || /graphic novel|漫[画畫]版/i.test(book.title)) continue;
    const fiction = (book.subject || []).some(tag =>
      /\b(?:fiction|novels?|novelas?|romans?|fantasy|belletristik)\b|小说|小說|小説/i.test(tag)
      && !/non[- ]?fiction|graphic novels?|criticism/i.test(tag));
    if (!fiction) continue;
    const picture = Number.isSafeInteger(book.cover_i) && book.cover_i > 0 ? 'https://covers.openlibrary.org/b/id/' + book.cover_i : '';
    works.push({
      sourceId: 'ol-' + id, title: book.title, localTitle: '', creator: (book.author_name || []).join('、'),
      year: year(book.first_publish_year), source: 'Open Library', sourceUrl: 'https://openlibrary.org/works/' + id,
      cover: picture ? localCover(picture + '-L.jpg') : '', thumbnail: picture ? localCover(picture + '-M.jpg') : '',
    });
  }
  return { works };
}

const classes = {
  novel: ['Q8261', 'Q1667921', 'Q747381', 'Q49084'],
  film: ['Q11424', 'Q24869', 'Q24862', 'Q506240', 'Q5398426', 'Q1259759', 'Q15416', 'Q29168811', 'Q202866', 'Q20650540'],
};
const zh = ['zh-hans', 'zh-cn', 'zh', 'zh-hant', 'zh-tw'];
const locales = [...zh, 'en', 'ja', 'ko', 'fr', 'de', 'it', 'es', 'ru', 'mul'];
const usefulWikis = ['en', 'zh', 'ja'];
const wd = 'https://www.wikidata.org/w/api.php';

function claims(entity, property) {
  const rows = (entity.claims?.[property] || []).filter(row => row.rank !== 'deprecated');
  const preferred = rows.filter(row => row.rank === 'preferred');
  return (preferred.length ? preferred : rows).map(row => row.mainsnak?.datavalue?.value).filter(value => value != null);
}

function label(entity, languages = locales) {
  for (const language of languages) {
    const chosen = entity?.labels?.[language];
    if (chosen?.value) return { text: chosen.value, language: chosen.language || language };
  }
  return null;
}

async function wikiCall(base, params, signal) {
  const result = await json(endpoint(base, { format: 'json', formatversion: 2, ...params }), signal);
  if (result.error || result.errors) throw new Error('Catalogue query unavailable');
  return result;
}

async function entities(ids, props, signal, allLabels = false) {
  if (!ids.length) return {};
  const result = await wikiCall(wd, {
    action: 'wbgetentities', ids: ids.join('|'), props, ...(allLabels ? {} : { languages: locales.join('|') }),
    sitefilter: usefulWikis.map(lang => lang + 'wiki').join('|'),
  }, signal);
  return result.entities;
}

function isFiction(item) {
  const forms = [...claims(item, 'P31'), ...claims(item, 'P7937')].map(form => form.id);
  if (forms.some(id => classes.novel.includes(id))) return true;
  return Object.values(item.descriptions || {}).some(({ value }) =>
    /\b(?:novel|novella|short story|roman|romanzo)\b|小[说説說]/i.test(value)
    && !/graphic novel|light novel adaptation/i.test(value));
}

function titleInOriginal(item, languageEntities, languageIds) {
  const titles = claims(item, 'P1476');
  const langs = unique(languageIds.flatMap(id => claims(languageEntities[id] || {}, 'P218')));
  for (const language of langs) {
    const raw = titles.find(title => title.language === language || title.language?.startsWith(language + '-'));
    if (raw?.text) return raw;
  }
  return titles.find(title => title?.text) || claims(item, 'P1705').find(title => title?.text)
    || label(item, [...langs, 'en', ...locales]);
}

async function wikiCovers(lang, pages, signal) {
  const data = await wikiCall('https://' + lang + '.wikipedia.org/w/api.php', {
    action: 'query', titles: pages.map(page => page.name).join('|'),
    prop: 'pageimages', piprop: 'thumbnail|original', pithumbsize: 250, pilicense: 'any', redirects: '1', converttitles: '1',
  }, signal);
  const redirects = new Map(['normalized', 'converted', 'redirects'].flatMap(kind =>
    (data.query?.[kind] || []).map(item => [item.from, item.to])));
  const images = new Map((data.query?.pages || []).map(page => [page.title, page]));
  return pages.map(({ id, name }) => {
    for (let step = 0; step < 4 && redirects.has(name); step++) name = redirects.get(name);
    const page = images.get(name);
    const image = page?.thumbnail;
    if (!image || image.height <= image.width || image.width < 80) return [id, {}];
    const original = page.original;
    const raster = original && /\.(?:jpe?g|png|webp|gif|avif)(?:\?|$)/i.test(original.source);
    const display = raster && original.width * original.height <= 10000000 ? original.source
      : image.source.replace(/\/\d+px-/u, '/960px-');
    return [id, { cover: localCover(display), thumbnail: localCover(image.source) }];
  });
}

async function wikidata(type, query, signal) {
  const term = query.replace(/["\\|\r\n]/g, ' ').trim();
  if (!term) return { works: [] };
  const rules = classes[type].map(id => 'P31=' + id);
  if (type === 'novel') rules.push('P31=Q7725634', 'P7937=Q8261');
  const filter = rules.join('|');
  const search = await wikiCall(wd, {
    action: 'query', generator: 'search', gsrnamespace: 0, gsrlimit: 9, gsrprop: '',
    gsrsearch: 'inlabel:"' + term + '" haswbstatement:' + filter,
  }, signal);
  const ids = (search.query?.pages || []).sort((a, b) => a.index - b.index).map(hit => hit.title)
    .filter(id => /^Q\d+$/.test(id));
  if (!ids.length) return { works: [] };

  const records = await entities(ids, 'claims|labels|descriptions|sitelinks', signal, true);
  const people = new Map();
  const languages = new Map();
  const pages = new Map();
  for (const id of ids) {
    const item = records[id];
    if (!item || (type === 'novel' && !isFiction(item))) continue;
    people.set(id, unique(claims(item, type === 'film' ? 'P57' : 'P50').map(row => row.id).filter(person => /^Q\d+$/.test(person))));
    if (claims(item, 'P1476').length !== 1) {
      const ids = claims(item, type === 'film' ? 'P364' : 'P407').map(row => row.id).filter(id => /^Q\d+$/.test(id));
      languages.set(id, unique(ids));
    }
    const lang = usefulWikis.find(lang => item.sitelinks?.[lang + 'wiki']?.title);
    if (lang) {
      if (!pages.has(lang)) pages.set(lang, []);
      pages.get(lang).push({ id, name: item.sitelinks[lang + 'wiki'].title });
    }
  }

  // A missing translation or poster should not discard otherwise complete catalogue records.
  const [credits, scripts, ...pictures] = await Promise.allSettled([
    entities(unique([...people.values()].flat()), 'labels', signal),
    entities(unique([...languages.values()].flat()), 'claims', signal),
    ...[...pages].map(([lang, titles]) => wikiCovers(lang, titles, signal)),
  ]);
  signal.throwIfAborted();
  const names = credits.status === 'fulfilled' ? credits.value : {};
  const originals = scripts.status === 'fulfilled' ? scripts.value : {};
  const images = new Map(pictures.flatMap(result => result.status === 'fulfilled' ? result.value : []));
  const works = [];
  for (const id of people.keys()) {
    const item = records[id];
    if (!item) continue;
    const title = titleInOriginal(item, originals, languages.get(id) || []);
    if (!title?.text) continue;
    const local = label(item, zh)?.text || '';
    const authors = (people.get(id) || []).map(person => label(names[person])).filter(Boolean);
    const dates = [...claims(item, 'P577'), ...claims(item, 'P580')];
    const firstYear = dates.filter(date => date.precision >= 9).map(date => year(date.time)).filter(Boolean).sort()[0];
    let { cover = '', thumbnail = '' } = images.get(id) || {};
    if (!cover) {
      const show = claims(item, 'P8600').find(value => /^\d{1,9}$/.test(value));
      const book = claims(item, 'P648').find(value => /^OL\d+[WM]$/.test(value));
      if (type === 'film' && show) cover = '/api/cover?show=' + show;
      if (type === 'novel' && book) cover = '/api/cover?book=' + book;
      if (cover) thumbnail = cover + '&size=small';
    }
    works.push({
      sourceId: 'wd-' + id, title: title.text, localTitle: local === title.text ? '' : local,
      titleLang: title.language, creatorLang: sameLanguage(authors.map(author => author.language)),
      creator: authors.map(author => author.text).join('、'),
      year: firstYear || '', source: 'Wikidata', sourceUrl: 'https://www.wikidata.org/wiki/' + id,
      cover, thumbnail,
    });
  }
  return { works, partial: credits.status === 'rejected' || pictures.some(result => result.status === 'rejected') };
}

export async function referencedCover(show, book, small, signal) {
  if (show && /^\d{1,9}$/.test(show)) {
    const item = await json('https://api.tvmaze.com/shows/' + show, signal);
    return (small && item.image?.medium) || item.image?.original || item.image?.medium || '';
  }
  if (book && /^OL\d{1,12}[WM]$/.test(book)) {
    const shelf = book.endsWith('W') ? 'works' : 'books';
    const item = await json('https://openlibrary.org/' + shelf + '/' + book + '.json', signal);
    const id = item.covers?.find(cover => Number.isSafeInteger(cover) && cover > 0);
    if (id) return 'https://covers.openlibrary.org/b/id/' + id + (small ? '-M.jpg' : '-L.jpg');
  }
  return '';
}

async function television(_type, query, signal) {
  const data = await json(endpoint('https://api.tvmaze.com/search/shows', { q: query }), signal);
  const works = data.map(hit => hit.show).filter(show => show?.name && Number.isInteger(show.id)).slice(0, limit)
    .map(show => ({
      sourceId: 'tv-' + show.id, title: show.name, localTitle: '', creator: '', year: year(show.premiered),
      source: 'TVmaze', sourceUrl: 'https://www.tvmaze.com/shows/' + show.id,
      cover: localCover(show.image?.original || show.image?.medium),
      thumbnail: localCover(show.image?.medium || show.image?.original),
    }));
  if (works.length) {
    const id = works[0].sourceId.slice(3);
    try {
      const crew = await json('https://api.tvmaze.com/shows/' + id + '/crew', signal);
      works[0].creator = unique(crew.filter(row => /^(?:series )?director$/i.test(row.type))
        .map(row => row.person?.name)).join('、');
    } catch { signal.throwIfAborted(); }
  }
  return { works };
}

const searches = new Map();

export async function searchWorks(type, query, signal) {
  const term = key(query);
  const cacheKey = type + '\n' + term;
  const saved = searches.get(cacheKey);
  if (saved?.until > Date.now()) return saved.data;
  let providers;
  if (type === 'film') providers = [wikidata, television];
  else if (type === 'novel') providers = [wikidata, library];
  else providers = [bangumi, anilist];

  let data;
  let failed = false;
  for (const provider of providers) {
    try {
      data = await provider(type, query, signal);
      if (data.works.length) break;
    } catch {
      signal.throwIfAborted();
      failed = true;
    }
  }
  if (!data) throw new Error('No catalogue responded');
  const response = { works: data.works.slice(0, limit) };
  for (const work of response.works) {
    work.titleLang = languageTag(work.titleLang) || nativeLanguage(work.title);
    work.creatorLang = languageTag(work.creatorLang) || sameLanguage(work.creator.split('、').map(name => nativeLanguage(name)));
    if (!work.titleLang) delete work.titleLang;
    if (!work.creatorLang) delete work.creatorLang;
  }
  if (data.partial || failed) response.partial = true;
  if (searches.size >= 96) searches.delete(searches.keys().next().value);
  searches.set(cacheKey, { data: response, until: Date.now() + (response.partial ? 20000 : 600000) });
  return response;
}

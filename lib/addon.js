// reel: a Stremio / Nuvio addon that streams public domain video from the Internet Archive.
// No dependencies: uses the global fetch available in Node 18+.

const IA = 'https://archive.org';
const PAGE = 50;
const PREFIX = 'ia:';

// Each catalog maps to an Internet Archive collection.
const CATALOGS = [
  { id: 'reel-feature', name: 'Feature Films', type: 'movie', query: 'collection:(feature_films)' },
  { id: 'reel-noir', name: 'Film Noir', type: 'movie', query: 'collection:(Film_Noir)' },
  { id: 'reel-scifi', name: 'Sci-Fi & Horror', type: 'movie', query: 'collection:(SciFi_Horror)' },
  { id: 'reel-silent', name: 'Silent Films', type: 'movie', query: 'collection:(silent_films)' },
  { id: 'reel-cartoons', name: 'Classic Cartoons', type: 'movie', query: 'collection:(animationandcartoons)' },
  { id: 'reel-tv', name: 'Classic TV', type: 'series', query: 'collection:(classic_tv)' },
];

const SORTS = ['Most viewed', 'Newest added', 'Oldest year', 'A to Z'];
const SORT_PARAM = {
  'Most viewed': 'downloads desc',
  'Newest added': 'addeddate desc',
  'Oldest year': 'year asc',
  'A to Z': 'titleSorter asc',
};

const manifest = {
  id: 'org.reel.internetarchive',
  version: '1.3.1',
  name: 'reel · Internet Archive',
  description: 'Public domain films, cartoons and classic TV streamed directly from archive.org.',
  logo: `${IA}/images/glogo.png`,
  // Declared per resource: some clients (Nuvio) read these instead of the top-level fields.
  resources: [
    'catalog',
    { name: 'meta', types: ['movie', 'series'], idPrefixes: [PREFIX] },
    { name: 'stream', types: ['movie', 'series'], idPrefixes: [PREFIX, 'tt'] },
    { name: 'subtitles', types: ['movie', 'series'], idPrefixes: [PREFIX, 'tt'] },
  ],
  types: ['movie', 'series'],
  idPrefixes: [PREFIX, 'tt'],
  catalogs: CATALOGS.map((c) => ({
    type: c.type,
    id: c.id,
    name: c.name,
    extra: [
      { name: 'search', isRequired: false },
      { name: 'skip', isRequired: false },
      { name: 'genre', isRequired: false, options: SORTS },
    ],
  })),
  behaviorHints: { configurable: false },
};

async function getJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'reel-stremio-addon/1.0' } });
  if (!res.ok) throw new Error(`archive.org ${res.status} for ${url}`);
  return res.json();
}

function first(v) {
  return Array.isArray(v) ? v[0] : v;
}

function cleanText(v) {
  const s = Array.isArray(v) ? v.join('\n') : (v || '');
  return String(s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function poster(id) {
  return `${IA}/services/img/${encodeURIComponent(id)}`;
}

function toPreview(doc, type) {
  return {
    id: PREFIX + doc.identifier,
    type,
    name: first(doc.title) || doc.identifier,
    poster: poster(doc.identifier),
    posterShape: 'poster',
    releaseInfo: doc.year ? String(first(doc.year)) : undefined,
    description: cleanText(doc.description).slice(0, 300) || undefined,
  };
}

async function catalog(type, id, extra = {}) {
  const cat = CATALOGS.find((c) => c.id === id && c.type === type);
  if (!cat) return { metas: [] };

  let q = `${cat.query} AND mediatype:(movies)`;
  if (extra.search) {
    const term = String(extra.search).replace(/[^\p{L}\p{N}\s'-]/gu, ' ').trim();
    if (term) q += ` AND (title:(${term}) OR description:(${term}))`;
  }
  const skip = parseInt(extra.skip || '0', 10) || 0;
  const page = Math.floor(skip / PAGE) + 1;
  const sort = SORT_PARAM[extra.genre] || SORT_PARAM['Most viewed'];

  const params = new URLSearchParams();
  params.set('q', q);
  ['identifier', 'title', 'year', 'description'].forEach((f) => params.append('fl[]', f));
  params.append('sort[]', sort);
  params.set('rows', String(PAGE));
  params.set('page', String(page));
  params.set('output', 'json');

  const data = await getJson(`${IA}/advancedsearch.php?${params}`);
  const docs = (data.response && data.response.docs) || [];
  return { metas: docs.map((d) => toPreview(d, type)) };
}

// Video formats that play well on TVs, best first.
const PLAYABLE = [
  { test: (f) => /h\.264 hd/i.test(f.format || ''), label: 'HD' },
  { test: (f) => /^h\.264$/i.test(f.format || ''), label: 'H.264' },
  { test: (f) => /mpeg4/i.test(f.format || '') || /\.mp4$/i.test(f.name), label: 'MP4' },
  { test: (f) => /\.webm$/i.test(f.name), label: 'WebM' },
  { test: (f) => /ogg video/i.test(f.format || '') || /\.ogv$/i.test(f.name), label: 'Ogg' },
];

// Archive derivatives share a base name: "x.mp4", "x_512kb.mp4", "x.ia.mp4", "x.ogv".
function baseName(name) {
  return name.replace(/\.[^.]+$/, '').replace(/\.ia$/i, '').replace(/_512kb$/i, '');
}

function rankFile(f) {
  const i = PLAYABLE.findIndex((p) => p.test(f));
  return i === -1 ? null : { ...f, rank: i, label: PLAYABLE[i].label };
}

function fmtSize(bytes) {
  const n = Number(bytes);
  if (!n) return '';
  return n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;
}

function fmtRuntime(len) {
  if (!len) return undefined;
  const s = String(len).includes(':')
    ? String(len).split(':').reduce((acc, v) => acc * 60 + Number(v), 0)
    : Number(len);
  if (!s) return undefined;
  const h = Math.floor(s / 3600);
  const m = Math.round((s % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m} min`;
}

async function loadItem(rawId) {
  const ident = rawId.slice(PREFIX.length);
  const data = await getJson(`${IA}/metadata/${encodeURIComponent(ident)}`);
  if (!data || !data.metadata) throw new Error('not found');
  return { ident, data };
}

// Group playable files into episodes: one entry per video, best format kept as the representative.
function episodesOf(data) {
  const byBase = new Map();
  for (const f of (data.files || []).filter((x) => x.source !== 'metadata').map(rankFile).filter(Boolean)) {
    const base = baseName(f.name);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(f);
  }
  const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
  const bases = [...byBase.keys()].sort(collator.compare);
  return bases.map((base, i) => {
    const se = base.match(/S(\d{1,2})\s*E(\d{1,3})/i) || base.match(/(\d{1,2})x(\d{1,3})/);
    const title = base.split('/').pop()
      .replace(/^.*?S\d{1,2}\s*E\d{1,3}\s*[-.:)]?\s*/i, '')
      .replace(/^[(\[]|[)\]]$/g, '')
      .replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
    return {
      n: i,
      base,
      season: se ? Number(se[1]) : 1,
      episode: se ? Number(se[2]) : i + 1,
      title: title || base,
      files: byBase.get(base).sort((a, b) => a.rank - b.rank || Number(b.size || 0) - Number(a.size || 0)),
    };
  });
}

async function meta(type, id) {
  if (!id.startsWith(PREFIX)) return { meta: null };
  const { ident, data } = await loadItem(id);
  const m = data.metadata;
  const files = (data.files || []).map(rankFile).filter(Boolean);
  const main = files.sort((a, b) => Number(b.size || 0) - Number(a.size || 0))[0];
  const subjects = [].concat(m.subject || []).flatMap((s) => String(s).split(';')).map((s) => s.trim()).filter(Boolean);

  const videos = type === 'series'
    ? episodesOf(data).slice(0, 400).map((e) => ({
      id: `${id}:${e.n}`,
      title: e.title,
      season: e.season,
      episode: e.episode,
      thumbnail: poster(ident),
      released: new Date(Date.UTC(1950, 0, 1)).toISOString(),
    }))
    : undefined;

  return {
    meta: {
      id,
      type,
      videos,
      name: first(m.title) || ident,
      poster: poster(ident),
      background: poster(ident),
      posterShape: 'poster',
      description: cleanText(m.description) || undefined,
      releaseInfo: m.year ? String(first(m.year)) : (m.date ? String(first(m.date)).slice(0, 4) : undefined),
      runtime: fmtRuntime(main && main.length),
      genres: subjects.slice(0, 5),
      director: m.director ? [].concat(m.director) : undefined,
      website: `${IA}/details/${ident}`,
      links: [{ name: 'Open on archive.org', category: 'Source', url: `${IA}/details/${ident}` }],
    },
  };
}

// Clients that re-map items to IMDb ids (Nuvio does) ask for tt... ids:
//   movies:  tt0016220          series: tt0058805:1:5 (season 1, episode 5)
// Find the Archive item by its urn:imdb tag, else by title and year from Cinemeta.
const MOVIE_COLLECTIONS = CATALOGS.filter((c) => c.type === 'movie').map((c) => c.query.match(/\(([^)]+)\)/)[1]);
const SERIES_COLLECTIONS = CATALOGS.filter((c) => c.type === 'series').map((c) => c.query.match(/\(([^)]+)\)/)[1]);

async function searchOne(q) {
  const params = new URLSearchParams();
  params.set('q', q);
  ['identifier', 'title', 'year'].forEach((f) => params.append('fl[]', f));
  params.append('sort[]', 'downloads desc');
  params.set('rows', '10');
  params.set('output', 'json');
  const data = await getJson(`${IA}/advancedsearch.php?${params}`);
  return (data.response && data.response.docs) || [];
}

const norm = (t) => String(first(t) || '').toLowerCase()
  .replace(/^(the|a|an)\s+|,\s*(the|a|an)$/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

async function cinemeta(type, tt) {
  try {
    const data = await getJson(`https://v3-cinemeta.strem.io/meta/${type}/${tt}.json`);
    const m = data && data.meta;
    if (!m || !m.name) return null;
    const year = parseInt(String(m.releaseInfo || m.year || '').slice(0, 4), 10) || null;
    return { name: m.name, year };
  } catch (e) {
    return null;
  }
}

async function findIaItem(type, tt) {
  const collections = type === 'series' ? SERIES_COLLECTIONS : MOVIE_COLLECTIONS;
  const inCollections = `collection:(${collections.join(' OR ')})`;

  const byImdb = await searchOne(`external-identifier:("urn:imdb:${tt}") AND mediatype:(movies)`);
  if (byImdb.length) return PREFIX + byImdb[0].identifier;

  const info = await cinemeta(type, tt);
  if (!info) return null;
  const phrase = info.name.replace(/["\\]/g, ' ').trim();
  let q = `title:("${phrase}") AND mediatype:(movies) AND ${inCollections}`;
  if (type === 'movie' && info.year) q += ` AND year:[${info.year - 1} TO ${info.year + 1}]`;
  // Prefer an exact title match; allow extras like a year or "(1945)" but not other words.
  const want = norm(info.name);
  const bare = (t) => norm(t).replace(/\b(1[89]|20)\d\d\b/g, ' ').replace(/\s+/g, ' ').trim();
  const docs = await searchOne(q);
  const hit = docs.find((d) => norm(d.title) === want) || docs.find((d) => bare(d.title) === want);
  return hit ? PREFIX + hit.identifier : null;
}

async function stream(type, id) {
  const ttMatch = id.match(/^(tt\d+)(?::(\d+):(\d+))?$/);
  if (ttMatch) {
    const [, tt, season, episode] = ttMatch;
    const iaId = await findIaItem(season ? 'series' : type, tt);
    if (!iaId) return { streams: [] };
    if (!season) return stream(type, iaId);
    const { data } = await loadItem(iaId);
    const eps = episodesOf(data);
    const ep = eps.find((e) => e.season === Number(season) && e.episode === Number(episode));
    return ep ? stream('series', `${iaId}:${ep.n}`) : { streams: [] };
  }
  if (!id.startsWith(PREFIX)) return { streams: [] };
  // Episode ids look like ia:<identifier>:<n>; archive identifiers never contain ':'.
  const rest = id.slice(PREFIX.length);
  const cut = rest.indexOf(':');
  const itemId = cut === -1 ? id : PREFIX + rest.slice(0, cut);
  const epIndex = cut === -1 ? undefined : rest.slice(cut + 1);
  const { ident, data } = await loadItem(epIndex === undefined ? id : itemId);

  if (epIndex !== undefined) {
    const ep = episodesOf(data)[Number(epIndex)];
    if (!ep) return { streams: [] };
    return {
      streams: ep.files.map((f) => ({
        url: `${IA}/download/${encodeURIComponent(ident)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
        name: `reel\n${f.label}`,
        description: [ep.title, f.format, fmtSize(f.size)].filter(Boolean).join(' · '),
        behaviorHints: { notWebReady: f.label === 'Ogg', bingeGroup: `reel-${ident}-${f.label}` },
      })),
    };
  }

  const files = (data.files || [])
    .filter((f) => f.source !== 'metadata')
    .map(rankFile)
    .filter(Boolean)
    .sort((a, b) => a.rank - b.rank || Number(b.size || 0) - Number(a.size || 0));

  const multiVideo = new Set(files.map((f) => baseName(f.name))).size > 1;

  const streams = files.slice(0, 12).map((f) => ({
    url: `${IA}/download/${encodeURIComponent(ident)}/${f.name.split('/').map(encodeURIComponent).join('/')}`,
    name: `reel\n${f.label}`,
    description: [multiVideo ? f.name : null, f.format, fmtSize(f.size)].filter(Boolean).join(' · '),
    behaviorHints: { notWebReady: f.label === 'Ogg', bingeGroup: `reel-${f.label}` },
  }));
  return { streams };
}

// ---------- Subtitles ----------
// Archive items often carry .srt / .vtt files. We list them and serve them back as
// WebVTT through /sub/... so TVs get one predictable format with CORS headers.

const LANGS = {
  eng: ['en', 'eng', 'english'], spa: ['es', 'spa', 'spanish', 'espanol', 'castellano'],
  fre: ['fr', 'fre', 'fra', 'french', 'francais'], ger: ['de', 'ger', 'deu', 'german', 'deutsch'],
  ita: ['it', 'ita', 'italian', 'italiano'], por: ['pt', 'por', 'portuguese', 'portugues', 'ptbr', 'brazilian'],
  dut: ['nl', 'dut', 'nld', 'dutch'], rus: ['ru', 'rus', 'russian'], jpn: ['ja', 'jpn', 'japanese'],
  kor: ['ko', 'kor', 'korean'], chi: ['zh', 'chi', 'zho', 'chinese'], pol: ['pl', 'pol', 'polish'],
  swe: ['sv', 'swe', 'swedish'], gre: ['el', 'gre', 'ell', 'greek'], tur: ['tr', 'tur', 'turkish'],
  ara: ['ar', 'ara', 'arabic'], heb: ['he', 'heb', 'hebrew'], hun: ['hu', 'hun', 'hungarian'],
  cze: ['cs', 'cze', 'ces', 'czech'], fin: ['fi', 'fin', 'finnish'], dan: ['da', 'dan', 'danish'],
  nor: ['no', 'nor', 'norwegian'], rum: ['ro', 'rum', 'ron', 'romanian'],
};
const LANG_BY_TOKEN = Object.fromEntries(Object.entries(LANGS).flatMap(([code, toks]) => toks.map((t) => [t, code])));
const ITEM_LANG = { english: 'eng', eng: 'eng', en: 'eng', spanish: 'spa', french: 'fre', german: 'ger', italian: 'ita', portuguese: 'por', japanese: 'jpn', russian: 'rus' };

function subtitleLang(fileName, itemLang) {
  const stem = fileName.split('/').pop().replace(/\.(srt|vtt)$/i, '').toLowerCase();
  const tokens = stem.split(/[^a-z]+/).filter(Boolean).reverse(); // language tags usually sit at the end
  for (const t of tokens) if (LANG_BY_TOKEN[t]) return LANG_BY_TOKEN[t];
  return ITEM_LANG[String(first(itemLang) || '').toLowerCase()] || 'eng';
}

const isSubtitleFile = (f) => /\.(srt|vtt)$/i.test(f.name);
// The Archive generates automatic speech-recognition captions as "<name>.asr.srt" (English).
const isAutoCaption = (f) => /\.asr\.(srt|vtt)$/i.test(f.name);

const b64url = (str) => Buffer.from(str, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (str) => Buffer.from(str.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');

// Turn any id reel answers for (ia:x, ia:x:n, tt..., tt...:s:e) into an Archive item and,
// for episodes, the episode's base file name.
async function resolveTarget(type, id) {
  const tt = id.match(/^(tt\d+)(?::(\d+):(\d+))?$/);
  if (tt) {
    const [, imdb, season, episode] = tt;
    const iaId = await findIaItem(season ? 'series' : type, imdb);
    if (!iaId) return null;
    const { ident, data } = await loadItem(iaId);
    if (!season) return { ident, data, base: null };
    const ep = episodesOf(data).find((e) => e.season === Number(season) && e.episode === Number(episode));
    return ep ? { ident, data, base: ep.base } : null;
  }
  if (!id.startsWith(PREFIX)) return null;
  const rest = id.slice(PREFIX.length);
  const cut = rest.indexOf(':');
  const { ident, data } = await loadItem(PREFIX + (cut === -1 ? rest : rest.slice(0, cut)));
  if (cut === -1) return { ident, data, base: null };
  const ep = episodesOf(data)[Number(rest.slice(cut + 1))];
  return ep ? { ident, data, base: ep.base } : null;
}

async function subtitles(type, id, origin) {
  const target = await resolveTarget(type, id);
  if (!target) return { subtitles: [] };
  const { ident, data, base } = target;
  const candidates = (data.files || []).filter(isSubtitleFile)
    .filter((f) => {
      if (!base) return true;
      // An episode's subtitles share its base name, maybe with a language tag: "Ep 1.srt", "Ep 1.en.srt", "Ep 1_eng.srt".
      const stem = f.name.replace(/(\.asr)?\.(srt|vtt)$/i, '');
      return stem === base || [`${base}.`, `${base}_`, `${base} `, `${base}-`].some((p) => stem.startsWith(p));
    });
  // Prefer human-made subtitles; fall back to the automatic captions only when there are none.
  const human = candidates.filter((f) => !isAutoCaption(f));
  const files = human.length ? human : candidates;
  return {
    subtitles: files.slice(0, 20).map((f, i) => ({
      id: isAutoCaption(f) ? `reel-${ident}-auto-${i}` : `reel-${ident}-${i}`,
      lang: isAutoCaption(f) ? 'eng' : subtitleLang(f.name, data.metadata && data.metadata.language),
      url: `${origin}/vtt/${encodeURIComponent(ident)}/${b64url(f.name)}.vtt`,
    })),
  };
}

// "00:00:01,5", "00:00:01,95", "00:00:01,950" or "01:02,5" -> "00:00:01.500" / "00:01:02.500"
function vttTime(t) {
  const m = t.trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})(?:[,.](\d{1,3}))?$/);
  if (!m) return t.trim();
  const [, h = '0', mm, ss, frac = '0'] = m;
  return `${h.padStart(2, '0')}:${mm.padStart(2, '0')}:${ss}.${frac.padEnd(3, '0')}`;
}

function srtToVtt(text) {
  const lines = text.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  if (lines[0].startsWith('WEBVTT')) return lines.join('\n');
  // Only timing lines ("start --> end [settings]") are rewritten; dialogue stays untouched.
  const out = lines.map((line) => {
    const m = line.match(/^\s*([\d:,.]+)\s*-->\s*([\d:,.]+)(.*)$/);
    return m ? `${vttTime(m[1])} --> ${vttTime(m[2])}${m[3]}` : line;
  });
  return `WEBVTT\n\n${out.join('\n').trim()}\n`;
}

function decodeText(buf) {
  const utf8 = buf.toString('utf8');
  // Many old .srt files are Latin-1; replacement characters reveal that.
  return utf8.includes('�') ? buf.toString('latin1') : utf8;
}

async function subtitleFile(ident, encodedName) {
  if (!/^[A-Za-z0-9._-]+$/.test(ident)) throw new Error('bad identifier');
  const name = unb64url(encodedName);
  if (!/\.(srt|vtt)$/i.test(name) || name.includes('..')) throw new Error('not a subtitle file');
  const url = `${IA}/download/${encodeURIComponent(ident)}/${name.split('/').map(encodeURIComponent).join('/')}`;
  const res = await fetch(url, { headers: { 'User-Agent': 'reel-stremio-addon/1.0' } });
  if (!res.ok) throw new Error(`archive.org ${res.status}`);
  return srtToVtt(decodeText(Buffer.from(await res.arrayBuffer())));
}

module.exports = { manifest, catalog, meta, stream, subtitles, subtitleFile };

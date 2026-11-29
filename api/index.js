// HTTP router for the Stremio addon protocol. Works as a Vercel function
// and as a plain Node server via server.js.

const addon = require('../lib/addon');

function parseExtra(str) {
  const out = {};
  if (!str) return out;
  for (const part of str.split('&')) {
    const [k, v = ''] = part.split('=');
    if (k) out[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return out;
}

function send(res, status, body, cacheSeconds) {
  res.statusCode = status;
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', '*');
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  if (cacheSeconds) res.setHeader('Cache-Control', `public, max-age=${cacheSeconds}, s-maxage=${cacheSeconds}`);
  res.end(JSON.stringify(body));
}

module.exports = async function handler(req, res) {
  if (req.method === 'OPTIONS') return send(res, 204, {});
  // Vercel rewrites every route to this function and passes the original path in __path.
  const url = new URL(req.url, 'http://x');
  // Take everything after __path= verbatim: Stremio extras contain '&' (videoHash=..&videoSize=..),
  // which would otherwise be split off as separate query parameters.
  const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '';
  const at = query.indexOf('__path=');
  let raw = at !== -1 ? query.slice(at + 7) : (url.pathname.replace(/^\/api(\/index)?/, '') || '/');
  // Vercel appends its own copy of the matched path as "&reelpath=..."; drop it.
  const dup = raw.indexOf('&reelpath=');
  if (dup !== -1) raw = raw.slice(0, dup);
  raw = raw.replace(/^\/+/, '/');
  const path = decodeURIComponent(raw.startsWith('/') ? raw : `/${raw}`);
  console.log(`[reel] ${req.method} ${path} ua=${(req.headers && req.headers['user-agent'] || '').slice(0, 80)}`);

  try {
    if (path === '/' || path === '') {
      return send(res, 200, { name: addon.manifest.name, install: '/manifest.json' });
    }
    if (path === '/manifest.json') return send(res, 200, addon.manifest, 3600);

    // /sub/{identifier}/{base64url file name}.vtt: subtitle proxy that converts SRT to WebVTT.
    const sub = path.match(/^\/sub\/([^/]+)\/([A-Za-z0-9_-]+)\.vtt$/);
    if (sub) {
      const vtt = await addon.subtitleFile(sub[1], sub[2]);
      res.statusCode = 200;
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=86400, s-maxage=604800');
      return res.end(vtt);
    }

    // /{resource}/{type}/{id}.json or /{resource}/{type}/{id}/{extra}.json
    const m = path.match(/^\/(catalog|meta|stream|subtitles)\/([^/]+)\/([^/]+?)(?:\/([^/]+))?\.json$/);
    if (!m) return send(res, 404, { error: 'not found' });
    const [, resource, type, id, extraStr] = m;
    const extra = parseExtra(extraStr);

    if (resource === 'catalog') return send(res, 200, await addon.catalog(type, id, extra), 1800);
    if (resource === 'meta') return send(res, 200, await addon.meta(type, id), 86400);
    if (resource === 'stream') return send(res, 200, await addon.stream(type, id), 21600);
    if (resource === 'subtitles') {
      const host = (req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || 'reel-project-beta.vercel.app';
      return send(res, 200, await addon.subtitles(type, id, `https://${host}`), 21600);
    }
  } catch (err) {
    const empty = { catalog: { metas: [] }, meta: { meta: null }, stream: { streams: [] }, subtitles: { subtitles: [] } };
    const kind = (path.match(/^\/(catalog|meta|stream|subtitles)\//) || [])[1];
    console.log(`[reel] error ${path}: ${err && err.message}`);
    return send(res, kind ? 200 : 500, kind ? empty[kind] : { error: String(err.message || err) });
  }
};

// Runs usenet-direct.js the way Nuvio on Apple TV does: in a bare JavaScript
// context with the app's polyfills (fetch, URL, timers, localStorage…), against
// a local fake Newznab indexer and TVmaze. Usage: node test/plugin.test.js
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { createRuntime } = require('./harness');

const plugin = fs.readFileSync(path.join(__dirname, '..', 'usenet-direct.js'), 'utf8');
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

function runtime(storage, testHooks) {
  return createRuntime({ code: plugin, scraperId: 'usenet-direct', storage, globals: { __usenetDirectTest: testHooks } });
}

// A Newznab search answer from release names: [title, sizeGB, attrs, extra item XML].
let guidSeq = 0;
function rss(items) {
  const body = items.map(([title, gb = 2, attrs = {}, extra = '']) => {
    const guid = 'g' + String(++guidSeq).padStart(8, '0');
    const all = { category: '5000', size: String(Math.round(gb * 1024 ** 3)), guid, password: '0', grabs: '1', ...attrs };
    return `<item><title>${title}</title><guid isPermaLink="false">${guid}</guid><pubDate>Sat, 26 Sep 2026 19:27:36 +0000</pubDate>`
      + Object.entries(all).map(([k, v]) => `<newznab:attr name="${k}" value="${v}"/>`).join('') + extra + '</item>';
  }).join('\n');
  return `<rss xmlns:newznab="http://www.newznab.com/DTD/2010/feeds/attributes/" version="2.0"><channel>`
    + `<newznab:response offset="0" total="${items.length}"/>${body}</channel></rss>`;
}
const caps = (title, tv, movie) => fixture('caps.xml').replace('title="NZBgeek"', `title="${title}"`)
  .replace(/(<tv-search available="yes" supportedParams=")[^"]*/, `$1${tv}`)
  .replace(/(<movie-search available="yes" supportedParams=")[^"]*/, `$1${movie}`);

const ARROW_S04 = [
  ['Arrow.S04.1080p.BluRay.x264-ROVERS', 40, { season: 'S04' }],
  ['Arrow.Season.4.Complete.720p.WEB-DL.x264-GRP', 18],
  ['Arrow.S01-S08.1080p.WEB-DL.DDP5.1.H.264-NTb', 250],
  ['Arrow.S04E01-E03.1080p.WEB.h264-GRP', 6, { season: 'S04' }],
  ['Arrow.S05.1080p.WEB-DL-GRP', 40, { season: 'S05' }],
  ['Arrow.S04E07.1080p.WEB.h264-GRP', 2, { season: 'S04', episode: 'E07' }],
];
const SORT_SET = [
  ['Interstellar.2014.2160p.UHD.BluRay.REMUX.HDR.HEVC.DTS-HD.MA.5.1-FraMeSToR', 70, { category: '2000' }],
  ['Interstellar.2014.1080p.WEB-DL.DDP5.1.H.264-FLUX', 8, { category: '2000' }],
  ['Interstellar.2014.1080p.BluRay.x264-YIFY', 2, { category: '2000' }],
  ['Interstellar.2014.2160p.WEB-DL.DDP5.1.DV.HDR.HEVC-NTb', 20, { category: '2000' }],
  ['Interstellar.2014.1080p.BluRay.REMUX.AVC.DTS-HD.MA.5.1-EPSiLON', 30, { category: '2000' }],
  ['Interstellar.2014.720p.BluRay.x264-SPARKS', 5, { category: '2000' }],
  ['Interstellar.2014.GERMAN.1080p.BluRay.x264-DETAiLS', 12, { category: '2000' }],
];

const results = [];
async function test(name, fn) {
  try { await fn(); results.push(['ok', name]); } catch (e) { results.push(['FAIL', name, e.stack || String(e)]); }
}

(async () => {
  const requests = [];
  let limitMode = false;
  const slugRequests = [];
  let slugFull = false;
  let rateDaily = false;
  // Fake Titulky.com flags API: marks by release name.
  const flagCalls = [];
  let flagsMode = 'ok'; // 'ok' | 'slow' | 'down'
  const FLAGS = {
    'Interstellar.2014.BluRay.1080p.x265.10bit.2Audio.MNHD-FRDS': '👑 🇨🇿',
    'Arrow.S04E02.1080p.WEB.DL.H264.DUAL.DD.5.1.TSRG': '🇨🇿🇸🇰',
    'Wasabi.2001.720p.BluRay.x264-PimpRG': '👑 🇨🇿',
  };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/flags') {
      let raw = '';
      req.on('data', (c) => { raw += c; });
      req.on('end', () => {
        const body = JSON.parse(raw);
        flagCalls.push({ body, headers: req.headers });
        const answer = () => {
          if (flagsMode === 'down') { res.statusCode = 503; return res.end('{"error":"off"}'); }
          if (flagsMode === 'limit') { res.statusCode = 429; res.setHeader('retry-after', '60'); return res.end('{"error":"rate limit"}'); }
          const flags = {};
          for (const n of body.names) if (FLAGS[n]) flags[n] = FLAGS[n];
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ flags, cached: Object.keys(flags).length, langs: ['cze', 'slk'] }));
        };
        if (flagsMode === 'slow') setTimeout(answer, 600); else answer();
      });
      return;
    }
    requests.push(url);
    const json = (data) => { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify(data)); };
    if (url.pathname === '/tvmaze/lookup/shows') {
      if (url.searchParams.get('imdb') === 'tt2193021') return json({ id: 36, name: 'Arrow', externals: { thetvdb: 257655, imdb: 'tt2193021' } });
      if (url.searchParams.get('imdb') === 'tt5626028') return json({ id: 13615, name: 'My Hero Academia', externals: { thetvdb: 305074 } });
      res.statusCode = 404;
      return res.end('null');
    }
    // Cinemeta: title and year for the title search.
    const metas = {
      '/cinemeta/meta/movie/tt0816692.json': { meta: { id: 'tt0816692', name: 'Interstellar', year: '2014' } },
      '/cinemeta/meta/series/tt2193021.json': { meta: { id: 'tt2193021', name: 'Arrow', releaseInfo: '2012–2020' } },
    };
    if (metas[url.pathname]) return json(metas[url.pathname]);
    if (url.pathname.startsWith('/cinemeta/')) { res.statusCode = 404; return res.end('{}'); }
    const xml = (body) => { res.setHeader('content-type', 'application/xml'); return res.end(body); };
    const q = (k) => url.searchParams.get(k);
    // An indexer that can't search by id: title only.
    if (url.pathname === '/title/api') {
      if (q('t') === 'caps') return xml(caps('Title only', 'q,season,ep', 'q'));
      if (q('t') === 'movie' && q('q') === 'Interstellar') return xml(rss([
        ['Interstellar.2014.1080p.WEB-DL.DDP5.1.H264-FLUX', 8, { category: '2000' }],
        ['Interstellar.Wars.2014.1080p.WEB-DL-GRP', 3, { category: '2000' }],
        ['Interstellar.1979.720p.HDTV-OLD', 2, { category: '2000' }],
        ['Interstellar.2014.IMAX.2160p.WEB-DL.HEVC-GRP', 20, { category: '2000' }],
      ]));
      if (q('t') === 'tvsearch' && q('q') === 'Arrow' && q('season') === '4' && q('ep') === '2') return xml(rss([
        ['Arrow.S04E02.720p.HDTV.x264-KILLERS', 1],
        ['Arrowverse.Crossover.S04E02.720p.HDTV.x264-KILLERS', 1],
      ]));
      if (q('t') === 'tvsearch' && q('q') === 'Arrow' && q('season') === '4' && !q('ep')) return xml(rss([['Arrow.S04.1080p.BluRay.x264-ROVERS', 40]]));
      return xml(fixture('empty.xml'));
    }
    // NZBHydra2 and Prowlarr: the indexer behind each result.
    if (url.pathname === '/hydra/api' || url.pathname === '/prowlarr/api') {
      const hydra = url.pathname === '/hydra/api';
      if (q('t') === 'caps') return xml(caps(hydra ? 'NZBHydra2' : 'Prowlarr', 'q,imdbid,tvdbid,season,ep', 'q,imdbid'));
      if (q('t') === 'movie' && q('imdbid') === '0816692') return xml(rss(hydra ? [
        ['Interstellar.2014.1080p.WEB-DL.DDP5.1.H264-FLUX', 8, { category: '2000', hydraIndexerName: 'NZBgeek' }],
        ['Interstellar.2014.2160p.WEB-DL.HEVC-NTb', 20, { category: '2000', hydraIndexerName: 'DrunkenSlug' }],
      ] : [
        ['Interstellar.2014.1080p.WEB-DL.DDP5.1.H264-FLUX', 8, { category: '2000' }, '<prowlarrindexer id="5" type="private">altHUB</prowlarrindexer>'],
      ]));
      return xml(fixture('empty.xml'));
    }
    // Over its request rate: HTTP 429 with Retry-After (or the daily limit in the body).
    if (url.pathname === '/rate/api') {
      res.statusCode = 429;
      if (rateDaily) return xml('<?xml version="1.0"?><error code="429" description="Request limit reached"/>');
      res.setHeader('retry-after', '120');
      return res.end('Too Many Requests');
    }
    if (url.pathname === '/sort/api') {
      if (q('t') === 'caps') return xml(fixture('caps.xml'));
      if (q('t') === 'movie' && q('imdbid') === '0816692') return xml(rss(SORT_SET));
      return xml(fixture('empty.xml'));
    }
    // Second indexer for priority tests: "DrunkenSlug" (custom) with account limits, and one that finds nothing.
    if (url.pathname === '/slug/api' || url.pathname === '/empty/api') {
      res.setHeader('content-type', 'application/xml');
      const t = url.searchParams.get('t');
      if (t === 'caps') return res.end(fixture('caps.xml'));
      if (url.pathname === '/empty/api') return res.end(fixture('empty.xml'));
      slugRequests.push(url);
      const limits = `<newznab:apilimits apicurrent="${slugFull ? 25 : 3}" apimax="25" grabcurrent="0" grabmax="10"/>`;
      const body = t === 'movie' && url.searchParams.get('imdbid') === '0816692' ? fixture('movie-interstellar.xml') : fixture('empty.xml');
      return res.end(body.replace('<channel>', '<channel>' + limits));
    }
    if (url.pathname !== '/api') { res.statusCode = 404; return res.end(); }
    res.setHeader('content-type', 'application/xml');
    if (limitMode) return res.end('<?xml version="1.0"?><error code="429" description="Request limit reached"/>');
    if (url.searchParams.get('apikey') !== 'GOODKEY') return res.end('<?xml version="1.0"?><error code="100" description="Incorrect user credentials"/>');
    const t = url.searchParams.get('t');
    if (t === 'caps') return res.end(fixture('caps.xml'));
    if (t === 'movie' && url.searchParams.get('imdbid') === '0816692') return res.end(fixture('movie-interstellar.xml'));
    if (t === 'tvsearch' && url.searchParams.get('tvdbid') === '257655' && url.searchParams.get('season') === '4' && url.searchParams.get('ep') === '2') {
      return res.end(fixture('tv-arrow-s04e02.xml'));
    }
    if (t === 'tvsearch' && url.searchParams.get('tvdbid') === '257655' && url.searchParams.get('season') === '4' && !url.searchParams.get('ep')) {
      return res.end(rss(ARROW_S04));
    }
    if (t === 'tvsearch' && url.searchParams.get('tvdbid') === '305074') {
      if (url.searchParams.get('season') === '1' && url.searchParams.get('ep') === '5') return res.end(rss([['My.Hero.Academia.S01E05.1080p.WEB-DL.AAC2.0.H.264-GRP', 1]]));
      if (url.searchParams.get('season') === '2' && url.searchParams.get('ep') === '3') return res.end(rss([['My.Hero.Academia.S02E03.1080p.WEB-DL.AAC2.0.H.264-GRP', 1]]));
    }
    return res.end(fixture('empty.xml'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hooks = { urls: { nzbgeek: `${base}/api`, althub: `${base}/api` }, tvmaze: `${base}/tvmaze`, cinemeta: `${base}/cinemeta`, titulky: `${base}/flags`, titulkyTimeout: 300 };
  const settings = { key_nzbgeek: 'GOODKEY' };

  await test('settings form lists the four indexers and preferences', async () => {
    const rt = runtime({}, hooks);
    const layout = await rt.call({}, 'onSettings', []);
    const keys = layout.map((f) => f.key).filter(Boolean);
    for (const k of ['key_nzbgeek', 'key_althub', 'key_usenetcrawler', 'key_dognzb', 'key_ninjacentral', 'key_drunkenslug', 'custom_count', 'custom_url', 'max_res', 'prefer_lang', 'sort', 'season_packs', 'title_search']) assert.ok(keys.includes(k), k);
    assert.ok(!keys.includes('custom2_url'), 'one custom slot by default');
    assert.equal(layout.find((f) => f.key === 'key_dognzb').isPassword, true);
  });

  await test('movie: streams with nzbUrl straight to the indexer, cached afterwards', async () => {
    const storage = {};
    const rt = runtime(storage, hooks);
    requests.length = 0;
    const streams = await rt.call(settings, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692', platform: 'tvos' }]);
    assert.equal(streams.length, 2, 'password-protected release dropped');
    for (const s of streams) {
      assert.match(s.name, /^UD · NZBGeek/);
      const nzb = new URL(s.nzbUrl);
      assert.equal(nzb.searchParams.get('t'), 'get');
      assert.equal(nzb.searchParams.get('apikey'), 'GOODKEY');
      assert.ok(nzb.searchParams.get('id'));
      assert.match(s.description, /^🔎 NZBGeek\n/);
      assert.ok(s.behaviorHints.bingeGroup.startsWith('usenet-direct|'));
    }
    assert.ok(requests.some((u) => u.searchParams.get('t') === 'movie'));
    assert.ok(rt.logs.some((l) => /Usenet Direct tt0816692 → 2 · NZBGeek 3 \[imdbid\]/.test(l)), rt.logs.join('\n'));

    const again = runtime(storage, hooks);
    const before = requests.length;
    const cached = await again.call(settings, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(cached.length, 2);
    assert.equal(requests.length, before, 'second search came from localStorage');
  });

  await test('series: IMDb → TVmaze → tvdbid, season/episode filter', async () => {
    const rt = runtime({}, hooks);
    requests.length = 0;
    const streams = await rt.call(settings, 'getStreams', ['1412', 'tv', 4, 2, { imdbId: 'tt2193021' }]);
    assert.ok(streams.length >= 1, 'found episode releases');
    const search = requests.find((u) => u.searchParams.get('t') === 'tvsearch');
    assert.equal(search.searchParams.get('tvdbid'), '257655');
    assert.equal(search.searchParams.get('cat'), '5000');
    assert.ok(requests.some((u) => u.pathname === '/tvmaze/lookup/shows'));
    const single = streams.filter((s) => !s.fileMustInclude);
    assert.equal(single.length, 3);
    assert.ok(single.every((s) => /S04E02/i.test(s.behaviorHints.filename)), single.map((s) => s.behaviorHints.filename).join('\n'));
  });

  await test('Apple TV: each indexer\'s streams are emitted before the sorted list', async () => {
    const rt = createRuntime({ code: plugin, scraperId: 'usenet-direct', storage: {}, keepAlive: true, globals: { __usenetDirectTest: hooks } });
    const both = { key_nzbgeek: 'GOODKEY', key_althub: 'GOODKEY' };
    const seen = [];
    const streams = await rt.call(both, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }],
      { emitIndex: 4, onEmit: (list) => seen.push(list) });
    assert.equal(seen.length, 2, 'one list per indexer');
    assert.deepEqual(seen.map((list) => list[0].name.split('\n')[0]).sort(), ['UD · NZBGeek', 'UD · altHUB']);
    // Both indexers list the same uploads: the sorted list shows each once.
    assert.equal(streams.length, seen[0].length);
    assert.ok(rt.logs.some((l) => /→ 2 \(2 twins hidden\) · /.test(l)), rt.logs.join('\n'));
    // Without emit (Android, or one indexer) the plugin just returns.
    const single = await rt.call(settings, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }], { emitIndex: 4 });
    assert.equal(single.length, 2);
    assert.equal(rt.emitted.length, 0);
  });

  await test('IMDb id falls back to the first argument; no id means no search', async () => {
    const rt = runtime({}, hooks);
    const streams = await rt.call(settings, 'getStreams', ['tt0816692', 'movie', null, null]);
    assert.equal(streams.length, 2);
    const none = await rt.call(settings, 'getStreams', ['157336', 'movie', null, null]);
    assert.deepEqual(none, []);
  });

  await test('no keys: nothing is searched', async () => {
    const rt = runtime({}, hooks);
    requests.length = 0;
    assert.deepEqual(await rt.call({}, 'getStreams', ['tt0816692', 'movie', null, null, { imdbId: 'tt0816692' }]), []);
    assert.equal(requests.length, 0);
  });

  await test('verify reports each indexer, wrong keys included', async () => {
    const rt = runtime({}, hooks);
    const ok = await rt.call(settings, 'onVerify', [settings]);
    assert.equal(ok.ok, true);
    assert.match(ok.message, /NZBGeek ✓ \(series by tvdbid, tvmazeid\)/);
    const bad = await rt.call(settings, 'onVerify', [{ key_nzbgeek: 'GOODKEY', key_althub: 'WRONG' }]);
    assert.equal(bad.ok, false);
    assert.match(bad.message, /altHUB ✕ Incorrect user credentials \(100\)/);
  });

  await test('daily limit: indexer skipped until midnight UTC', async () => {
    const storage = {};
    const rt = runtime(storage, hooks);
    limitMode = true;
    requests.length = 0;
    const first = await rt.call(settings, 'getStreams', ['x', 'movie', null, null, { imdbId: 'tt0111161' }]);
    assert.deepEqual(first, []);
    assert.ok(rt.logs.some((l) => /Request limit reached \(429\)/.test(l)), rt.logs.join('\n'));
    const after = requests.length;
    await rt.call(settings, 'getStreams', ['x', 'movie', null, null, { imdbId: 'tt0068646' }]);
    assert.equal(requests.filter((u) => u.searchParams.get('t') === 'movie').length, 1, 'no second search while blocked');
    assert.ok(requests.length - after <= 1);
    limitMode = false;
  });

  await test('Titulky.com marks are off by default: no request', async () => {
    const rt = runtime({}, hooks);
    flagCalls.length = 0;
    const layout = await rt.call({}, 'onSettings', []);
    const toggle = layout.find((f) => f.key === 'titulky_subs');
    assert.equal(toggle.type, 'toggle');
    assert.equal(toggle.defaultValue, false);
    const streams = await rt.call(settings, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(streams.length, 2);
    assert.equal(flagCalls.length, 0);
    assert.ok(streams.every((s) => !s.name.split('\n')[1].includes('·')), 'no mark after the resolution');
  });

  await test('Titulky.com: one request with raw names, mark in name + text in description, marked first', async () => {
    const rt = runtime({}, hooks);
    flagCalls.length = 0;
    flagsMode = 'ok';
    const on = { ...settings, titulky_subs: true };
    const plain = await runtime({}, hooks).call(settings, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    const streams = await rt.call(on, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(flagCalls.length, 1);
    const body = flagCalls[0].body;
    assert.equal(body.imdb, 'tt0816692');
    assert.equal(body.season, null);
    assert.equal(body.episode, null);
    assert.deepEqual(body.names.slice().sort(), plain.map((s) => s.behaviorHints.filename).sort());
    assert.equal(flagCalls[0].headers['x-api-key'], undefined, 'no key is sent');
    const frds = streams.find((s) => /FRDS/.test(s.behaviorHints.filename));
    assert.notEqual(plain[0].behaviorHints.filename, frds.behaviorHints.filename, 'FRDS is not first without the mark');
    assert.equal(streams[0], frds, 'group match moves up');
    assert.equal(frds.name, 'UD · NZBGeek\n1080p · 👑🇨🇿');
    assert.equal(frds.behaviorHints.indexer, 'NZBGeek · 👑🇨🇿', 'mark for AIOStreams');
    assert.match(frds.description, /\nTitulky\.com: CZ subs · match release group \+ source\n/);
    assert.ok(!/Titulky\.com:.*🇨🇿/.test(frds.description), 'no flags in the description line');
    const other = streams.find((s) => !/FRDS/.test(s.behaviorHints.filename));
    assert.equal(other.name.split('\n')[1], '1080p');
    assert.equal(other.behaviorHints.indexer, 'NZBGeek');
    assert.ok(rt.logs.some((l) => /Titulky 1\/2 \(\d+ ms\)/.test(l)), rt.logs.join('\n'));

    // Same search again within 10 minutes: answer from memory.
    const again = await rt.call(on, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(flagCalls.length, 1);
    assert.equal(again[0].name, frds.name);
    assert.ok(rt.logs.some((l) => /Titulky 1\/2 \(cache\)/.test(l)));
  });

  await test('Titulky.com: series sends season/episode; source-only match', async () => {
    const rt = runtime({}, hooks);
    flagCalls.length = 0;
    const streams = await rt.call({ ...settings, titulky_subs: true }, 'getStreams', ['1412', 'tv', 4, 2, { imdbId: 'tt2193021' }]);
    assert.equal(flagCalls.length, 1);
    assert.equal(flagCalls[0].body.imdb, 'tt2193021');
    assert.equal(flagCalls[0].body.season, 4);
    assert.equal(flagCalls[0].body.episode, 2);
    const tsrg = streams.find((s) => /TSRG/.test(s.behaviorHints.filename));
    assert.match(tsrg.name, /\n1080p · 🇨🇿🇸🇰$/);
    assert.equal(tsrg.behaviorHints.indexer, 'NZBGeek · 🇨🇿🇸🇰');
    assert.match(tsrg.description, /\nTitulky\.com: CZ\+SK subs · match source/);
  });

  await test('Titulky.com slow or down: streams without marks, no waiting for 2 minutes', async () => {
    const storage = {};
    const rt = runtime(storage, hooks);
    flagCalls.length = 0;
    flagsMode = 'slow';
    const on = { ...settings, titulky_subs: true };
    const t0 = Date.now();
    const streams = await rt.call(on, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(streams.length, 2);
    assert.ok(streams.every((s) => !s.name.split('\n')[1].includes('·')), 'no mark after the resolution');
    assert.ok(rt.logs.some((l) => /Titulky ✕ timed out/.test(l)), rt.logs.join('\n'));
    flagsMode = 'ok';
    await rt.call(on, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(flagCalls.length, 1, 'skipped while marked unavailable');
    assert.ok(rt.logs.some((l) => /Titulky ✕ unavailable/.test(l)));
  });

  await test('verify checks the Titulky.com API when the option is on', async () => {
    const rt = runtime({}, hooks);
    flagsMode = 'ok';
    const ok = await rt.call(settings, 'onVerify', [{ ...settings, titulky_subs: true }]);
    assert.equal(ok.ok, true);
    assert.match(ok.message, /Titulky\.com ✓/);
    flagsMode = 'down';
    const bad = await rt.call(settings, 'onVerify', [{ ...settings, titulky_subs: true }]);
    assert.equal(bad.ok, false);
    assert.match(bad.message, /Titulky\.com ✕ HTTP 503 \(the API is off\)/);
    const off = await rt.call(settings, 'onVerify', [settings]);
    assert.ok(!/Titulky/.test(off.message));
    flagsMode = 'ok';
  });

  await test('Titulky.com rate limit (429): skipped for Retry-After seconds', async () => {
    const storage = {};
    const rt = runtime(storage, hooks);
    flagCalls.length = 0;
    flagsMode = 'limit';
    const on = { ...settings, titulky_subs: true };
    const t0 = Date.now();
    const streams = await rt.call(on, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(streams.length, 2);
    assert.ok(rt.logs.some((l) => /Titulky ✕ HTTP 429 \(rate limit, retry in 60 s\)/.test(l)), rt.logs.join('\n'));
    const down = JSON.parse(storage['titulky:down']);
    assert.ok(down.exp - t0 >= 59000 && down.exp - t0 <= 62000, 'blocked for about 60 s');
    flagsMode = 'ok';
  });

  const slug = () => ({ custom_name: 'DrunkenSlug', custom_url: `${base}/slug/api`, custom_key: 'SLUGKEY', prio_custom: '2' });

  await test('priorities: settings form has a priority per indexer and the fallback threshold', async () => {
    const layout = await runtime({}, hooks).call({}, 'onSettings', []);
    for (const k of ['prio_nzbgeek', 'prio_althub', 'prio_usenetcrawler', 'prio_dognzb', 'prio_custom']) {
      const f = layout.find((x) => x.key === k);
      assert.equal(f.type, 'select', k);
      assert.equal(f.defaultValue, '1');
      assert.deepEqual(f.options.map((o) => o.value), ['1', '2', '3']);
    }
    const fb = layout.find((x) => x.key === 'fallback_min');
    assert.deepEqual(fb.options.map((o) => o.value), ['1', '3', '5', '10']);
    assert.ok(layout.findIndex((x) => x.key === 'prio_nzbgeek') === layout.findIndex((x) => x.key === 'key_nzbgeek') + 1, 'right under the key');
  });

  await test('priorities: P2 only when P1 finds nothing', async () => {
    const h = { ...hooks, urls: { nzbgeek: `${base}/api`, althub: `${base}/empty/api` } };
    slugRequests.length = 0;
    // altHUB (P1) has nothing → DrunkenSlug (P2).
    let rt = runtime({}, h);
    let streams = await rt.call({ key_althub: 'GOODKEY', ...slug() }, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(streams.length, 2);
    assert.ok(streams.every((s) => /^UD · DrunkenSlug/.test(s.name)));
    assert.equal(slugRequests.length, 1);
    assert.ok(rt.logs.some((l) => /→ 2 · P1: altHUB 0 \[imdbid → title\] → P2: DrunkenSlug 3 \[imdbid\]/.test(l)), rt.logs.join('\n'));

    // NZBGeek (P1) finds it → DrunkenSlug is not asked at all.
    slugRequests.length = 0;
    rt = runtime({}, h);
    streams = await rt.call({ key_nzbgeek: 'GOODKEY', ...slug() }, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.ok(streams.every((s) => /^UD · NZBGeek/.test(s.name)));
    assert.equal(slugRequests.length, 0, 'P2 not called');
    assert.ok(rt.logs.some((l) => /P1: NZBGeek 3 \[imdbid\] → P2: — \(DrunkenSlug\)/.test(l)), rt.logs.join('\n'));

    // Fewer than 3 results from P1 (2 usable) → P2 as well.
    rt = runtime({}, h);
    streams = await rt.call({ key_nzbgeek: 'GOODKEY', ...slug(), fallback_min: '3' }, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(slugRequests.length, 1);
    // DrunkenSlug has the same uploads: they stay NZBGeek's.
    assert.deepEqual([...new Set(streams.map((s) => s.name.split('\n')[0]))], ['UD · NZBGeek']);

    // All priority 1 (default): both at once, as before.
    slugRequests.length = 0;
    rt = runtime({}, h);
    streams = await rt.call({ key_nzbgeek: 'GOODKEY', ...slug(), prio_custom: '1' }, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(slugRequests.length, 1);
    assert.ok(rt.logs.some((l) => /→ 2 \(2 twins hidden\) · NZBGeek 3 \[imdbid\], DrunkenSlug 3 \[imdbid\]/.test(l)), rt.logs.join('\n'));
  });

  await test('priorities: P1 over its daily limit counts as nothing; verify shows priorities', async () => {
    const h = { ...hooks, urls: { nzbgeek: `${base}/api`, althub: `${base}/api` } };
    const storage = {};
    const rt = runtime(storage, h);
    limitMode = true;
    slugRequests.length = 0;
    const streams = await rt.call({ key_nzbgeek: 'GOODKEY', ...slug() }, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    limitMode = false;
    assert.ok(streams.length > 0 && streams.every((s) => /^UD · DrunkenSlug/.test(s.name)));
    assert.equal(slugRequests.length, 1);
    const v = await rt.call({ key_nzbgeek: 'GOODKEY', ...slug() }, 'onVerify', [{ key_nzbgeek: 'GOODKEY', ...slug() }]);
    assert.match(v.message, /NZBGeek \(P1\)/);
    assert.match(v.message, /DrunkenSlug \(P2\)/);
  });

  await test('daily limit from apilimits: the last allowed request blocks the indexer until midnight UTC', async () => {
    const storage = {};
    const rt = runtime(storage, hooks);
    slugRequests.length = 0;
    slugFull = true;
    const own = { custom_name: 'DrunkenSlug', custom_url: `${base}/slug/api`, custom_key: 'SLUGKEY' };
    const streams = await rt.call(own, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(streams.length, 2, 'results of the last allowed request are used');
    assert.equal(slugRequests.length, 1);
    // Another title (not cached): no request, skipped as over the limit.
    await rt.call(own, 'getStreams', ['27205', 'movie', null, null, { imdbId: 'tt1375666' }]);
    assert.equal(slugRequests.length, 1, 'blocked indexer not called');
    assert.ok(rt.logs.some((l) => /DrunkenSlug ✕ Daily limit reached \(skipped until midnight UTC\)/.test(l)), rt.logs.join('\n'));
    const blockedKey = Object.keys(storage).find((k) => k.startsWith('blocked:'));
    const until = JSON.parse(storage[blockedKey]).v;
    const d = new Date();
    assert.equal(until, Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
    slugFull = false;
  });

  await test('statistics: counted per indexer, shown in the settings, cached searches left out', async () => {
    const storage = {};
    const cfg = { key_nzbgeek: 'GOODKEY', key_althub: 'BADKEY', custom_name: 'DrunkenSlug', custom_url: `${base}/slug/api`, custom_key: 'SLUGKEY' };
    const rt = runtime(storage, hooks);
    const rows = async (settings = cfg) => (await rt.call(settings, 'onSettings', [])).filter((f) => f.type === 'info' && / — statistics$/.test(f.label));
    const row = async (name) => (await rows()).find((f) => f.label === name + ' — statistics').description;
    assert.deepEqual((await rows()).map((f) => f.description), ['No searches yet', 'No searches yet', 'No searches yet']);
    assert.deepEqual((await rows()).map((f) => [f.stats.state, f.stats.days.length]), [['idle', 0], ['idle', 0], ['idle', 0]]);
    assert.equal((await rows({})).length, 0, 'nothing without an indexer');

    const movie = ['157336', 'movie', null, null, { imdbId: 'tt0816692' }];
    await rt.call(cfg, 'getStreams', movie);
    const line = (n, found) => new RegExp(`Today: ${n} requests? · ${found} · \\d+ ms on average\\nLast 30 days: ${n} requests? · ${found}`);
    assert.match(await row('NZBGeek'), line(1, '1 with results · 3 releases'));
    assert.match(await row('altHUB'), line(1, '0 with results · 1 failed · 0 releases'));
    assert.match(await row('altHUB'), /Last problem: Incorrect user credentials \(\d+ \w{3} \d\d:\d\d\)/);
    assert.match(await row('DrunkenSlug'), /Daily limit, as the indexer reports it: 3 of 25 used/);
    await rt.call({ ...cfg, key_althub: undefined }, 'getStreams', movie);
    assert.match(await row('NZBGeek'), /Today: 1 request ·/, 'the cached search is not a request');
    assert.ok(!/GOODKEY|BADKEY|SLUGKEY/.test(storage.stats), 'no keys in the statistics');

    // The same as numbers, for Nuvio's Statistics window.
    const numbers = async (name) => (await rows()).find((f) => f.label === name + ' — statistics').stats;
    const geek = await numbers('NZBGeek');
    assert.deepEqual([geek.name, geek.state, geek.stateText, geek.days.length, geek.limit, geek.problem], ['NZBGeek', 'ok', 'Working', 1, null, null]);
    assert.match(geek.days[0].day, /^\d{4}-\d\d-\d\d$/);
    assert.deepEqual([geek.days[0].ok, geek.days[0].empty, geek.days[0].failed, geek.days[0].items], [1, 0, 0, 3]);
    const alt = await numbers('altHUB');
    assert.deepEqual([alt.state, alt.stateText, alt.days[0].failed], ['error', 'Failing', 1]);
    assert.match(alt.problem, /^Incorrect user credentials \(/);
    assert.deepEqual((await numbers('DrunkenSlug')).limit, { used: 3, max: 25 });
    assert.ok(!/GOODKEY|BADKEY|SLUGKEY/.test(JSON.stringify(await rows())), 'no keys in the numbers');

    // How it does now: a few failures among many don't count, nor does an earlier day.
    const kept = storage.stats;
    const state = async (days) => {
      storage.stats = JSON.stringify({ nzbgeek: { days } });
      return (await numbers('NZBGeek')).stateText;
    };
    const [today, before] = [0, 1].map((n) => new Date(Date.now() - n * 86400000).toLocaleDateString('sv-SE'));
    assert.equal(await state({ [today]: [24, 23, 0, 1, 9, 9] }), 'Working');
    assert.equal(await state({ [today]: [5, 4, 0, 1, 9, 9] }), 'Some failed');
    assert.equal(await state({ [today]: [2, 0, 0, 2, 0, 9] }), 'Failing');
    assert.equal(await state({ [before]: [2, 0, 0, 2, 0, 9], [today]: [1, 1, 0, 0, 3, 9] }), 'Working');
    storage.stats = kept;

    // Older than 30 days: gone with the next request; an indexer with nothing newer too.
    const all = JSON.parse(storage.stats);
    all.nzbgeek.days['2020-01-01'] = [9, 9, 0, 0, 9, 9];
    all.dognzb = { days: { '2020-01-01': [9, 9, 0, 0, 9, 9] } };
    storage.stats = JSON.stringify(all);
    await rt.call(cfg, 'getStreams', ['1412', 'tv', 4, 2, { imdbId: 'tt2193021' }]);
    const after = JSON.parse(storage.stats);
    assert.deepEqual(Object.keys(after.nzbgeek.days).length, 1);
    assert.ok(!after.dognzb);

    // Broken storage breaks neither the form nor the search.
    storage.stats = '{"nzbgeek":';
    assert.equal(await row('NZBGeek'), 'No searches yet');

    // Off: hidden at once, deleted with the next search, nothing counted.
    assert.equal((await rows({ ...cfg, stats: false })).length, 0);
    assert.ok(storage.stats, 'the form alone deletes nothing');
    await rt.call({ ...cfg, stats: false }, 'getStreams', ['27205', 'movie', null, null, { imdbId: 'tt1375666' }]);
    assert.equal(storage.stats, undefined);
  });

  await test('statistics: an address in an error is left out', async () => {
    const storage = {};
    const cfg = { custom_name: 'Gone', custom_url: 'http://127.0.0.1:1/api', custom_key: 'SECRETKEY' };
    const rt = runtime(storage, hooks);
    await rt.call(cfg, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.ok(!/SECRETKEY|127\.0\.0\.1/.test(storage.stats), storage.stats);
    assert.match(storage.stats, /"problem"/);
  });

  await test('custom indexers: count picks how many slots the form shows; slot 1 keeps the old keys', async () => {
    const rt = runtime({}, hooks);
    let layout = await rt.call({ custom_count: '3' }, 'onSettings', []);
    let keys = layout.map((f) => f.key).filter(Boolean);
    for (const k of ['custom_name', 'custom_url', 'custom_key', 'prio_custom', 'custom2_name', 'custom2_url', 'custom2_key', 'prio_custom2', 'custom3_url', 'prio_custom3']) assert.ok(keys.includes(k), k);
    assert.ok(!keys.includes('custom4_url'));
    assert.equal(layout.find((f) => f.key === 'custom2_url').label, 'Custom indexer 2 — API URL');
    assert.equal(layout.find((f) => f.key === 'custom_url').label, 'Custom indexer 1 — API URL');
    const count = layout.find((f) => f.key === 'custom_count');
    assert.deepEqual(count.options.map((o) => o.value), ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10']);
    assert.ok(count.description);
    assert.equal(count.refreshOnChange, true);
    layout = await rt.call({ custom_count: '0' }, 'onSettings', []);
    keys = layout.map((f) => f.key).filter(Boolean);
    assert.ok(!keys.some((k) => /^custom_(name|url|key)$|^custom\d/.test(k)), 'no slots');
    assert.ok(keys.indexOf('custom_count') < keys.indexOf('fallback_min'));
  });

  await test('custom indexers: several at once, each with its own name and priority; hidden slots ignored', async () => {
    slugRequests.length = 0;
    const cfg = {
      custom_count: '2',
      custom_name: 'Empty one', custom_url: `${base}/empty/api`, custom_key: 'K1',
      custom2_name: 'DrunkenSlug', custom2_url: `${base}/slug/api`, custom2_key: 'SLUGKEY', prio_custom2: '2',
      custom3_url: `${base}/api`, custom3_key: 'GOODKEY', // slot 3 is not shown → not used
    };
    const rt = runtime({}, hooks);
    const streams = await rt.call(cfg, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(streams.length, 2);
    assert.ok(streams.every((s) => /^UD · DrunkenSlug/.test(s.name)));
    assert.equal(slugRequests.length, 1);
    assert.ok(rt.logs.some((l) => /P1: Empty one 0 \[imdbid → title\] → P2: DrunkenSlug 3 \[imdbid\]/.test(l)), rt.logs.join('\n'));
    const v = await rt.call(cfg, 'onVerify', [cfg]);
    assert.match(v.message, /Empty one \(P1\) ✓/);
    assert.match(v.message, /DrunkenSlug \(P2\) ✓/);
    assert.ok(!/GOODKEY|NZBGeek/.test(v.message));
  });

  await test('custom indexer: a new URL in the same slot does not reuse the old results', async () => {
    const storage = {};
    slugRequests.length = 0;
    const rt = runtime(storage, hooks);
    await rt.call({ custom_url: `${base}/empty/api`, custom_key: 'K1' }, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    const streams = await rt.call({ custom_url: `${base}/slug/api`, custom_key: 'SLUGKEY' }, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(streams.length, 2, 'asked the new address');
    assert.equal(slugRequests.length, 1);
  });

  await test('NinjaCentral and DrunkenSlug are built in', async () => {
    const h = { ...hooks, urls: { ninjacentral: `${base}/empty/api`, drunkenslug: `${base}/slug/api` } };
    slugRequests.length = 0;
    const rt = runtime({}, h);
    const cfg = { key_ninjacentral: 'K', key_drunkenslug: 'SLUGKEY', prio_drunkenslug: '2' };
    const streams = await rt.call(cfg, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.ok(streams.length && streams.every((s) => /^UD · DrunkenSlug/.test(s.name)));
    assert.ok(rt.logs.some((l) => /P1: NinjaCentral 0 \[imdbid → title\] → P2: DrunkenSlug 3/.test(l)), rt.logs.join('\n'));
  });

  await test('season packs: found by a season search, with fileMustInclude for the episode', async () => {
    const storage = {};
    requests.length = 0;
    let rt = runtime(storage, hooks);
    const streams = await rt.call(settings, 'getStreams', ['1412', 'tv', 4, 3, { imdbId: 'tt2193021' }]);
    const names = streams.map((s) => s.behaviorHints.filename);
    assert.deepEqual(names.sort(), ['Arrow.S01-S08.1080p.WEB-DL.DDP5.1.H.264-NTb', 'Arrow.S04.1080p.BluRay.x264-ROVERS', 'Arrow.Season.4.Complete.720p.WEB-DL.x264-GRP']);
    for (const s of streams) {
      assert.equal(s.fileMustInclude.length, 1);
      const re = new RegExp(s.fileMustInclude[0], 'i');
      for (const ok of ['Arrow.S04E03.1080p.BluRay.x264-ROVERS.mkv', 'arrow.s4e3.mkv', 'Arrow - 4x03 - Restoration.mkv', 'Arrow.S04.E03.mkv']) assert.ok(re.test(ok), ok);
      for (const bad of ['Arrow.S04E13.1080p.mkv', 'Arrow.S14E03.mkv', 'Arrow.S04E30.mkv', 'Arrow.S04E02.mkv', 'Arrow - 14x03.mkv']) assert.ok(!re.test(bad), bad);
      assert.match(s.name, /📦 pack/);
      assert.match(s.description, /📦 Season pack/);
      assert.equal(s.behaviorHints.videoSize, undefined);
    }
    const seasonSearches = () => requests.filter((u) => u.searchParams.get('t') === 'tvsearch' && u.searchParams.get('season') === '4' && !u.searchParams.get('ep'));
    assert.equal(seasonSearches().length, 1);
    assert.equal(seasonSearches()[0].searchParams.get('tvdbid'), '257655');
    assert.ok(rt.logs.some((l) => /S4E3 → 3 \(3 packs\) · NZBGeek 6 \[tvmazeid → title \+ season\]/.test(l)), rt.logs.join('\n'));
    // Another episode of the season: the season search comes from the cache.
    rt = runtime(storage, hooks);
    await rt.call(settings, 'getStreams', ['1412', 'tv', 4, 5, { imdbId: 'tt2193021' }]);
    assert.equal(seasonSearches().length, 1, 'season search cached');
  });

  await test('season packs: single episodes first on a tie, no size limit; off in settings', async () => {
    let rt = runtime({}, hooks);
    let streams = await rt.call({ ...settings, max_episode_gb: '5' }, 'getStreams', ['1412', 'tv', 4, 2, { imdbId: 'tt2193021' }]);
    const names = streams.map((s) => s.behaviorHints.filename);
    assert.ok(!names.includes('Arrow.S04E02.1080p.BluRay.REMUX.AVC.DTS-HD.MA.5.1-DTHD-AsRequested'), 'single episode over 5 GB dropped');
    assert.ok(names.includes('Arrow.S01-S08.1080p.WEB-DL.DDP5.1.H.264-NTb'), 'pack of 250 GB kept');
    assert.ok(names.indexOf('Arrow.S04E02.1080p.WEB.DL.H264.DUAL.DD.5.1.TSRG') < names.indexOf('Arrow.S01-S08.1080p.WEB-DL.DDP5.1.H.264-NTb'), names.join('\n'));
    requests.length = 0;
    rt = runtime({}, hooks);
    streams = await rt.call({ ...settings, season_packs: false }, 'getStreams', ['1412', 'tv', 4, 2, { imdbId: 'tt2193021' }]);
    assert.equal(streams.length, 3);
    assert.ok(streams.every((s) => !s.fileMustInclude));
    assert.ok(!requests.some((u) => u.searchParams.get('t') === 'tvsearch' && !u.searchParams.get('ep')), 'no season search');
  });

  await test('title search: an indexer without id search gets the title; other titles and years are dropped', async () => {
    const h = { ...hooks, urls: { nzbgeek: `${base}/title/api` } };
    requests.length = 0;
    let rt = runtime({}, h);
    let streams = await rt.call(settings, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.deepEqual(streams.map((s) => s.behaviorHints.filename).sort(), ['Interstellar.2014.1080p.WEB-DL.DDP5.1.H264-FLUX', 'Interstellar.2014.IMAX.2160p.WEB-DL.HEVC-GRP']);
    assert.ok(requests.some((u) => u.pathname === '/cinemeta/meta/movie/tt0816692.json'));
    assert.ok(!requests.some((u) => u.searchParams.get('imdbid')), 'no id search where caps has none');
    assert.ok(rt.logs.some((l) => /NZBGeek 4 \[title\]/.test(l)), rt.logs.join('\n'));
    // Series: episode and season by title (TVmaze has the show, the indexer can't use its ids).
    rt = runtime({}, h);
    streams = await rt.call(settings, 'getStreams', ['1412', 'tv', 4, 2, { imdbId: 'tt2193021' }]);
    assert.deepEqual(streams.map((s) => s.behaviorHints.filename), ['Arrow.S04.1080p.BluRay.x264-ROVERS', 'Arrow.S04E02.720p.HDTV.x264-KILLERS']);
    // Off: nothing.
    rt = runtime({}, h);
    streams = await rt.call({ ...settings, title_search: false }, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.deepEqual(streams, []);
  });

  await test('anime: Nuvio\'s converted IMDb episode is searched; an unconverted anime id only gets a hint', async () => {
    // What Nuvio sends for an AniList/Kitsu episode with Convert IDs for Other Add-ons on.
    requests.length = 0;
    let rt = runtime({}, hooks);
    const streams = await rt.call(settings, 'getStreams', ['65930', 'series', 1, 5, { imdbId: 'tt5626028', videoId: 'tt5626028:1:5', tmdbId: '65930' }]);
    assert.deepEqual(streams.map((s) => s.behaviorHints.filename), ['My.Hero.Academia.S01E05.1080p.WEB-DL.AAC2.0.H.264-GRP']);
    // Unconverted (the Kitsu integration off): no request anywhere, a hint in the log.
    requests.length = 0;
    rt = runtime({}, hooks);
    assert.deepEqual(await rt.call(settings, 'getStreams', ['kitsu', 'series', 11469, 5, { videoId: 'kitsu:11469:5' }]), []);
    assert.equal(requests.length, 0);
    assert.ok(rt.logs.some((l) => /kitsu:11469:5 is an anime id Nuvio did not convert.*Anime Integrations/.test(l)), rt.logs.join('\n'));
  });

  await test('NZBHydra2 and Prowlarr: the indexer behind each result in the name and for AIOStreams', async () => {
    let rt = runtime({}, hooks);
    let cfg = { custom_name: 'Hydra', custom_url: `${base}/hydra/api`, custom_key: 'H' };
    let streams = await rt.call(cfg, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.deepEqual(streams.map((s) => s.name.split('\n')[0]).sort(), ['UD · DrunkenSlug (Hydra)', 'UD · NZBgeek (Hydra)']);
    assert.deepEqual(streams.map((s) => s.behaviorHints.indexer).sort(), ['DrunkenSlug', 'NZBgeek']);
    assert.ok(streams.every((s) => new URL(s.nzbUrl).pathname === '/hydra/api'), 'downloads still go through Hydra');
    assert.ok(streams.some((s) => /🔗 NZBgeek via Hydra/.test(s.description)));
    const v = await rt.call(cfg, 'onVerify', [cfg]);
    assert.match(v.message, /Hydra ✓ \(NZBHydra2, series by imdbid, tvdbid\)/);
    rt = runtime({}, hooks);
    cfg = { custom_name: 'Prowlarr', custom_url: `${base}/prowlarr/api`, custom_key: 'P' };
    streams = await rt.call(cfg, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(streams[0].name.split('\n')[0], 'UD · altHUB (Prowlarr)');
  });

  await test('HTTP 429: paused for Retry-After, not until midnight; a daily limit in the body still is', async () => {
    const storage = {};
    const cfg = { custom_name: 'Busy', custom_url: `${base}/rate/api`, custom_key: 'R' };
    let rt = runtime(storage, hooks);
    await rt.call(cfg, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    const key = Object.keys(storage).find((k) => k.startsWith('blocked:'));
    const entry = JSON.parse(storage[key]).v;
    assert.equal(entry.rate, true);
    assert.ok(Math.abs(entry.until - Date.now() - 120000) < 5000, String(entry.until - Date.now()));
    assert.ok(rt.logs.some((l) => /Busy ✕ Too many requests \(HTTP 429\) \(429\)/.test(l)), rt.logs.join('\n'));
    requests.length = 0;
    rt = runtime(storage, hooks);
    await rt.call(cfg, 'getStreams', ['27205', 'movie', null, null, { imdbId: 'tt1375666' }]);
    assert.ok(!requests.some((u) => u.pathname === '/rate/api' && u.searchParams.get('t') === 'movie'), 'paused');
    assert.ok(rt.logs.some((l) => /Busy ✕ Too many requests \(paused for \d+ s\)/.test(l)), rt.logs.join('\n'));
    // The old format of the block (just a time) still works.
    const old = {};
    rt = runtime(old, hooks);
    rateDaily = true;
    await rt.call(cfg, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    rateDaily = false;
    const until = JSON.parse(old[Object.keys(old).find((k) => k.startsWith('blocked:'))]).v;
    const d = new Date();
    assert.equal(until, Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1));
  });

  await test('order presets and preferred language', async () => {
    const h = { ...hooks, urls: { nzbgeek: `${base}/sort/api` } };
    const order = async (extra) => {
      const rt = runtime({}, h);
      const streams = await rt.call({ ...settings, max_results: '50', ...extra }, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
      return streams.map((s) => s.behaviorHints.filename.replace(/^Interstellar\.2014\./, ''));
    };
    const layout = await runtime({}, h).call({}, 'onSettings', []);
    assert.deepEqual(layout.find((f) => f.key === 'sort').options.map((o) => o.value), ['standard', 'balanced', 'best', 'smaller', 'sdr']);
    assert.equal(layout.find((f) => f.key === 'prefer_lang').defaultValue, 'cs');
    assert.equal((await runtime({}, h).call({ prefer_cz: false }, 'onSettings', [])).find((f) => f.key === 'prefer_lang').defaultValue, 'none');

    const standard = await order({});
    assert.equal(standard[0], '2160p.UHD.BluRay.REMUX.HDR.HEVC.DTS-HD.MA.5.1-FraMeSToR');
    assert.equal(standard.length, 7);
    const best = await order({ sort: 'best' });
    assert.equal(best[0], '2160p.UHD.BluRay.REMUX.HDR.HEVC.DTS-HD.MA.5.1-FraMeSToR');
    assert.ok(!best.includes('1080p.BluRay.x264-YIFY'), 'heavily compressed group dropped while 5+ others are left');
    const smaller = await order({ sort: 'smaller' });
    assert.equal(smaller[0], '1080p.WEB-DL.DDP5.1.H.264-FLUX');
    assert.equal(smaller[smaller.length - 1], '2160p.UHD.BluRay.REMUX.HDR.HEVC.DTS-HD.MA.5.1-FraMeSToR');
    const sdr = await order({ sort: 'sdr' });
    assert.ok(/^(1080p|720p)/.test(sdr[0]) && !/HDR|DV/.test(sdr[0]), sdr[0]);
    assert.ok(sdr.indexOf('2160p.WEB-DL.DDP5.1.DV.HDR.HEVC-NTb') > sdr.indexOf('720p.BluRay.x264-SPARKS'));
    const german = await order({ prefer_lang: 'de' });
    assert.equal(german[0], 'GERMAN.1080p.BluRay.x264-DETAiLS');
    const balancedGerman = await order({ prefer_lang: 'de', sort: 'balanced' });
    assert.equal(balancedGerman[0], 'GERMAN.1080p.BluRay.x264-DETAiLS');
    // Old setting: Czech/Slovak off → no language preference.
    const none = await order({ prefer_cz: false, prefer_lang: undefined });
    assert.deepEqual(none, standard);
  });

  server.close();
  let failed = 0;
  for (const r of results) {
    console.log(r[0], r[1]);
    if (r[0] !== 'ok') { failed++; console.log(r[2]); }
  }
  console.log(`${results.length - failed}/${results.length} passed`);
  process.exit(failed ? 1 : 0);
})();

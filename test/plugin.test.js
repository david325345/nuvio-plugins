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

const results = [];
async function test(name, fn) {
  try { await fn(); results.push(['ok', name]); } catch (e) { results.push(['FAIL', name, e.stack || String(e)]); }
}

(async () => {
  const requests = [];
  let limitMode = false;
  const slugRequests = [];
  let slugFull = false;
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
    if (url.pathname === '/tvmaze/lookup/shows') {
      if (url.searchParams.get('imdb') === 'tt2193021') {
        res.setHeader('content-type', 'application/json');
        return res.end(JSON.stringify({ id: 36, name: 'Arrow', externals: { thetvdb: 257655, imdb: 'tt2193021' } }));
      }
      res.statusCode = 404;
      return res.end('null');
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
    return res.end(fixture('empty.xml'));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const hooks = { urls: { nzbgeek: `${base}/api`, althub: `${base}/api` }, tvmaze: `${base}/tvmaze`, titulky: `${base}/flags`, titulkyTimeout: 300 };
  const settings = { key_nzbgeek: 'GOODKEY' };

  await test('settings form lists the four indexers and preferences', async () => {
    const rt = runtime({}, hooks);
    const layout = await rt.call({}, 'onSettings', []);
    const keys = layout.map((f) => f.key).filter(Boolean);
    for (const k of ['key_nzbgeek', 'key_althub', 'key_usenetcrawler', 'key_dognzb', 'key_ninjacentral', 'key_drunkenslug', 'custom_count', 'custom_url', 'max_res', 'prefer_cz']) assert.ok(keys.includes(k), k);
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
    assert.ok(streams.every((s) => /S04E02/i.test(s.behaviorHints.filename)), streams.map((s) => s.behaviorHints.filename).join('\n'));
  });

  await test('Apple TV: each indexer\'s streams are emitted before the sorted list', async () => {
    const rt = createRuntime({ code: plugin, scraperId: 'usenet-direct', storage: {}, keepAlive: true, globals: { __usenetDirectTest: hooks } });
    const both = { key_nzbgeek: 'GOODKEY', key_althub: 'GOODKEY' };
    const seen = [];
    const streams = await rt.call(both, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }],
      { emitIndex: 4, onEmit: (list) => seen.push(list) });
    assert.equal(seen.length, 2, 'one list per indexer');
    assert.deepEqual(seen.map((list) => list[0].name.split('\n')[0]).sort(), ['UD · NZBGeek', 'UD · altHUB']);
    assert.equal(streams.length, seen[0].length + seen[1].length);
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
    assert.ok(rt.logs.some((l) => /→ 2 · P1: altHUB 0 \[imdbid\] → P2: DrunkenSlug 3 \[imdbid\]/.test(l)), rt.logs.join('\n'));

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
    assert.deepEqual([...new Set(streams.map((s) => s.name.split('\n')[0]))].sort(), ['UD · DrunkenSlug', 'UD · NZBGeek']);

    // All priority 1 (default): both at once, as before.
    slugRequests.length = 0;
    rt = runtime({}, h);
    streams = await rt.call({ key_nzbgeek: 'GOODKEY', ...slug(), prio_custom: '1' }, 'getStreams', ['157336', 'movie', null, null, { imdbId: 'tt0816692' }]);
    assert.equal(slugRequests.length, 1);
    assert.ok(rt.logs.some((l) => /→ 4 · NZBGeek 3 \[imdbid\], DrunkenSlug 3 \[imdbid\]/.test(l)), rt.logs.join('\n'));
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

  await test('custom indexers: count picks how many slots the form shows; slot 1 keeps the old keys', async () => {
    const rt = runtime({}, hooks);
    let layout = await rt.call({ custom_count: '3' }, 'onSettings', []);
    let keys = layout.map((f) => f.key).filter(Boolean);
    for (const k of ['custom_name', 'custom_url', 'custom_key', 'prio_custom', 'custom2_name', 'custom2_url', 'custom2_key', 'prio_custom2', 'custom3_url', 'prio_custom3']) assert.ok(keys.includes(k), k);
    assert.ok(!keys.includes('custom4_url'));
    assert.equal(layout.find((f) => f.key === 'custom2_url').label, 'Custom indexer 2 — API URL');
    assert.equal(layout.find((f) => f.key === 'custom_url').label, 'Custom indexer 1 — API URL');
    const count = layout.find((f) => f.key === 'custom_count');
    assert.deepEqual(count.options.map((o) => o.value), ['0', '1', '2', '3', '4', '5']);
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
    assert.ok(rt.logs.some((l) => /P1: Empty one 0 \[imdbid\] → P2: DrunkenSlug 3 \[imdbid\]/.test(l)), rt.logs.join('\n'));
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
    assert.ok(rt.logs.some((l) => /P1: NinjaCentral 0 \[imdbid\] → P2: DrunkenSlug 3/.test(l)), rt.logs.join('\n'));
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

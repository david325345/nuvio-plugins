/*
 * Usenet Direct — Nuvio plugin for Apple TV (Nuvio Usenet).
 *
 * Searches Newznab indexers (NZBGeek, altHUB, Usenet-Crawler, DogNZB,
 * NinjaCentral, DrunkenSlug, up to ten custom ones, NZBHydra2 and Prowlarr
 * included) by IMDb id, or by title when the id finds nothing, and returns
 * streams with `nzbUrl`, which Nuvio Usenet on Apple TV plays straight from
 * your usenet server. Season packs come with `fileMustInclude`, so Nuvio plays
 * the episode from the pack. Anime comes with the IMDb id that Nuvio converts
 * from AniList, MyAnimeList and Kitsu ids with its offline tables (Convert
 * IDs for Other Add-ons). Everything runs on the Apple TV: your indexer keys
 * never leave it except to the indexer.
 *
 * Plugin API (Nuvio): getStreams(tmdbId, mediaType, season, episode) and
 * onSettings(). Apple TV extensions used here: a fifth getStreams argument
 * with { imdbId, videoId }, onVerify(settings), localStorage and `nzbUrl` results.
 *
 * Optional: Czech/Slovak subtitle marks from the Titulky.com add-on. Its API
 * gets the release names (no keys, nothing about you; up to 30 requests a
 * minute per IP) and answers only from the subtitles it already has, so the
 * list waits at most a second for it.
 *
 * Statistics: how each indexer answers is counted in localStorage on the Apple
 * TV and shown in the settings; it is never sent anywhere.
 */

var VERSION = '1.7.0';

var TEST = (typeof globalThis.__usenetDirectTest === 'object' && globalThis.__usenetDirectTest) || {};

var INDEXERS = [
  { id: 'nzbgeek', name: 'NZBGeek', url: 'https://api.nzbgeek.info/api' },
  { id: 'althub', name: 'altHUB', url: 'https://api.althub.co.za/api' },
  { id: 'usenetcrawler', name: 'Usenet-Crawler', url: 'https://www.usenet-crawler.com/api' },
  { id: 'dognzb', name: 'DogNZB', url: 'https://api.dognzb.cr/api' },
  { id: 'ninjacentral', name: 'NinjaCentral', url: 'https://ninjacentral.co.za/api' },
  { id: 'drunkenslug', name: 'DrunkenSlug', url: 'https://drunkenslug.com/api' }
];
var MAX_CUSTOM = 10;
var TVMAZE = TEST.tvmaze || 'https://api.tvmaze.com';
// Title and year for the title search (public, no key).
var CINEMETA = TEST.cinemeta || 'https://v3-cinemeta.strem.io';
var TITULKY_FLAGS = TEST.titulky || 'https://stremio-titulky.freeddns.org/api/flags';
var TITULKY_TIMEOUT = TEST.titulkyTimeout || 1000;
var TITULKY_TTL = 10 * 60 * 1000;
var TITULKY_DOWN_TTL = 2 * 60 * 1000;
var TITULKY_MAX_NAMES = 300;
var TITULKY_REMEMBER = 30;

var HOUR = 3600 * 1000;
var DAY = 24 * HOUR;
var SEARCH_TTL = HOUR;
var EMPTY_TTL = 15 * 60 * 1000;
var CAPS_TTL = DAY;
var CAPS_FAIL_TTL = 10 * 60 * 1000;
var TVMAZE_HIT_TTL = 90 * DAY;
var TVMAZE_MISS_TTL = 7 * DAY;
// A season search finds the season packs for every episode of it: kept longer.
var SEASON_TTL = 6 * HOUR;
var META_TTL = 30 * DAY;
var META_MISS_TTL = DAY;
// HTTP 429 without a daily-limit message: a short pause, as long as Retry-After says.
var RATE_PAUSE = 60 * 1000;
var RATE_PAUSE_MAX = 15 * 60 * 1000;
var MAX_CACHED_SEARCHES = 40;
var MOVIE_PAGES = 2;
var STATS_DAYS = 30;
var GB = 1024 * 1024 * 1024;

// Without caps: the Newznab basics (movies by imdbid, series by tvdbid).
var FALLBACK_CAPS = { tvParams: ['q', 'tvdbid', 'season', 'ep'], movieParams: ['q', 'imdbid'], fallback: true };

// ---------------------------------------------------------------- settings

// Custom indexer slots: 1 keeps the old keys (custom_name/_url/_key, prio_custom),
// 2–5 are custom2_…, custom3_…; how many show is set by `custom_count`.
function customSlotId(n) { return n === 1 ? 'custom' : 'custom' + n; }

function customCount(raw) {
  var v = raw && raw.custom_count != null ? parseInt(String(raw.custom_count), 10) : 1;
  return v >= 0 && v <= MAX_CUSTOM ? v : 1;
}

function customFields(count) {
  var fields = [];
  for (var n = 1; n <= count; n++) {
    var id = customSlotId(n);
    var label = count > 1 ? 'Custom indexer ' + n : 'Custom indexer';
    fields.push(
      { type: 'text', key: id + '_name', label: label + ' — name', placeholder: 'optional' },
      { type: 'text', key: id + '_url', label: label + ' — API URL', placeholder: 'https://…/api' },
      { type: 'text', key: id + '_key', label: label + ' — API key', isPassword: true },
      prioField(id, label)
    );
  }
  return fields;
}

function onSettings() {
  var saved = typeof SCRAPER_SETTINGS === 'object' && SCRAPER_SETTINGS ? SCRAPER_SETTINGS : {};
  return [].concat([
    { type: 'info', label: 'Usenet Direct ' + VERSION, description: 'Enter the API key of at least one indexer. Indexers with the same priority are searched at once; priority 2 and 3 only when the higher ones find too little. Streams play in Nuvio Usenet (servers in Settings → Usenet).' }
  ], statsFields(readSettings(saved)), [
    { type: 'text', key: 'key_nzbgeek', label: 'NZBGeek API key', isPassword: true, placeholder: 'nzbgeek.info → Profile' },
    prioField('nzbgeek', 'NZBGeek'),
    { type: 'text', key: 'key_althub', label: 'altHUB API key', isPassword: true, placeholder: 'althub.co.za → Profile' },
    prioField('althub', 'altHUB'),
    { type: 'text', key: 'key_usenetcrawler', label: 'Usenet-Crawler API key', isPassword: true, placeholder: 'usenet-crawler.com → Profile' },
    prioField('usenetcrawler', 'Usenet-Crawler'),
    { type: 'text', key: 'key_dognzb', label: 'DogNZB API key', isPassword: true, placeholder: 'dognzb.cr → Profile' },
    prioField('dognzb', 'DogNZB'),
    { type: 'text', key: 'key_ninjacentral', label: 'NinjaCentral API key', isPassword: true, placeholder: 'ninjacentral.co.za → Profile' },
    prioField('ninjacentral', 'NinjaCentral'),
    { type: 'text', key: 'key_drunkenslug', label: 'DrunkenSlug API key', isPassword: true, placeholder: 'drunkenslug.com → Profile' },
    prioField('drunkenslug', 'DrunkenSlug'),
    { type: 'select', key: 'custom_count', label: 'Custom indexers', defaultValue: '1', refreshOnChange: true,
      description: 'How many custom Newznab indexers to show (NZBHydra2 and Prowlarr too). Older Nuvio: save and open the settings again.',
      options: ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10'].map(function (v) { return { label: v, value: v }; }) }
  ], customFields(customCount(saved)), [
    { type: 'select', key: 'fallback_min', label: 'Try the next priority when fewer results than', defaultValue: '1',
      options: [{ label: '1 (nothing found)', value: '1' }, { label: '3', value: '3' }, { label: '5', value: '5' }, { label: '10', value: '10' }] },
    { type: 'select', key: 'max_res', label: 'Highest resolution', defaultValue: '2160p',
      options: [{ label: '2160p (4K)', value: '2160p' }, { label: '1080p', value: '1080p' }, { label: '720p', value: '720p' }] },
    { type: 'toggle', key: 'include_sd', label: 'Include SD', defaultValue: false },
    { type: 'select', key: 'max_results', label: 'Results per indexer', defaultValue: '20',
      options: ['10', '20', '30', '50'] },
    { type: 'text', key: 'max_movie_gb', label: 'Max movie size (GB)', placeholder: 'no limit' },
    { type: 'text', key: 'max_episode_gb', label: 'Max episode size (GB)', placeholder: 'no limit', description: 'Season packs are not limited: Nuvio downloads only the episode from them.' },
    { type: 'toggle', key: 'season_packs', label: 'Season packs', defaultValue: true,
      description: 'Also search the whole season and offer its packs; Nuvio plays the episode from the pack. One more request per season and indexer, kept for 6 hours.' },
    { type: 'toggle', key: 'title_search', label: 'Search by title when the id finds nothing', defaultValue: true,
      description: 'One more request, only when the IMDb/TVDB search found nothing or the indexer can\'t search by id.' },
    { type: 'select', key: 'sort', label: 'Order', defaultValue: 'standard', options: SORT_OPTIONS },
    { type: 'select', key: 'prefer_lang', label: 'Preferred language first', defaultValue: saved.prefer_cz === false || saved.prefer_cz === 'false' ? 'none' : 'cs',
      description: 'Releases with this audio go first, then with its subtitles.', options: PREF_LANG_OPTIONS },
    { type: 'toggle', key: 'hide_cam', label: 'Hide CAM/TS', defaultValue: true },
    { type: 'toggle', key: 'titulky_subs', label: 'CZ/SK subtitles from Titulky.com', defaultValue: false },
    { type: 'toggle', key: 'stats', label: 'Indexer statistics', defaultValue: true, refreshOnChange: true,
      description: 'Counts how each indexer answers and shows it at the top of these settings. Kept only on this Apple TV, for ' + STATS_DAYS + ' days; turning it off deletes them at the next search.' }
  ]);
}

// Priority: 1 = always; 2, 3 = only when the higher priorities find too little
// (fewer usable results than `fallback_min`; errors and daily limits count as nothing).
function prioField(id, name) {
  return { type: 'select', key: 'prio_' + id, label: name + ' — priority', defaultValue: '1',
    options: [{ label: '1 — always', value: '1' }, { label: '2 — only if priority 1 finds too little', value: '2' },
      { label: '3 — only if 1 and 2 find too little', value: '3' }] };
}

function readSettings(raw) {
  var s = raw || {};
  var text = function (key) { return typeof s[key] === 'string' ? s[key].trim() : (s[key] == null ? '' : String(s[key]).trim()); };
  var bool = function (key, fallback) {
    if (typeof s[key] === 'boolean') return s[key];
    if (s[key] === 'true') return true;
    if (s[key] === 'false') return false;
    return fallback;
  };
  var number = function (key) { var n = parseFloat(text(key).replace(',', '.')); return isFinite(n) && n > 0 ? n : 0; };
  var prio = function (id) { var p = parseInt(text('prio_' + id), 10); return p >= 1 && p <= 3 ? p : 1; };

  var indexers = [];
  INDEXERS.forEach(function (ix) {
    var key = text('key_' + ix.id);
    if (key) indexers.push({ id: ix.id, name: ix.name, url: (TEST.urls && TEST.urls[ix.id]) || ix.url, key: key, priority: prio(ix.id) });
  });
  for (var n = 1, count = customCount(s); n <= count; n++) {
    var cid = customSlotId(n);
    var customUrl = text(cid + '_url');
    var customKey = text(cid + '_key');
    if (customUrl && customKey && /^https?:\/\//i.test(customUrl)) {
      indexers.push({ id: cid, name: text(cid + '_name') || hostName(customUrl), url: customUrl.replace(/\/+$/, ''), key: customKey, priority: prio(cid), custom: true });
    }
  }

  // Preferred language: the old Czech/Slovak switch until the new choice is saved.
  var lang = text('prefer_lang');
  if (!PREF_LANG_NAMES[lang] && lang !== 'none') lang = bool('prefer_cz', true) ? 'cs' : 'none';
  var sort = text('sort');
  if (!SORT_PRESETS[sort]) sort = 'standard';

  var maxRes = ['2160p', '1080p', '720p'].indexOf(text('max_res')) >= 0 ? text('max_res') : '2160p';
  var order = ['2160p', '1080p', '720p'];
  var res = order.slice(order.indexOf(maxRes));
  if (bool('include_sd', false)) res.push('sd');
  var max = parseInt(text('max_results'), 10);
  var fallbackMin = parseInt(text('fallback_min'), 10);

  return {
    indexers: indexers,
    res: res,
    max: isFinite(max) && max > 0 ? Math.min(max, 100) : 20,
    maxMovieGb: number('max_movie_gb'),
    maxEpisodeGb: number('max_episode_gb'),
    preferLang: lang === 'none' ? '' : lang,
    preferCz: lang === 'cs',
    sort: sort,
    seasonPacks: bool('season_packs', true),
    titleSearch: bool('title_search', true),
    hideCam: bool('hide_cam', true),
    titulkySubs: bool('titulky_subs', false),
    stats: bool('stats', true),
    fallbackMin: fallbackMin >= 1 && fallbackMin <= 10 ? fallbackMin : 1
  };
}

var PREF_LANG_NAMES = {
  cs: 'Czech/Slovak', de: 'German', fr: 'French', es: 'Spanish', it: 'Italian', pl: 'Polish',
  hu: 'Hungarian', nl: 'Dutch', pt: 'Portuguese', ru: 'Russian', ja: 'Japanese'
};
var PREF_LANG_OPTIONS = [{ label: 'No preference', value: 'none' }].concat(Object.keys(PREF_LANG_NAMES).map(function (code) {
  return { label: PREF_LANG_NAMES[code], value: code };
}));

function hostName(url) {
  try { return new URL(url).hostname.replace(/^api\./, ''); } catch (e) { return 'Indexer'; }
}

// ---------------------------------------------------------------- storage

function cacheGet(key) {
  try {
    var raw = localStorage.getItem(key);
    if (!raw) return undefined;
    var entry = JSON.parse(raw);
    if (!entry || entry.exp < Date.now()) { localStorage.removeItem(key); return undefined; }
    return entry.v;
  } catch (e) {
    return undefined;
  }
}

function cacheSet(key, value, ttl) {
  try {
    localStorage.setItem(key, JSON.stringify({ v: value, exp: Date.now() + ttl }));
    return true;
  } catch (e) {
    return false;
  }
}

// Search results are the big entries: keep only the newest few dozen.
function rememberSearch(key, items, ttl) {
  var index = [];
  try { index = JSON.parse(localStorage.getItem('search:index') || '[]'); } catch (e) { index = []; }
  index = index.filter(function (k) { return k !== key; });
  index.push(key);
  while (index.length > MAX_CACHED_SEARCHES) localStorage.removeItem(index.shift());
  if (!cacheSet(key, items, ttl)) {
    // Storage full: drop the older half and try once more.
    index.splice(0, Math.floor(index.length / 2)).forEach(function (k) { localStorage.removeItem(k); });
    cacheSet(key, items, ttl);
  }
  try { localStorage.setItem('search:index', JSON.stringify(index)); } catch (e) { /* ignore */ }
}

// Search cache id: a custom slot also carries its address, so changing the
// URL in the settings doesn't bring back the old indexer's results.
function cacheId(indexer) {
  if (!indexer.custom) return indexer.id;
  var h = 5381;
  for (var i = 0; i < indexer.url.length; i++) h = ((h << 5) + h + indexer.url.charCodeAt(i)) | 0;
  return indexer.id + '@' + (h >>> 0).toString(36);
}

function keyTag(indexer) {
  var h = 5381;
  for (var i = 0; i < indexer.key.length; i++) h = ((h << 5) + h + indexer.key.charCodeAt(i)) | 0;
  return cacheId(indexer) + ':' + (h >>> 0).toString(36);
}

// ---------------------------------------------------------------- statistics

// Per indexer, in localStorage: { days: { '2026-12-26': [requests, with
// results, empty, failed, releases, ms] }, limit: { day, used, max }, problem:
// { at, text } }. Only searches count: answers from the cache and t=caps don't
// ask the indexer for anything it limits.
function dayKey(time) {
  var d = new Date(time);
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function readStats() {
  try {
    var all = JSON.parse(localStorage.getItem('stats') || '{}');
    return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
  } catch (e) {
    return {};
  }
}

// An error's text can carry the address it asked, with the key in it.
function plainProblem(error) {
  var text = error instanceof NewznabError ? error.description : String((error && error.message) || error);
  return text.replace(/https?:\/\/\S+/gi, '…').replace(/(apikey=)[^&\s]+/gi, '$1…').replace(/\s+/g, ' ').trim().slice(0, 90);
}

// One search request: `result` from parseSearch, or the error. Never breaks the search.
function countRequest(indexer, started, result, error) {
  if (!readSettings(typeof SCRAPER_SETTINGS === 'object' ? SCRAPER_SETTINGS : {}).stats) return;
  try {
    var now = Date.now();
    var today = dayKey(now);
    var oldest = dayKey(now - (STATS_DAYS - 1) * DAY);
    var all = readStats();
    // An indexer without a request for that long is gone from the settings, or from use.
    Object.keys(all).forEach(function (id) {
      var kept = {};
      Object.keys((all[id] && all[id].days) || {}).forEach(function (day) { if (day >= oldest) kept[day] = all[id].days[day]; });
      if (Object.keys(kept).length) all[id].days = kept; else delete all[id];
    });
    var id = cacheId(indexer);
    var entry = all[id] || (all[id] = { days: {} });
    var day = entry.days[today] || (entry.days[today] = [0, 0, 0, 0, 0, 0]);
    var found = result ? result.items.length : 0;
    day[0]++;
    day[error ? 3 : found ? 1 : 2]++;
    day[4] += found;
    day[5] += now - started;
    if (error) entry.problem = { at: now, text: plainProblem(error) };
    var limits = result && result.limits;
    if (limits && limits.apiMax > 0 && limits.apiCurrent !== null) entry.limit = { day: today, used: limits.apiCurrent, max: limits.apiMax };
    localStorage.setItem('stats', JSON.stringify(all));
  } catch (e) { /* statistics are extra */ }
}

function sumDays(days, from) {
  var sum = [0, 0, 0, 0, 0, 0];
  Object.keys(days || {}).forEach(function (day) {
    if (day >= from) days[day].forEach(function (n, i) { sum[i] += n; });
  });
  return sum;
}

function statsLine(label, sum) {
  if (!sum[0]) return label + ': no requests';
  var parts = [sum[0] + (sum[0] === 1 ? ' request' : ' requests'), sum[1] + ' with results'];
  if (sum[2]) parts.push(sum[2] + ' empty');
  if (sum[3]) parts.push(sum[3] + ' failed');
  parts.push(sum[4] + (sum[4] === 1 ? ' release' : ' releases'), Math.round(sum[5] / sum[0]) + ' ms on average');
  return label + ': ' + parts.join(' · ');
}

var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortTime(time) {
  var d = new Date(time);
  return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}

// The rows at the top of the settings, one for each indexer with a key.
function statsFields(settings) {
  if (!settings.stats || !settings.indexers.length) return [];
  var all = readStats();
  var now = Date.now();
  return settings.indexers.map(function (indexer) {
    var entry = all[cacheId(indexer)];
    var lines = [];
    if (!entry) {
      lines.push('No searches yet');
    } else {
      var today = dayKey(now);
      lines.push(statsLine('Today', sumDays(entry.days, today)));
      lines.push(statsLine('Last ' + STATS_DAYS + ' days', sumDays(entry.days, dayKey(now - (STATS_DAYS - 1) * DAY))));
      if (entry.limit && entry.limit.day === today) lines.push('Daily limit, as the indexer reports it: ' + entry.limit.used + ' of ' + entry.limit.max + ' used');
      if (entry.problem) lines.push('Last problem: ' + entry.problem.text + ' (' + shortTime(entry.problem.at) + ')');
    }
    var block = blockedUntil(indexer);
    if (block) lines.push((block.rate ? 'Too many requests, paused until ' : 'Daily limit used up, skipped until ') + shortTime(block.until));
    return {
      type: 'info',
      label: indexer.name + ' — statistics',
      description: lines.join('\n'),
      // The same as numbers, for Nuvio's Statistics window. Other apps show the text.
      stats: statsNumbers(indexer, entry, block, now)
    };
  });
}

// How an indexer does now: by its limits, then by its last day with requests.
function statsState(entry, limit, block) {
  if (block) return ['warning', 'Paused until ' + shortTime(block.until)];
  var days = Object.keys((entry && entry.days) || {}).sort();
  if (!days.length) return ['idle', 'No searches yet'];
  var last = entry.days[days[days.length - 1]];
  if (last[3] >= last[0]) return ['error', 'Failing'];
  if (limit && limit.used >= limit.max * 0.9) return ['warning', 'Limit almost used'];
  // One timeout among many is nothing to worry about.
  if (last[3] * 5 >= last[0]) return ['warning', 'Some failed'];
  return ['ok', 'Working'];
}

function statsNumbers(indexer, entry, block, now) {
  var oldest = dayKey(now - (STATS_DAYS - 1) * DAY);
  var limit = entry && entry.limit && entry.limit.day === dayKey(now) ? { used: entry.limit.used, max: entry.limit.max } : null;
  var state = statsState(entry, limit, block);
  return {
    name: indexer.name,
    state: state[0],
    stateText: state[1],
    days: Object.keys((entry && entry.days) || {}).filter(function (day) { return day >= oldest; }).sort().map(function (day) {
      var n = entry.days[day];
      return { day: day, ok: n[1], empty: n[2], failed: n[3], items: n[4], ms: n[5] };
    }),
    limit: limit,
    problem: entry && entry.problem ? entry.problem.text + ' (' + shortTime(entry.problem.at) + ')' : null
  };
}

function nextUtcMidnight() {
  var d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

// ---------------------------------------------------------------- newznab

function NewznabError(code, description) {
  this.name = 'NewznabError';
  this.code = code;
  this.description = description;
  this.message = 'Newznab ' + code + ': ' + description;
}
NewznabError.prototype = Object.create(Error.prototype);
NewznabError.prototype.constructor = NewznabError;
NewznabError.prototype.isLimit = function () {
  return this.code === 429 || /limit|too many|exceeded|maximum/i.test(this.description || '');
};

var ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(text) {
  if (!text) return '';
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (match, ent) {
    if (ent[0] === '#') {
      var code = ent[1] === 'x' || ent[1] === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return isFinite(code) ? String.fromCodePoint(code) : match;
    }
    var hit = ENTITIES[ent.toLowerCase()];
    return hit === undefined ? match : hit;
  });
}

function elementText(block, tag) {
  var m = block.match(new RegExp('<' + tag + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + tag + '>', 'i'));
  if (!m) return '';
  var text = m[1].trim();
  var cdata = text.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
  if (cdata) return cdata[1].trim();
  return decodeEntities(text);
}

function tagAttrs(tagBody) {
  var out = {};
  var re = /([\w:-]+)\s*=\s*"([^"]*)"/g;
  var m;
  while ((m = re.exec(tagBody))) out[m[1]] = decodeEntities(m[2]);
  return out;
}

function parseError(xml) {
  var m = xml.match(/<error\b([^>]*)\/?>/i);
  if (!m) return null;
  var a = tagAttrs(m[1]);
  return new NewznabError(parseInt(a.code, 10) || 900, a.description || 'Unknown error');
}

function toInt(value) {
  if (value === undefined || value === null) return null;
  var m = String(value).match(/\d+/);
  return m ? parseInt(m[0], 10) : null;
}

function toDateMs(value) {
  if (!value) return null;
  var t = Date.parse(value);
  return isFinite(t) ? t : null;
}

function parseItem(block) {
  var attrs = {};
  var re = /<newznab:attr\b([^>]*?)\/?>/gi;
  var m;
  while ((m = re.exec(block))) {
    var a = tagAttrs(m[1]);
    if (!a.name) continue;
    var name = a.name.toLowerCase();
    (attrs[name] = attrs[name] || []).push(a.value == null ? '' : a.value);
  }
  var one = function (n) { return attrs[n] ? attrs[n][0] : undefined; };
  var enclosure = block.match(/<enclosure\b([^>]*?)\/?>/i);
  var enc = enclosure ? tagAttrs(enclosure[1]) : {};

  var guid = one('guid');
  if (!guid) {
    var g = elementText(block, 'guid');
    var gm = /^[A-Za-z0-9_-]{6,64}$/.test(g) ? [null, g] : g.match(/(?:guid=|\/details\/|[?&]id=)([A-Za-z0-9_-]{6,64})/);
    if (gm) guid = gm[1];
  }
  if (!guid && enc.url) {
    var em = enc.url.match(/[?&]id=([A-Za-z0-9_-]{6,64})/);
    if (em) guid = em[1];
  }
  if (guid && !/^[A-Za-z0-9_-]{6,64}$/.test(guid)) guid = null;

  // The indexer behind an aggregator: NZBHydra2 sends it as an attribute,
  // Prowlarr as an element of its own.
  var via = one('hydraindexername') || elementText(block, 'prowlarrindexer') || null;

  var size = toInt(one('size'));
  if (size === null) size = toInt(enc.length);
  var pub = toDateMs(one('usenetdate'));
  if (pub === null) pub = toDateMs(elementText(block, 'pubDate'));
  var nz = function (v, d) { return v === null ? d : v; };
  return {
    guid: guid && /^[a-f0-9]+$/i.test(guid) ? guid.toLowerCase() : guid || null,
    title: elementText(block, 'title'),
    size: size || 0,
    pubDate: pub,
    categories: (attrs.category || []).map(toInt).filter(function (c) { return c !== null; }),
    grabs: nz(toInt(one('grabs')), 0),
    password: nz(toInt(one('password')), 0),
    imdb: toInt(one('imdb')),
    season: toInt(one('season')),
    episode: toInt(one('episode')),
    languages: (attrs.language || []).map(function (s) { return s.trim(); }).filter(Boolean),
    subs: (attrs.subs || []).map(function (s) { return s.trim(); }).filter(Boolean),
    via: via ? via.trim() : null
  };
}

function parseSearch(xml) {
  var err = parseError(xml);
  if (err) throw err;
  if (!/<rss\b|<channel\b/i.test(xml)) throw new NewznabError(900, 'Unexpected response (not RSS)');
  var resp = xml.match(/<newznab:response\b([^>]*?)\/?>/i);
  var r = resp ? tagAttrs(resp[1]) : {};
  var items = [];
  var re = /<item\b[^>]*>([\s\S]*?)<\/item>/gi;
  var m;
  while ((m = re.exec(xml))) {
    var item = parseItem(m[1]);
    if (item.guid && item.title) items.push(item);
  }
  var total = toInt(r.total);
  // Account limits, when the indexer sends them (nZEDb/Newznab+: altHUB, DrunkenSlug…; NZBGeek doesn't).
  var lim = xml.match(/<newznab:apilimits\b([^>]*?)\/?>/i);
  var l = lim ? tagAttrs(lim[1]) : null;
  return {
    total: total === null ? items.length : total,
    items: items,
    limits: l ? { apiCurrent: toInt(l.apicurrent), apiMax: toInt(l.apimax) } : null
  };
}

function parseCaps(xml) {
  var err = parseError(xml);
  if (err) throw err;
  if (!/<caps\b/i.test(xml)) throw new NewznabError(900, 'Unexpected response (not caps)');
  var params = function (tag) {
    var m = xml.match(new RegExp('<' + tag + '\\b([^>]*?)\\/?>', 'i'));
    var a = m ? tagAttrs(m[1]) : {};
    return (a.supportedParams || '').split(',').map(function (s) { return s.trim(); }).filter(Boolean);
  };
  var generic = xml.match(/<search\b([^>]*?)\/?>/i);
  var g = generic ? tagAttrs(generic[1]) : {};
  var server = xml.match(/<server\b([^>]*?)\/?>/i);
  return {
    // NZBHydra2 and Prowlarr say who they are here.
    server: server ? (tagAttrs(server[1]).title || null) : null,
    tvParams: params('tv-search'),
    movieParams: params('movie-search'),
    // Generic `t=search&q=…`, for the title search when the TV/movie search can't take a title.
    search: !generic || !/^no$/i.test(g.available || '')
  };
}

// ---------------------------------------------------------------- client

function buildUrl(indexer, params) {
  var url = new URL(indexer.url);
  Object.keys(params).forEach(function (k) {
    var v = params[k];
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  });
  return url.href;
}

function request(indexer, params, timeoutMs) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, timeoutMs || 12000);
  return fetch(buildUrl(indexer, params), {
    headers: { Accept: 'application/xml, text/xml, */*' },
    signal: controller.signal
  }).then(function (res) {
    return res.text().then(function (body) {
      clearTimeout(timer);
      if (!res.ok) {
        var err = parseError(body) || new NewznabError(res.status === 429 ? 429 : 900, res.status === 429 ? 'Too many requests (HTTP 429)' : 'HTTP ' + res.status);
        // HTTP 429 is a pause for a while (NZBHydra2, Prowlarr, Cloudflare), not
        // the end of the day, unless the indexer says its daily limit is used up.
        if (res.status === 429 && !/daily|per day|limit reached|api limit|grab limit|request limit/i.test(err.description || '')) {
          var retry = parseInt(res.headers.get('retry-after'), 10);
          err.pauseMs = Math.min(retry > 0 ? retry * 1000 : RATE_PAUSE, RATE_PAUSE_MAX);
        }
        throw err;
      }
      return body;
    });
  }, function (e) {
    clearTimeout(timer);
    throw new NewznabError(900, e && e.name === 'AbortError' ? 'Timed out' : String((e && e.message) || e));
  });
}

// The pause, when the indexer is paused: { until, rate } (rate: a short pause
// after HTTP 429; otherwise the daily limit, until midnight UTC). Older
// versions stored just the time.
function blockedUntil(indexer) {
  var entry = cacheGet('blocked:' + keyTag(indexer));
  var until = typeof entry === 'number' ? entry : entry && entry.until;
  return until && until > Date.now() ? { until: until, rate: Boolean(entry && entry.rate) } : null;
}

function blockUntilMidnight(indexer) {
  var until = nextUtcMidnight();
  cacheSet('blocked:' + keyTag(indexer), until, until - Date.now());
}

function pauseIndexer(indexer, ms) {
  var current = blockedUntil(indexer);
  var until = Date.now() + ms;
  // A pause only ever gets longer: a short one never ends the daily limit early.
  if (current && current.until >= until) return;
  cacheSet('blocked:' + keyTag(indexer), { until: until, rate: true }, ms);
}

function noteError(indexer, e) {
  if (e instanceof NewznabError && e.pauseMs) pauseIndexer(indexer, e.pauseMs);
  else if (e instanceof NewznabError && e.isLimit()) blockUntilMidnight(indexer);
  throw e;
}

function blockedError(block) {
  if (!block.rate) return new NewznabError(429, 'Daily limit reached (skipped until midnight UTC)');
  return new NewznabError(429, 'Too many requests (paused for ' + Math.max(1, Math.ceil((block.until - Date.now()) / 1000)) + ' s)');
}

async function searchPages(indexer, kind, query, maxPages) {
  var block = blockedUntil(indexer);
  if (block) throw blockedError(block);
  var items = [];
  var seen = {};
  var limit = 100;
  for (var page = 0; page < maxPages; page++) {
    var t = kind === 'search' ? 'search' : kind === 'movie' ? 'movie' : 'tvsearch';
    var params = Object.assign({ t: t, apikey: indexer.key, extended: 1, limit: limit, offset: page * limit }, query);
    var r;
    var asked = Date.now();
    try {
      r = parseSearch(await request(indexer, params));
    } catch (e) {
      countRequest(indexer, asked, null, e);
      noteError(indexer, e);
    }
    countRequest(indexer, asked, r, null);
    // This request used the last allowed one of the day: don't spend another on an error.
    if (r.limits && r.limits.apiMax > 0 && r.limits.apiCurrent !== null && r.limits.apiCurrent >= r.limits.apiMax) {
      blockUntilMidnight(indexer);
    }
    r.items.forEach(function (it) {
      if (seen[it.guid]) return;
      seen[it.guid] = true;
      items.push(it);
    });
    if (r.items.length < limit || (page + 1) * limit >= r.total) break;
  }
  return items;
}

async function getCaps(indexer) {
  var key = 'caps:' + indexer.url;
  var hit = cacheGet(key);
  if (hit) return hit;
  try {
    var caps = parseCaps(await request(indexer, { t: 'caps', apikey: indexer.key }, 10000));
    cacheSet(key, caps, CAPS_TTL);
    return caps;
  } catch (e) {
    cacheSet(key, FALLBACK_CAPS, CAPS_FAIL_TTL);
    return FALLBACK_CAPS;
  }
}

async function tvmazeLookup(imdb) {
  var key = 'tvmaze:' + imdb;
  var hit = cacheGet(key);
  if (hit !== undefined) return hit.miss ? null : hit;
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, 8000);
  try {
    var res = await fetch(TVMAZE + '/lookup/shows?imdb=' + encodeURIComponent(imdb), {
      headers: { Accept: 'application/json' }, signal: controller.signal
    });
    if (res.status === 404) {
      cacheSet(key, { miss: true }, TVMAZE_MISS_TTL);
      return null;
    }
    if (!res.ok) throw new Error('TVmaze HTTP ' + res.status);
    var show = await res.json();
    if (!show || !show.id) {
      cacheSet(key, { miss: true }, TVMAZE_MISS_TTL);
      return null;
    }
    var entry = { tvmaze: show.id, tvdb: (show.externals && show.externals.thetvdb) || null, name: show.name || null };
    cacheSet(key, entry, TVMAZE_HIT_TTL);
    return entry;
  } catch (e) {
    console.warn('TVmaze lookup failed for ' + imdb + ': ' + (e && e.message));
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function imdb7(imdb) {
  return String(parseInt(String(imdb).replace(/^tt/, ''), 10)).padStart(7, '0');
}

// Title and year from Cinemeta, for the title search.
async function titleInfo(imdb, type) {
  var key = 'meta:' + imdb;
  var hit = cacheGet(key);
  if (hit !== undefined) return hit.miss ? null : hit;
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, 8000);
  try {
    var res = await fetch(CINEMETA + '/meta/' + (type === 'movie' ? 'movie' : 'series') + '/' + encodeURIComponent(imdb) + '.json', {
      headers: { Accept: 'application/json' }, signal: controller.signal
    });
    if (!res.ok) throw new Error('Cinemeta HTTP ' + res.status);
    var data = await res.json();
    var meta = data && data.meta;
    var year = meta && toInt(meta.year || meta.releaseInfo);
    if (!meta || !meta.name) {
      cacheSet(key, { miss: true }, META_MISS_TTL);
      return null;
    }
    var entry = { name: String(meta.name), year: year && year > 1800 ? year : null };
    cacheSet(key, entry, META_TTL);
    return entry;
  } catch (e) {
    console.warn('Cinemeta lookup failed for ' + imdb + ': ' + (e && e.message));
    return null;
  } finally {
    clearTimeout(timer);
  }
}

// For queries and comparing: no accents, apostrophes or punctuation.
function plainName(text) {
  return String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ').replace(/['’`]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim();
}

// A title search finds other titles too: the release must start with the name,
// then the year (movies, ±1) or the season (series).
function titleMatches(title, info, req) {
  if (!info) return false;
  var name = plainName(info.name).toLowerCase();
  var release = plainName(cleanTitle(title)).toLowerCase();
  if (!name || release.indexOf(name + ' ') !== 0) return false;
  var rest = release.slice(name.length + 1);
  if (req.type === 'movie') {
    // The year right after the name; only edition words may come between.
    var y = rest.match(/^(?:(?:extended|imax|remastered|uncut|unrated|theatrical|directors|cut|edition|special) ){0,3}((?:19|20)\d\d)\b/);
    return Boolean(y) && (!info.year || Math.abs(parseInt(y[1], 10) - info.year) <= 1);
  }
  return /^(?:(?:19|20)\d\d )?(?:[a-z]{2} )?(?:s\d|season \d|\d{1,2}x\d)/.test(rest);
}

function markByTitle(items) {
  items.forEach(function (it) { it.byTitle = true; });
  return items;
}

async function searchMovie(indexer, req, ctx) {
  var imdb = req.imdb;
  var caps = await getCaps(indexer);
  var canId = !caps.movieParams.length || caps.movieParams.indexOf('imdbid') >= 0;
  var key = 'search:' + cacheId(indexer) + ':movie:' + imdb;
  var hit = cacheGet(key);
  if (hit) return { items: hit, via: 'cache' };
  var items = [];
  var via = 'no imdbid';
  if (canId) {
    items = await searchPages(indexer, 'movie', { imdbid: imdb7(imdb), cat: '2000' }, MOVIE_PAGES);
    via = 'imdbid';
  }
  if (!items.length && ctx.settings.titleSearch) {
    var info = await ctx.getTitle();
    if (info) {
      var q = plainName(info.name);
      items = caps.movieParams.indexOf('q') >= 0 || caps.fallback
        ? await searchPages(indexer, 'movie', { q: q, cat: '2000' }, 1)
        : caps.search !== false ? await searchPages(indexer, 'search', { q: q + (info.year ? ' ' + info.year : '') }, 1) : [];
      markByTitle(items);
      via = canId ? via + ' → title' : 'title';
    }
  }
  rememberSearch(key, items, items.length ? SEARCH_TTL : EMPTY_TTL);
  return { items: items, via: via };
}

function pad2(n) { return String(n).padStart(2, '0'); }

// The id searches a series can use on this indexer: imdbid, else IMDb →
// TVmaze → tvdbid, then tvmazeid.
function seriesAttempts(caps, req, getShow) {
  var attempts = [];
  if (caps.tvParams.indexOf('imdbid') >= 0) attempts.push(['imdbid', function () { return imdb7(req.imdb); }]);
  if (caps.tvParams.indexOf('tvdbid') >= 0) attempts.push(['tvdbid', async function () { var s = await getShow(); return s && s.tvdb; }]);
  if (caps.tvParams.indexOf('tvmazeid') >= 0) attempts.push(['tvmazeid', async function () { var s = await getShow(); return s && s.tvmaze; }]);
  return attempts;
}

// By title: the TV search with q, season and ep where the indexer has them,
// otherwise the generic search with "Name S04E02" (or "Name S04" for a season).
async function seriesByTitle(indexer, caps, req, ctx, wholeSeason) {
  var info = await ctx.getTitle();
  if (!info) return null;
  var q = plainName(info.name);
  var tv = caps.tvParams;
  var items;
  if (caps.fallback || (tv.indexOf('q') >= 0 && tv.indexOf('season') >= 0 && (wholeSeason || tv.indexOf('ep') >= 0))) {
    var query = { q: q, season: req.season, cat: '5000' };
    if (!wholeSeason) query.ep = req.episode;
    items = await searchPages(indexer, 'tv', query, 1);
  } else if (caps.search !== false) {
    items = await searchPages(indexer, 'search', { q: q + ' S' + pad2(req.season) + (wholeSeason ? '' : 'E' + pad2(req.episode)) }, 1);
  } else {
    return null;
  }
  return markByTitle(items);
}

// Series: the episode by id (two tries at most, so free daily limits last),
// by title when the ids find nothing, and the whole season for its packs.
async function searchEpisode(indexer, req, ctx) {
  var key = 'search:' + cacheId(indexer) + ':tv:' + req.imdb + ':' + req.season + ':' + req.episode;
  var caps = await getCaps(indexer);
  var attempts = seriesAttempts(caps, req, ctx.getShow);
  var episodeSearch = (async function () {
    var hit = cacheGet(key);
    if (hit) return { items: hit, via: 'cache' };
    var tried = 0;
    var via = 'no id';
    var items = [];
    for (var i = 0; i < attempts.length && tried < 2; i++) {
      var value = await attempts[i][1]();
      if (!value) continue;
      tried++;
      via = attempts[i][0];
      var query = { season: req.season, ep: req.episode, cat: '5000' };
      query[attempts[i][0]] = value;
      items = await searchPages(indexer, 'tv', query, 1);
      if (items.length) break;
    }
    if (!items.length && ctx.settings.titleSearch) {
      var byTitle = await seriesByTitle(indexer, caps, req, ctx, false);
      if (byTitle) { items = byTitle; via = tried ? via + ' → title' : 'title'; }
    }
    rememberSearch(key, items, items.length ? SEARCH_TTL : EMPTY_TTL);
    return { items: items, via: via };
  })();
  var seasonSearch = ctx.settings.seasonPacks ? searchSeason(indexer, caps, attempts, req, ctx) : Promise.resolve([]);
  // A failed season search never hides the episode's own results.
  var results = await Promise.all([episodeSearch, seasonSearch.catch(function () { return []; })]);
  var episode = results[0];
  var seen = {};
  var items = episode.items.filter(function (it) { seen[it.guid] = true; return true; });
  results[1].forEach(function (it) { if (!seen[it.guid]) { seen[it.guid] = true; items.push(it); } });
  return { items: items, via: episode.via + (results[1].length ? ' + season' : '') };
}

// The whole season (no `ep`): its packs, kept for 6 hours so the other
// episodes of the season don't ask again. One request: by the first id this
// indexer can use, by title only when it can't use any (and the title search is on).
async function searchSeason(indexer, caps, attempts, req, ctx) {
  var key = 'search:' + cacheId(indexer) + ':season:' + req.imdb + ':' + req.season;
  var hit = cacheGet(key);
  if (hit) return hit;
  var items = [];
  var byId = false;
  for (var i = 0; i < attempts.length; i++) {
    var value = await attempts[i][1]();
    if (!value) continue;
    var query = { season: req.season, cat: '5000' };
    query[attempts[i][0]] = value;
    items = await searchPages(indexer, 'tv', query, 1);
    byId = true;
    break;
  }
  if (!byId && ctx.settings.titleSearch) items = (await seriesByTitle(indexer, caps, req, ctx, true)) || [];
  rememberSearch(key, items, items.length ? SEASON_TTL : EMPTY_TTL);
  return items;
}

// ---------------------------------------------------------------- anime

// An anime id that reached the plugin unconverted (kitsu:11469:5, mal:…).
// Nuvio converts these to the IMDb id with TheTVDB's season and episode from
// its own offline tables when the source's anime integration is on, so the
// plugin keeps no anime tables of its own.
function animeId(text) {
  var m = String(text || '').match(/^(kitsu|mal|anilist|anidb):(\d+)(?::(\d+))?$/i);
  return m ? { source: m[1].toLowerCase(), id: m[2], episode: m[3] ? parseInt(m[3], 10) : null } : null;
}

// ---------------------------------------------------------------- releases

var JUNK_SUFFIXES = ['AsRequested', 'AlternativeToRequested', 'Obfuscated', 'Scrambled', 'Rakuv\\d*', 'Rakuvfinhel',
  'postbot', 'xpost', 'RePACKPOST', 'BUYMORE', 'Chamele0n', 'WhiteRev', '4P', '4Planet',
  'NZBgeek', 'Sample', 'iNTERNAL', 'Converted', 'Encoded', 'Repost'];
var JUNK_RE = new RegExp('(?:[-.\\s](?:' + JUNK_SUFFIXES.join('|') + '))+$', 'i');
var RES_RANK = { '2160p': 4, '1080p': 3, '720p': 2, sd: 1, unknown: 0 };
var SOURCE_RANK = { remux: 8, bluray: 7, webdl: 6, webrip: 5, hdtv: 4, dvd: 3, other: 2, cam: 0 };
var SOURCE_LABEL = { remux: 'BluRay REMUX', bluray: 'BluRay', webdl: 'WEB-DL', webrip: 'WEBRip', hdtv: 'HDTV', dvd: 'DVD', other: '', cam: 'CAM' };

function cleanTitle(title) {
  return title.replace(/[-.\s]*\[[^\]]*\]\s*$/, '').replace(JUNK_RE, '').trim();
}

function detectResolution(t, categories) {
  if (/\b(2160p|4k|uhd)\b/i.test(t) && !/\b(1080p|720p)\b/i.test(t)) return '2160p';
  if (/\b2160p\b/i.test(t)) return '2160p';
  if (/\b1080[pi]\b/i.test(t)) return '1080p';
  if (/\b720p\b/i.test(t)) return '720p';
  if (/\b(576p|480p|360p|sd|dvdrip|xvid)\b/i.test(t)) return 'sd';
  if (categories.indexOf(2045) >= 0 || categories.indexOf(5045) >= 0) return '2160p';
  if (categories.indexOf(2030) >= 0 || categories.indexOf(5030) >= 0) return 'sd';
  return 'unknown';
}

function detectSource(t) {
  if (/\b(cam|camrip|hdcam|ts|telesync|hdts|tc|telecine|scr|screener|dvdscr)\b/i.test(t)) return 'cam';
  if (/\bremux\b/i.test(t)) return 'remux';
  if (/\b(blu-?ray|bdrip|brrip|bd(?:25|50|mv)?|uhd\.?bd)\b/i.test(t)) return 'bluray';
  if (/\bweb[-. ]?dl\b|\bwebdl\b/i.test(t)) return 'webdl';
  if (/\bweb-?rip\b/i.test(t)) return 'webrip';
  if (/\bweb\b/i.test(t)) return 'webdl';
  if (/\b(hdtv|pdtv|dsr|tvrip)\b/i.test(t)) return 'hdtv';
  if (/\b(dvd|dvdrip|dvd5|dvd9)\b/i.test(t)) return 'dvd';
  return 'other';
}

function detectHdr(t) {
  var out = [];
  if (/\b(dv|dovi|dolby[ .]?vision)\b/i.test(t)) out.push('DV');
  if (/hdr10\+|hdr10plus/i.test(t)) out.push('HDR10+');
  else if (/\bhdr10\b/i.test(t)) out.push('HDR10');
  else if (/\bhdr\b/i.test(t)) out.push('HDR');
  if (/\bhlg\b/i.test(t)) out.push('HLG');
  return out;
}

function detectCodec(t) {
  if (/\b(x265|h[ .]?265|hevc)\b/i.test(t)) return 'HEVC';
  if (/\bav1\b/i.test(t)) return 'AV1';
  if (/\b(x264|h[ .]?264|avc)\b/i.test(t)) return 'AVC';
  if (/\bvc-?1\b/i.test(t)) return 'VC-1';
  if (/\b(xvid|divx)\b/i.test(t)) return 'XviD';
  if (/\bmpeg-?2\b/i.test(t)) return 'MPEG-2';
  return null;
}

function detectAudio(t) {
  var codec = null;
  if (/\batmos\b/i.test(t)) codec = 'Atmos';
  if (/\btrue-?hd\b/i.test(t)) codec = codec ? 'TrueHD ' + codec : 'TrueHD';
  else if (/\bdts[-. ]?hd[-. ]?ma\b|\bdts-?hd\b/i.test(t)) codec = 'DTS-HD MA';
  else if (/\bdts[-. ]?x\b/i.test(t)) codec = 'DTS:X';
  else if (/\bdts\b/i.test(t)) codec = 'DTS';
  else if (/\b(ddp|dd\+|e-?ac-?3|eac3)/i.test(t)) codec = codec ? 'DD+ ' + codec : 'DD+';
  else if (/\b(dd|ac-?3)(?:[. ]?[257]\.?[01])?\b/i.test(t)) codec = 'DD';
  else if (/\baac\b/i.test(t)) codec = 'AAC';
  else if (/\bflac\b/i.test(t)) codec = 'FLAC';
  else if (/\bopus\b/i.test(t)) codec = 'Opus';
  var ch = t.match(/(?:^|[^\d])([2578])[. ]([01])(?!\d)/);
  var channels = ch ? ch[1] + '.' + ch[2] : null;
  return [codec, channels].filter(Boolean).join(' ') || null;
}

var NOT_GROUP = {};
['dl', 'hd', 'ma', 'rip', 'x', 'mkv', 'mp4', 'avi', 'web', 'webdl', 'webrip', 'bluray', 'remux', 'hdtv',
  'x264', 'x265', 'h264', 'h265', 'hevc', 'avc', 'av1', 'xvid', 'dual', 'multi', 'proper', 'repack',
  'ddp', 'dd', 'aac', 'ac3', 'eac3', 'dts', 'truehd', 'atmos', 'flac', 'opus', 'hdr', 'hdr10', 'dv',
  'dovi', '10bit', '2160p', '1080p', '720p', '480p', 'uhd', 'cz', 'eng', 'czech', 'english', 'subs', 'complete'
].forEach(function (w) { NOT_GROUP[w] = true; });

function detectGroup(cleaned) {
  var dash = cleaned.match(/-([A-Za-z0-9][A-Za-z0-9_]{1,24})$/);
  if (dash && !NOT_GROUP[dash[1].toLowerCase()] && !/^\d+$/.test(dash[1])) return dash[1];
  var technical = /[. ](2160p|1080p|720p|web|web-dl|bluray|hdtv|x264|x265|h264|h\.264|hevc)[. ]/i.test(cleaned);
  if (!dash && technical) {
    var last = cleaned.split('.').pop();
    if (/^[A-Za-z][A-Za-z0-9]{1,11}$/.test(last) && /[A-Z]/.test(last)
      && !NOT_GROUP[last.toLowerCase()] && !/^(s\d+(e\d+)?|e\d+)$/i.test(last)) return last;
  }
  return null;
}

function parseRelease(title, categories) {
  var cleaned = cleanTitle(title);
  var t = cleaned.replace(/[._]/g, ' ');
  var resolution = detectResolution(t, categories || []);
  var source = detectSource(t);
  return {
    resolution: resolution,
    source: source,
    sourceLabel: SOURCE_LABEL[source],
    hdr: detectHdr(t),
    codec: detectCodec(t),
    tenBit: /\b10[- ]?bit\b/i.test(t),
    audio: detectAudio(cleaned.replace(/_/g, ' ')),
    multiAudio: /\b(dual|multi|2audio|dual[- ]audio)\b/i.test(t),
    group: detectGroup(cleaned),
    resRank: RES_RANK[resolution],
    sourceRank: SOURCE_RANK[source]
  };
}

var LANGS = {
  czech: ['cs', '🇨🇿'], slovak: ['sk', '🇸🇰'], english: ['en', '🇬🇧'], german: ['de', '🇩🇪'],
  french: ['fr', '🇫🇷'], spanish: ['es', '🇪🇸'], italian: ['it', '🇮🇹'], portuguese: ['pt', '🇵🇹'],
  polish: ['pl', '🇵🇱'], hungarian: ['hu', '🇭🇺'], russian: ['ru', '🇷🇺'], ukrainian: ['uk', '🇺🇦'],
  japanese: ['ja', '🇯🇵'], chinese: ['zh', '🇨🇳'], cantonese: ['zh', '🇨🇳'], mandarin: ['zh', '🇨🇳'],
  korean: ['ko', '🇰🇷'], dutch: ['nl', '🇳🇱'], swedish: ['sv', '🇸🇪'], norwegian: ['no', '🇳🇴'],
  danish: ['da', '🇩🇰'], finnish: ['fi', '🇫🇮'], turkish: ['tr', '🇹🇷'], greek: ['el', '🇬🇷'],
  romanian: ['ro', '🇷🇴'], bulgarian: ['bg', '🇧🇬'], croatian: ['hr', '🇭🇷'], serbian: ['sr', '🇷🇸'],
  slovenian: ['sl', '🇸🇮'], arabic: ['ar', '🇸🇦'], hebrew: ['he', '🇮🇱'], hindi: ['hi', '🇮🇳'],
  thai: ['th', '🇹🇭'], vietnamese: ['vi', '🇻🇳'], indonesian: ['id', '🇮🇩'], malay: ['ms', '🇲🇾'],
  estonian: ['et', '🇪🇪'], latvian: ['lv', '🇱🇻'], lithuanian: ['lt', '🇱🇹'],
  icelandic: ['is', '🇮🇸'], persian: ['fa', '🇮🇷'], macedonian: ['mk', '🇲🇰'], tamil: ['ta', '🇮🇳'],
  telugu: ['te', '🇮🇳'], filipino: ['tl', '🇵🇭']
};

function normalizeLanguages(names) {
  var out = [];
  var seen = {};
  (names || []).forEach(function (raw) {
    var base = String(raw).replace(/\(.*?\)/g, '').trim().toLowerCase();
    var hit = LANGS[base];
    if (!hit || seen[hit[0]]) return;
    seen[hit[0]] = true;
    out.push({ code: hit[0], flag: hit[1] });
  });
  return out;
}

function titleLanguageHints(title) {
  var t = title.replace(/[._\-[\]()]/g, ' ');
  var czSubs = /\b(cz|cze|czech)\s*(sub|subs|tit|titulky|subtitles?)\b/i.test(t);
  var czAny = /\b(cz|cze|czech|cesky|dabing)\b/i.test(t);
  return { czAudio: czAny && !czSubs, czSubs: czSubs, skAudio: /\b(svk|slovak)\b|\bsk\s*dab/i.test(t) };
}

// ---------------------------------------------------------------- streams

function formatSize(bytes) {
  if (!bytes) return '?';
  if (bytes >= GB) return (bytes / GB).toFixed(bytes >= 10 * GB ? 1 : 2) + ' GB';
  return Math.round(bytes / (1024 * 1024)) + ' MB';
}

function formatAge(ms, now) {
  if (!ms) return null;
  var days = Math.floor((now - ms) / 86400000);
  if (days < 1) return 'today';
  if (days < 60) return days + ' d';
  if (days < 730) return Math.round(days / 30) + ' mo';
  return Math.round(days / 365) + ' y';
}

var RES_LABEL = { '2160p': '2160p', '1080p': '1080p', '720p': '720p', sd: 'SD', unknown: '' };

function matchesRequest(item, req) {
  if (req.type === 'movie') return item.imdb === null || item.imdb === req.imdbNum;
  if (item.season !== null && item.season !== req.season) return false;
  if (item.episode !== null) return item.episode === req.episode;
  var s = String(req.season).padStart(2, '0');
  var e = String(req.episode).padStart(2, '0');
  return new RegExp('(?:^|[^a-z0-9])s' + s + '[ ._-]?e' + e + '(?![0-9]|[ ._-]?e\\d)', 'i').test(item.title);
}

// A season pack with the requested episode: the season without an episode
// (S04, Season 4, S04.Complete) or a range of seasons that has it (S01-S08).
function packMatches(item, req) {
  if (req.type === 'movie' || item.episode !== null) return false;
  var t = cleanTitle(item.title).replace(/[._]/g, ' ');
  // An episode, a range of episodes or a part of the season is not the whole season.
  if (/(?:^|[^a-z0-9])s\d{1,3}[ -]?e\d|(?:^|[^a-z0-9])\d{1,2}x\d{2}(?!\d)|\b(?:ep|episode)[ .]?\d/i.test(t)) return false;
  var range = t.match(/(?:^|[^a-z0-9])s(\d{1,2})[ ]?-[ ]?s?(\d{1,2})(?![0-9])/i);
  if (range) return req.season >= parseInt(range[1], 10) && req.season <= parseInt(range[2], 10);
  if (item.season !== null && item.season !== req.season) return false;
  return new RegExp('(?:^|[^a-z0-9])(?:s0*' + req.season + '|season ?0*' + req.season + ')(?![0-9])', 'i').test(t);
}

// The episode's file in a pack, as `fileMustInclude` (a case-insensitive regex in Nuvio).
function episodePattern(req) {
  var s = String(req.season), e = String(req.episode);
  return '(?:^|[^a-z0-9])s0*' + s + '[ ._-]?e0*' + e + '(?![0-9])|(?:^|[^0-9])0*' + s + 'x0*' + e + '(?![0-9])';
}

// One upload: the same release name and size (in 20 MB steps).
function releaseKey(it) { return cleanTitle(it.title).toLowerCase() + '|' + Math.round(it.size / (20 * 1024 * 1024)); }

function dedupe(items) {
  var keyOf = releaseKey;
  var best = {};
  items.forEach(function (it) {
    var k = keyOf(it);
    if (!best[k] || it.grabs > best[k].grabs) best[k] = it;
  });
  return items.filter(function (it) { return best[keyOf(it)] === it; });
}

// Other preferred languages in release names: audio, or subtitles when
// followed by "subs" (GERMAN.SUBBED, NLSubs).
var LANG_WORDS = {
  de: 'german|deutsch|ger', fr: 'french|truefrench|vff|vfq|vf2|vfi', es: 'spanish|castellano|espanol|latino|spa',
  it: 'italian|ita', pl: 'polish|pldub|pl', hu: 'hungarian|hun', nl: 'dutch|flemish|nl',
  pt: 'portuguese|dublado|ptbr|pt br|por', ru: 'russian|rus', ja: 'japanese|jpn|jap'
};

function otherLanguageHints(title, code) {
  var words = LANG_WORDS[code];
  if (!words) return { audio: false, subs: false };
  var t = title.replace(/[._\-[\]()]/g, ' ');
  var subs = new RegExp('\\b(?:' + words + ')\\s*(?:sub|subs|subbed|subtitles?)\\b', 'i').test(t);
  var any = new RegExp('\\b(?:' + words + ')\\b', 'i').test(t);
  return { audio: any && !subs, subs: subs };
}

var CODE_FLAG = {};
Object.keys(LANGS).forEach(function (name) { if (!CODE_FLAG[LANGS[name][0]]) CODE_FLAG[LANGS[name][0]] = LANGS[name][1]; });

function enrich(item, preferLang) {
  var rel = parseRelease(item.title, item.categories);
  var hints = titleLanguageHints(item.title);
  var audio = normalizeLanguages(item.languages);
  var subs = normalizeLanguages(item.subs);
  var has = function (list, code) { return list.some(function (l) { return l.code === code; }); };
  var add = function (list, code, flag) { if (!has(list, code)) list.push({ code: code, flag: flag }); };
  if (hints.czAudio) add(audio, 'cs', '🇨🇿');
  if (hints.czSubs) add(subs, 'cs', '🇨🇿');
  if (hints.skAudio) add(audio, 'sk', '🇸🇰');
  var czAudio = has(audio, 'cs') || has(audio, 'sk');
  var czSubs = has(subs, 'cs') || has(subs, 'sk');
  var e = { item: item, rel: rel, audio: audio, subs: subs, czScore: czAudio ? 3 : czSubs ? 2 : 0, czAudio: czAudio, czSubs: czSubs, langScore: 0 };
  if (preferLang && preferLang !== 'cs') {
    var other = otherLanguageHints(item.title, preferLang);
    if (other.audio) add(audio, preferLang, CODE_FLAG[preferLang] || '');
    if (other.subs) add(subs, preferLang, CODE_FLAG[preferLang] || '');
    e.prefAudio = has(audio, preferLang);
    e.prefLang = preferLang;
    e.langScore = e.prefAudio ? 3 : has(subs, preferLang) ? 2 : 0;
  }
  return e;
}

// Czech/Slovak keeps its own score (Titulky.com marks raise it after the search).
function langScore(e, preferLang) {
  return preferLang === 'cs' ? e.czScore : preferLang ? e.langScore : 0;
}

// The standard order: preferred language, resolution, source, a single
// episode before a pack of the same kind, size, grabs.
function compare(a, b, preferLang) {
  if (preferLang === true) preferLang = 'cs';
  return (langScore(b, preferLang) - langScore(a, preferLang))
    || b.rel.resRank - a.rel.resRank
    || b.rel.sourceRank - a.rel.sourceRank
    || (a.pack ? 1 : 0) - (b.pack ? 1 : 0)
    || b.item.size - a.item.size
    || b.item.grabs - a.item.grabs;
}

var FLAG_PRIORITY = ['cs', 'sk', 'en'];
function flags(list, max) {
  max = max || 6;
  var rank = function (l) { var i = FLAG_PRIORITY.indexOf(l.code); return i === -1 ? FLAG_PRIORITY.length : i; };
  var sorted = list.slice().sort(function (a, b) { return rank(a) - rank(b); });
  var shown = sorted.slice(0, max).map(function (l) { return l.flag; }).join('');
  return list.length > max ? shown + ' +' + (list.length - max) : shown;
}

function describe(e, now) {
  var item = e.item, rel = e.rel;
  var lines = [cleanTitle(item.title) || item.title];
  var video = [rel.sourceLabel, rel.codec, rel.tenBit ? '10bit' : null].concat(rel.hdr).filter(Boolean).join(' · ');
  var tech = [video ? '🎞 ' + video : null, rel.group ? '👥 ' + rel.group : null].filter(Boolean).join('   ');
  if (tech) lines.push(tech);
  var sound = [rel.audio, e.audio.length ? flags(e.audio) : null, rel.multiAudio && e.audio.length < 2 ? 'MULTI' : null].filter(Boolean).join(' ');
  var langLine = [sound ? '🔊 ' + sound : null, e.subs.length ? '💬 ' + flags(e.subs) : null].filter(Boolean).join('   ');
  if (langLine) lines.push(langLine);
  if (e.czAudio || e.czSubs) lines.push(e.czAudio ? '🇨🇿 CZ/SK audio' : '🇨🇿 CZ/SK subtitles');
  else if (e.langScore) lines.push((CODE_FLAG[e.prefLang] || '') + ' ' + PREF_LANG_NAMES[e.prefLang] + (e.prefAudio ? ' audio' : ' subtitles'));
  if (e.pack) lines.push('📦 Season pack — Nuvio plays only the episode from it');
  if (e.item.via) lines.push('🔗 ' + e.item.via + ' via ' + e.indexer.name);
  // Text, not flags: AIOStreams reads flags in the description as audio languages.
  if (e.tsubs) lines.push('Titulky.com: ' + titulkyLanguages(e.tsubs) + ' subs · ' + (e.tGroup ? 'match release group + source' : 'match source'));
  var age = formatAge(item.pubDate, now);
  lines.push(['💾 ' + formatSize(item.size), age ? '📅 ' + age : null, item.grabs ? '⬇ ' + item.grabs : null].filter(Boolean).join('   '));
  return lines.join('\n');
}

function selectEntries(items, req, settings) {
  var maxGb = req.type === 'movie' ? settings.maxMovieGb : settings.maxEpisodeGb;
  var allowed = {};
  settings.res.concat(['unknown']).forEach(function (r) { allowed[r] = true; });
  var enriched = [];
  dedupe(items).forEach(function (it) {
    if (it.password !== 0) return;
    if (it.byTitle && !titleMatches(it.title, req.info, req)) return;
    var pack = false;
    if (!matchesRequest(it, req)) {
      if (!(settings.seasonPacks && packMatches(it, req))) return;
      pack = true;
    }
    // The size limit is for one episode; Nuvio downloads only the episode from a pack.
    if (!pack && maxGb && it.size > maxGb * GB) return;
    var e = enrich(it, settings.preferLang);
    e.pack = pack;
    if (settings.hideCam && e.rel.source === 'cam') return;
    if (!allowed[e.rel.resolution]) return;
    enriched.push(e);
  });
  var ranked = rankEntries(enriched, req, settings);
  return ranked.slice(0, settings.max);
}

// ---------------------------------------------------------------- order presets

// Standard is the order Usenet Direct always had. The others follow Nuvio on
// Android TV's presets (quality tiers inspired by Tam-Taro, release groups as
// in TRaSH Guides' tiers): tier, rule score, preferred size, and at most a few
// releases of one resolution and source at the top, so the list has choice.
var SORT_PRESETS = {
  standard: { label: 'Standard — resolution, source, size' },
  balanced: { label: 'Balanced — good groups, sensible sizes', tiers: 'quality', movieGb: 30, episodeGb: 5, top: 3 },
  best: { label: 'Best quality — remux and top encodes first', tiers: 'quality', top: 4 },
  smaller: { label: 'Smaller files — 1080p WEB first, HEVC', tiers: 'smaller', movieGb: 12, episodeGb: 2, top: 2, efficient: true },
  sdr: { label: '1080p SDR — for TVs without HDR', tiers: 'sdr', movieGb: 12, episodeGb: 2, top: 2, sdr: true }
};
var SORT_OPTIONS = Object.keys(SORT_PRESETS).map(function (k) { return { label: SORT_PRESETS[k].label, value: k }; });

var HD_SOURCES = ['remux', 'bluray', 'webdl', 'webrip', 'hdtv'];
var QUALITY_TIERS = [
  [['2160p'], ['remux']], [['2160p'], ['bluray']], [['1080p'], ['remux']], [['2160p'], ['webdl']], [['2160p'], ['webrip']],
  [['1080p'], ['bluray']], [['1080p'], ['webdl']], [['1080p'], ['webrip']], [['720p'], HD_SOURCES], [['2160p', '1080p'], HD_SOURCES]
];
var TIERS = {
  quality: QUALITY_TIERS,
  smaller: [
    [['1080p'], ['webdl']], [['1080p'], ['webrip']], [['1080p'], ['bluray']], [['2160p'], ['webdl']], [['2160p'], ['webrip']],
    [['720p'], HD_SOURCES], [['1080p'], ['remux']], [['2160p'], ['bluray']], [['2160p'], ['remux']]
  ],
  sdr: [[['1080p'], ['webdl']], [['1080p'], ['bluray']], [['1080p'], ['webrip']], [['720p'], ['webdl', 'bluray', 'webrip', 'hdtv']]].concat(QUALITY_TIERS)
};

function groupList(text) {
  var out = {};
  text.split(',').forEach(function (g) { out[g.trim().toLowerCase()] = true; });
  return out;
}
var GROUP_RULES = [
  [['remux'], groupList('3L,ATELiER,BiZKiT,BLURANiUM,BMF,CiNEPHiLES,FraMeSToR,PiRAMiDHEAD,PmP,WiLDCAT,ZQ'), 300],
  [['remux'], groupList('NCmt,playBD,SiCFoI,SURFINBIRD,TEPES'), 200],
  [['remux'], groupList('12GaugeShotgun,decibeL,EPSiLON,HiFi,iFT,KRaLiMaRKo,NTb,PTP,SumVision,TOA,TRiToN'), 100],
  [['webdl', 'webrip'], groupList('ABBIE,AJP69,APEX,PAXA,PEXA,XEPA,BLUTONiUM,BYNDR,CMRG,CRFW,CRUD,FLUX,GNOME,HONE,KiNGS,Kitsune,MADSKY,NOSiViD,NTb,NTG,RAWR,SiC,TEPES,TheFarm,ZoroSenpai'), 300],
  [['webdl', 'webrip'], groupList('dB,Flights,MiU,monkee,MZABI,PHOENiX,playWEB,SbR,SMURF,TOMMY,XEBEC,4KBEC,CEBEX'), 200],
  [['webdl', 'webrip'], groupList('BLOOM,Dooky,GNOMiSSiON,NINJACENTRAL,NPMS,ROCCaT,SiGMA,SLiGNOME,SwAgLaNdEr'), 100],
  [['bluray'], groupList('ATELiER,BBQ,BMF,c0kE,Chotab,CRiSC,CtrlHD,D-Z0N3,Dariush,decibeL,DON,EbP,EDPH,Geek,LolHD,NCmt,PTer,TayTO,TDD,TnP,VietHD,ZQ,ZoroSenpai,MainFrame,W4NK3R'), 250]
];
var COMPRESSED_GROUPS = groupList('aXXo,MeGusta,mSD,mHD,nHD,nSD,YIFY,YTS');
var UPSCALE_RE = /(?:^|[ ._-])(?:upscaled?|ai[ ._-]?enhanced|ai[ ._-]?upscale)(?:$|[ ._-])/i;
var REPACK_RE = /(?:^|[ ._-])(?:repack[0-9]*|proper[0-9]*)(?:$|[ ._-])/i;

function tierOf(rel, table) {
  for (var i = 0; i < table.length; i++) {
    if (table[i][0].indexOf(rel.resolution) >= 0 && table[i][1].indexOf(rel.source) >= 0) return i;
  }
  return table.length + (4 - (rel.resRank || 0));
}

function isCompressed(e) { return Boolean(e.rel.group && COMPRESSED_GROUPS[e.rel.group.toLowerCase()]); }
function isUpscale(e) { return UPSCALE_RE.test(e.item.title); }

function ruleScore(e, preset) {
  var rel = e.rel, title = e.item.title, score = 0;
  var group = rel.group ? rel.group.toLowerCase() : '';
  if (group) {
    for (var i = 0; i < GROUP_RULES.length; i++) {
      if (GROUP_RULES[i][0].indexOf(rel.source) >= 0 && GROUP_RULES[i][1][group]) { score += GROUP_RULES[i][2]; break; }
    }
  }
  if (isCompressed(e)) score -= 1000;
  if (isUpscale(e)) score -= 500;
  if (REPACK_RE.test(title)) score += 15;
  if (rel.hdr.indexOf('DV') >= 0 && rel.hdr.length > 1) score += 10;
  if (/atmos|truehd|dts-hd/i.test(rel.audio || '')) score += 10;
  if (preset.efficient && (rel.codec === 'HEVC' || rel.codec === 'AV1')) score += 30;
  if (preset.sdr) {
    if ((rel.resolution === '1080p' || rel.resolution === '720p') && !rel.hdr.length) score += 3000;
    if (rel.codec === 'AVC') score += 30;
    if (/^(?:AAC|DD\+)/.test(rel.audio || '')) score += 20;
  }
  return score;
}

function rankEntries(entries, req, settings) {
  var preset = SORT_PRESETS[settings.sort] || SORT_PRESETS.standard;
  var lang = settings.preferLang;
  if (!preset.tiers) return entries.slice().sort(function (a, b) { return compare(a, b, lang); });
  // Heavily compressed groups and labelled upscales go only while at least 5 others are left.
  var clean = entries.filter(function (e) { return !isCompressed(e) && !isUpscale(e); });
  var list = clean.length >= 5 ? clean : entries.slice();
  var table = TIERS[preset.tiers];
  var target = (req.type === 'movie' ? preset.movieGb : preset.episodeGb) || 0;
  list.forEach(function (e) {
    e.tier = tierOf(e.rel, table);
    e.score = ruleScore(e, preset);
    // A pack's size isn't one episode's: it sorts after the sized releases of its tier.
    e.sizeGap = e.pack ? Infinity : target ? Math.abs(e.item.size / GB - target) : -e.item.size;
  });
  var bySize = function (a, b) {
    if (a.sizeGap === b.sizeGap) return 0;
    if (a.sizeGap === Infinity) return 1;
    if (b.sizeGap === Infinity) return -1;
    return a.sizeGap - b.sizeGap;
  };
  list.sort(function (a, b) {
    return (langScore(b, lang) - langScore(a, lang))
      || (preset.sdr ? b.score - a.score || a.tier - b.tier : a.tier - b.tier || b.score - a.score)
      || bySize(a, b)
      || b.item.grabs - a.item.grabs;
  });
  // Choice at the top: the first few of each resolution and source lead, the rest follow in order.
  var counts = {}, lead = [], rest = [];
  list.forEach(function (e) {
    var bucket = e.rel.resolution + '|' + e.rel.source;
    counts[bucket] = (counts[bucket] || 0) + 1;
    (counts[bucket] <= preset.top ? lead : rest).push(e);
  });
  return lead.concat(rest);
}

function toStream(e, now, req) {
  var res = RES_LABEL[e.rel.resolution];
  var mark = e.tsubs ? e.tsubs.replace(/\s+/g, '') : '';
  var second = [res, e.czAudio ? '🇨🇿' : null, e.pack ? '📦 pack' : null].filter(Boolean).join(' ');
  if (mark) second = (second ? second + ' · ' : '') + mark;
  // NZBHydra2/Prowlarr: the indexer behind it, with the aggregator's name.
  var source = e.item.via ? e.item.via + ' (' + e.indexer.name + ')' : e.indexer.name;
  var name = ['UD · ' + source, second].filter(Boolean).join('\n');
  var stream = {
    name: name,
    description: '🔎 ' + source + '\n' + describe(e, now),
    quality: res || undefined,
    size: formatSize(e.item.size),
    nzbUrl: buildUrl(e.indexer, { t: 'get', id: e.item.guid, apikey: e.indexer.key }),
    behaviorHints: {
      notWebReady: true,
      bingeGroup: 'usenet-direct|' + e.rel.resolution + '|' + e.rel.source + '|' + (e.rel.group || '') + (e.pack ? '|pack' : ''),
      // A pack's size is the whole season's: no videoSize, so nothing takes it for the episode.
      videoSize: e.pack ? undefined : e.item.size || undefined,
      filename: e.item.title,
      // AIOStreams reads this field (its Preferred expressions and formatter
      // can't see name/description), so the Titulky.com mark goes here too.
      indexer: (e.item.via || e.indexer.name) + (mark ? ' · ' + mark : '')
    }
  };
  // Nuvio Usenet plays the file of the pack that matches (case-insensitive regex).
  if (e.pack && req) stream.fileMustInclude = [episodePattern(req)];
  return stream;
}

// ---------------------------------------------------------------- Titulky.com

// CZ/SK subtitle marks from the Titulky.com add-on: release name → '👑 🇨🇿'
// (subtitles for the same release group and source), '🇨🇿🇸🇰' (same source)
// or nothing. The add-on answers only from subtitles it already has.
function titulkyRequest(body, timeoutMs) {
  var controller = new AbortController();
  var timer = setTimeout(function () { controller.abort(); }, timeoutMs);
  return fetch(TITULKY_FLAGS, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
    signal: controller.signal
  }).then(function (res) {
    if (!res.ok) {
      clearTimeout(timer);
      var retry = res.status === 429 ? parseInt(res.headers.get('retry-after'), 10) : NaN;
      var err = new Error('HTTP ' + res.status + (res.status === 429 ? ' (rate limit' + (retry > 0 ? ', retry in ' + retry + ' s' : '') + ')'
        : res.status === 401 ? ' (wrong API key)' : res.status === 503 ? ' (the API is off)' : ''));
      if (retry > 0) err.retryAfter = retry;
      throw err;
    }
    return res.json().then(function (data) {
      clearTimeout(timer);
      return data && data.flags && typeof data.flags === 'object' ? data.flags : {};
    });
  }, function (e) {
    clearTimeout(timer);
    throw new Error(e && e.name === 'AbortError' ? 'timed out' : String((e && e.message) || e));
  });
}

function hashText(text) {
  var h = 5381;
  for (var i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// The last few answers live in one localStorage entry, so they can't pile up.
function titulkyRecent() {
  var recent = cacheGet('titulky:recent');
  return recent && typeof recent === 'object' ? recent : {};
}

function rememberTitulky(key, flags) {
  var recent = titulkyRecent();
  var now = Date.now();
  recent[key] = { at: now, flags: flags };
  var keys = Object.keys(recent)
    .filter(function (k) { return now - recent[k].at < TITULKY_TTL; })
    .sort(function (a, b) { return recent[b].at - recent[a].at; })
    .slice(0, TITULKY_REMEMBER);
  var kept = {};
  keys.forEach(function (k) { kept[k] = recent[k]; });
  cacheSet('titulky:recent', kept, TITULKY_TTL);
}

async function titulkyFlags(req, names) {
  if (!names.length) return { flags: {} };
  if (cacheGet('titulky:down')) return { flags: {}, error: 'unavailable, retry in a few minutes' };
  var key = req.imdb + ':' + (req.season || '') + ':' + (req.episode || '') + ':' + hashText(names.join('\n'));
  var hit = titulkyRecent()[key];
  if (hit && Date.now() - hit.at < TITULKY_TTL) return { flags: hit.flags, cached: true };
  try {
    var flags = await titulkyRequest({ imdb: req.imdb, season: req.season, episode: req.episode, names: names }, TITULKY_TIMEOUT);
    rememberTitulky(key, flags);
    return { flags: flags };
  } catch (e) {
    // Offline, slow or over the rate limit: no marks for a while instead of a
    // one-second wait on every search (429 → as long as Retry-After says).
    cacheSet('titulky:down', true, e.retryAfter ? Math.min(e.retryAfter, 600) * 1000 : TITULKY_DOWN_TTL);
    return { flags: {}, error: e.message };
  }
}

function titulkyLanguages(mark) {
  var langs = [];
  if (mark.indexOf('🇨🇿') >= 0) langs.push('CZ');
  if (mark.indexOf('🇸🇰') >= 0) langs.push('SK');
  return langs.length ? langs.join('+') : 'CZ/SK';
}

// Marks the entries and lifts them in the Czech/Slovak order: audio first, then
// subtitles in the release or for the same group, then for the same source.
async function addTitulkyMarks(entries, req) {
  var names = [];
  var seen = {};
  entries.forEach(function (e) {
    var n = e.item.title;
    if (n && !seen[n] && names.length < TITULKY_MAX_NAMES) { seen[n] = true; names.push(n); }
  });
  var started = Date.now();
  var result = await titulkyFlags(req, names);
  var marked = 0;
  entries.forEach(function (e) {
    var mark = result.flags[e.item.title];
    if (typeof mark !== 'string' || !mark.trim()) return;
    e.tsubs = mark.trim();
    e.tGroup = e.tsubs.indexOf('👑') >= 0;
    e.czScore = Math.max(e.czScore, e.tGroup ? 2 : 1);
    marked++;
  });
  return 'Titulky ' + (result.error ? '✕ ' + result.error
    : marked + '/' + names.length + (result.cached ? ' (cache)' : ' (' + (Date.now() - started) + ' ms)'));
}

// ---------------------------------------------------------------- entry points

async function getStreams(tmdbId, mediaType, season, episode, context) {
  var started = Date.now();
  var settings = readSettings(typeof SCRAPER_SETTINGS === 'object' ? SCRAPER_SETTINGS : {});
  if (!settings.indexers.length) {
    console.warn('Usenet Direct: no indexer key set — open the provider settings.');
    return [];
  }
  if (!settings.stats) localStorage.removeItem('stats');
  var isSeries = mediaType === 'tv' || mediaType === 'series';
  var imdb = (context && context.imdbId) || (/^tt\d+$/i.test(String(tmdbId)) ? String(tmdbId) : null);
  var anime = !imdb && (animeId(context && context.videoId) || animeId(tmdbId));
  if (anime) {
    console.warn('Usenet Direct: ' + ((context && context.videoId) || tmdbId) + ' is an anime id Nuvio did not convert to IMDb. '
      + 'Keep Convert IDs for Other Add-ons on (Settings › Integrations › Anime Integrations); older Nuvio versions '
      + 'also need the source\'s integration on (Kitsu for kitsu: ids).');
    return [];
  }
  if (!imdb) {
    console.warn('Usenet Direct: no IMDb id for ' + tmdbId + ' — indexers search by IMDb.');
    return [];
  }
  if (isSeries && (season == null || episode == null)) return [];
  var req = {
    type: isSeries ? 'series' : 'movie',
    imdb: imdb,
    imdbNum: parseInt(imdb.replace(/^tt/i, ''), 10),
    season: isSeries ? Number(season) : null,
    episode: isSeries ? Number(episode) : null,
    info: null
  };

  var showPromise = null;
  var getShow = function () {
    if (!showPromise) showPromise = tvmazeLookup(imdb);
    return showPromise;
  };
  // Title and year for the title search: Cinemeta, else the TVmaze name.
  var titlePromise = null;
  var getTitle = function () {
    if (!titlePromise) {
      titlePromise = titleInfo(imdb, req.type).then(async function (info) {
        if (!info && isSeries) {
          var show = await getShow();
          if (show && show.name) info = { name: show.name, year: null };
        }
        req.info = info;
        return info;
      });
    }
    return titlePromise;
  };
  var ctx = { settings: settings, getShow: getShow, getTitle: getTitle };

  // Apple TV: show each indexer's results as soon as it answers; the sorted
  // list returned at the end replaces them.
  var emit = context && typeof context.emit === 'function' ? context.emit : null;

  var searchOne = async function (indexer) {
    try {
      var r = req.type === 'movie'
        ? await searchMovie(indexer, req, ctx)
        : await searchEpisode(indexer, req, ctx);
      // Title results (also from the cache) are checked against the title and year.
      if (r.items.some(function (it) { return it.byTitle; })) await getTitle();
      if (emit && settings.indexers.length > 1) {
        var found = selectEntries(r.items, req, settings);
        if (found.length) {
          var at = Date.now();
          emit(found.map(function (e) { e.indexer = indexer; return toStream(e, at, req); }));
        }
      }
      return { indexer: indexer, items: r.items, via: r.via };
    } catch (e) {
      var message = e instanceof NewznabError ? e.description + ' (' + e.code + ')' : String((e && e.message) || e);
      return { indexer: indexer, items: [], error: message };
    }
  };

  // Priorities: the same priority at once, the next one only while fewer than
  // `fallbackMin` usable results (after filters) have been found.
  var levels = [];
  settings.indexers.forEach(function (ix) { if (levels.indexOf(ix.priority) < 0) levels.push(ix.priority); });
  levels.sort(function (a, b) { return a - b; });
  var groups = [];
  var skipped = [];
  var all = [];
  // Another indexer lists the same upload under its own URL: shown once, from
  // the first indexer (by priority, then settings order), so the list has no
  // twins and Nuvio's automatic fallback doesn't try one upload twice.
  var shown = {};
  var twins = 0;
  for (var li = 0; li < levels.length; li++) {
    var tier = settings.indexers.filter(function (ix) { return ix.priority === levels[li]; });
    if (li > 0 && all.length >= settings.fallbackMin) {
      tier.forEach(function (ix) { skipped.push(ix); });
      continue;
    }
    var found = await Promise.all(tier.map(searchOne));
    found.forEach(function (g) {
      g.priority = levels[li];
      groups.push(g);
      selectEntries(g.items, req, settings).forEach(function (e) {
        var key = releaseKey(e.item);
        if (shown[key]) { twins++; return; }
        shown[key] = true;
        e.indexer = g.indexer;
        all.push(e);
      });
    });
  }

  var now = Date.now();
  all = rankEntries(all, req, settings);

  var titulkyNote = '';
  if (settings.titulkySubs && all.length) {
    titulkyNote = ' · ' + await addTitulkyMarks(all, req);
    all = rankEntries(all, req, settings);
  }

  var one = function (g) {
    return g.indexer.name + ' ' + (g.error ? '✕ ' + g.error : g.items.length + (g.via ? ' [' + g.via + ']' : ''));
  };
  // More priorities: "P1: altHUB 0 → P2: DrunkenSlug 7"; unused ones "P2: — (DrunkenSlug)".
  var per = levels.length > 1
    ? levels.map(function (p) {
      var ran = groups.filter(function (g) { return g.priority === p; });
      return 'P' + p + ': ' + (ran.length ? ran.map(one).join(', ')
        : '— (' + skipped.filter(function (ix) { return ix.priority === p; }).map(function (ix) { return ix.name; }).join(', ') + ')');
    }).join(' → ')
    : groups.map(one).join(', ');
  var packs = all.filter(function (e) { return e.pack; }).length;
  console.log('Usenet Direct ' + (req.type === 'movie' ? imdb : imdb + ' S' + req.season + 'E' + req.episode)
    + ' → ' + all.length + (packs ? ' (' + packs + ' packs)' : '') + (twins ? ' (' + twins + ' twins hidden)' : '') + (settings.sort !== 'standard' ? ' [' + settings.sort + ']' : '')
    + ' · ' + per + titulkyNote + ' · ' + (Date.now() - started) + ' ms');

  return all.map(function (e) { return toStream(e, now, req); });
}

// Apple TV extension: Settings → provider → Verify.
async function onVerify(rawSettings) {
  var settings = readSettings(rawSettings || (typeof SCRAPER_SETTINGS === 'object' ? SCRAPER_SETTINGS : {}));
  if (!settings.indexers.length) return { ok: false, message: 'Enter the API key of at least one indexer.' };
  var results = await Promise.all(settings.indexers.map(async function (indexer) {
    try {
      var caps = parseCaps(await request(indexer, { t: 'caps', apikey: indexer.key }, 10000));
      cacheSet('caps:' + indexer.url, caps, CAPS_TTL);
      var ids = caps.tvParams.filter(function (p) { return /imdbid|tvdbid|tvmazeid/.test(p); });
      var aggregator = /hydra|prowlarr/i.test(caps.server || '') ? caps.server.replace(/\s+/g, ' ').trim() + ', ' : '';
      return { ok: true, text: indexer.name + ' ✓' + (ids.length || aggregator ? ' (' + aggregator + (ids.length ? 'series by ' + ids.join(', ') : 'no series ids') + ')' : '') };
    } catch (e) {
      var message = e instanceof NewznabError ? e.description + ' (' + e.code + ')' : String((e && e.message) || e);
      return { ok: false, text: indexer.name + ' ✕ ' + message };
    }
  }));
  var usedPrio = {};
  settings.indexers.forEach(function (ix) { usedPrio[ix.priority] = true; });
  if (Object.keys(usedPrio).length > 1) {
    results.forEach(function (r, i) {
      var p = settings.indexers[i].priority;
      r.text = r.text.replace(settings.indexers[i].name, settings.indexers[i].name + ' (P' + p + ')');
    });
  }
  if (settings.titulkySubs) {
    try {
      await titulkyRequest({ imdb: 'tt0281364', season: null, episode: null, names: ['Wasabi.2001.720p.BluRay.x264-PimpRG'] }, 8000);
      localStorage.removeItem('titulky:down');
      results.push({ ok: true, text: 'Titulky.com ✓' });
    } catch (e) {
      results.push({ ok: false, text: 'Titulky.com ✕ ' + e.message });
    }
  }
  return {
    ok: results.every(function (r) { return r.ok; }),
    message: results.map(function (r) { return r.text; }).join(' · ')
  };
}

module.exports = { getStreams: getStreams, onSettings: onSettings, onVerify: onVerify };

# Nuvio plugins for Apple TV

Plugin repository for Nuvio on Apple TV (the NuvioTVOS fork with plugin support),
and the documentation of what plugins can do there.
Install it in **Settings → Integrations → Plugins → Repository URL**:

```
https://raw.githubusercontent.com/david325345/nuvio-plugins/main/manifest.json
```

The repository list syncs with your Nuvio account, so adding it on nuvio.tv works too.

### Set up from a computer

Typing API keys with the Siri Remote is slow. In **Settings → Integrations →
Plugins → Set Up from a Computer** the Apple TV shows an address and a QR code;
open it in a browser on a computer or phone on the same network to add
repositories, enter provider settings, run a test search and read the logs.
The page works only while that screen is open on the TV (and stops after 15
minutes without use), and saved keys are never shown in full. With **Keep the
Same Address** the address doesn't change between visits, so you can bookmark
it (give the Apple TV a fixed IP address in your router too); **New Address**
changes the code in it.

## Usenet Direct

Searches Newznab indexers (NZBHydra2 and Prowlarr too) for movies and episodes by
IMDb id, or by title when the id finds nothing, and returns streams with `nzbUrl`,
which **Nuvio Usenet** plays straight from your usenet server (servers are set in
Settings → Usenet). Season packs work too, and anime through Nuvio's id conversion. Everything runs on the Apple
TV: your indexer keys never leave it except to the indexer itself.

| | |
|---|---|
| **Indexers** | NZBGeek, altHUB, Usenet-Crawler, DogNZB, NinjaCentral, DrunkenSlug and up to 10 custom Newznab indexers (name, API URL, key, priority). **Custom indexers** sets how many custom slots the form shows (default 1; save and open the settings again to get the new fields). Every indexer with a key is searched at once, unless you give them priorities. |
| **Priorities** | Each indexer has a priority 1–3 (default 1 = all at once, as before). Indexers with the same priority are searched together; priority 2 is asked only when priority 1 found fewer usable results (after the filters) than **Try the next priority when fewer results than** (1 = nothing found, 3, 5, 10), and 3 only after 2. An error, a timeout or a used-up daily limit counts as nothing found. Good for free tiers: e.g. altHUB 1, DrunkenSlug (custom) 2. The log shows `P1: altHUB 0 → P2: DrunkenSlug 7`, an unused priority `P2: — (DrunkenSlug)`; **Verify** adds `(P1)`/`(P2)`. |
| **Movies** | `t=movie&imdbid=…&cat=2000`, up to 2 pages of 100. |
| **Series** | `imdbid` where the indexer supports it for TV, otherwise IMDb → TVmaze → `tvdbid`, then `tvmazeid`; at most 2 requests per indexer. |
| **Season packs** | On by default (**Season packs**). Beside the episode, one search for the whole season (`season` without `ep`, by the first id the indexer takes), kept for 6 hours, so the other episodes of the season don't ask again. Accepted: the season without an episode (`S04`, `Season 4`, `S04.Complete`) and ranges of seasons that have it (`S01-S08`); not episode ranges (`S04E01-E03`). The stream gets `fileMustInclude` with the episode (`S04E03`, `4x03`), so Nuvio Usenet plays only that file of the pack. Marked `📦 pack`; the episode size limit doesn't apply (Nuvio downloads one episode); a single episode goes before a pack of the same resolution and source. Packs with scrambled file names can't be played: Nuvio says the episode isn't in the pack. |
| **Title search** | On by default (**Search by title when the id finds nothing**). When the id search finds nothing, or the indexer can't search by id, one more request by title: name and year from Cinemeta (the TVmaze name for series), `q=` in the movie/TV search, or `t=search` with `Name S04E02` when that can't take a title. The release must start with the name, then the year (±1, movies) or the season, so other titles with the same words are dropped. |
| **Anime** | Through Nuvio: it asks plugins by the IMDb id with TheTVDB's season and episode for AniList, MyAnimeList and Kitsu titles, converted with its own offline tables (Fribb, anibridge; split cours and absolute numbering included), while **Convert IDs for Other Add-ons** is on (the default, Settings › Integrations › Anime Integrations). Older Nuvio versions convert only titles whose integration is on, so a `kitsu:` title from the Kitsu add-on with Nuvio's Kitsu off arrives unconverted: it is not searched, and the log says what to turn on. Releases named only with an absolute number (`Show - 05`) are not matched. |
| **NZBHydra2, Prowlarr** | Add them as a custom indexer (Hydra: `http://host:5076/api` and its API key; Prowlarr: one indexer's Newznab URL, `http://host:9696/1/api`, and Prowlarr's API key). The indexer behind each result (`hydraIndexerName`, `<prowlarrindexer>`) shows in the name (`UD · NZBgeek (Hydra)`), in the description and in `behaviorHints.indexer` for AIOStreams; the download still goes through Hydra/Prowlarr. **Verify** names it (`Hydra ✓ (NZBHydra2, series by imdbid, tvdbid)`). |
| **Cache** | In the plugin's `localStorage` on the Apple TV: indexer capabilities (`t=caps`) for a day, TVmaze for 90 days, search results for an hour (empty ones 15 min). Opening the same movie or episode again doesn't call the indexer. |
| **Results as they come** | With more than one indexer, each indexer's streams show as soon as it answers; the sorted list replaces them when all are done. In it, an upload that several indexers list (same release name and size) shows once, from the first indexer by priority and settings order (the log says `(2 twins hidden)`), so the list has no twins and Nuvio's automatic Usenet fallback doesn't try one upload twice. Each stream keeps a stable `nzbUrl` (the indexer's `t=get&id=…`) and the list stays in this order. |
| **Limits** | When an indexer reports its daily limit, it is skipped until midnight UTC (kept in `localStorage`, so restarting Nuvio doesn't reset it). `HTTP 429` without a daily-limit message (NZBHydra2, Prowlarr, Cloudflare) only pauses it for `Retry-After` (1 minute without it, at most 15 minutes). When a search response says the last allowed request was used (`newznab:apilimits` with `apicurrent` = `apimax`, sent by altHUB, DrunkenSlug and other nZEDb/Newznab+ sites), it is skipped right away instead of spending one more request on an error. |
| **Filtering and order** | No passworded releases, only the requested movie/episode (or its season pack), max resolution, size, CAM/TS. **Preferred language first** (Czech/Slovak by default; German, French, Spanish, Italian, Polish, Hungarian, Dutch, Portuguese, Russian, Japanese or none): its audio first, then its subtitles, from the indexer's language attributes and the release name. Then **Order**: *Standard* (resolution, source, size — as before), or Nuvio on Android TV's presets: *Balanced* (quality tiers, release-group scores from TRaSH Guides, sizes near 30 GB / 5 GB per episode), *Best quality* (remux and top encodes first), *Smaller files* (1080p WEB first, HEVC/AV1, near 12 GB / 2 GB), *1080p SDR* (720p–1080p without HDR/DV first, for TVs without HDR). The presets drop heavily compressed groups (YIFY, YTS…) and labelled upscales while at least 5 other results are left, and keep at most 2–4 releases of one resolution and source at the top, so the list starts with choice. |
| **CZ/SK subtitles from Titulky.com** | Optional (off by default). After the search, one request to the [Titulky.com add-on](https://stremio-titulky.freeddns.org) with the IMDb id, season/episode and the release names (no keys, nothing about you). It answers only from subtitles it already has: `👑 🇨🇿` = subtitles for the same release group and source, `🇨🇿🇸🇰` = for the same source. The mark goes after the resolution (`1080p · 👑🇨🇿`) with a text line in the description, and marked releases move up in the CZ/SK order. For AIOStreams it is also in `behaviorHints.indexer` (`NZBGeek · 👑🇨🇿`; plain `NZBGeek` without a mark), the field AIO reads for its Preferred expressions and formatter. The list waits at most 1 s; answers are kept for 10 minutes. The API allows 30 requests a minute per IP: over the limit (`429`) the marks pause for `Retry-After`, and if the add-on is down they pause for 2 minutes. |
| **Statistics** | On by default (**Indexer statistics**). At the top of the settings, one row per indexer with a key: requests, with results, empty, failed, releases and the average answer time for today and the last 30 days, the last problem, the pause, and the daily limit when the indexer reports it (`newznab:apilimits`; NZBGeek doesn't). Newer versions of Nuvio for Apple TV show it as one **Statistics** button that opens a window with a chart; the plugin sends the same numbers next to the text (`stats` of an `info` field). Only searches sent to the indexer count, not cached results or `t=caps`. Kept in `localStorage` on the Apple TV, without keys or addresses, and never sent anywhere; turning it off deletes them at the next search. Which streams played isn't known to a plugin. |
| **Settings** | Keys, custom indexers, resolution, results per indexer, size limits, season packs, title search, order, preferred language, CAM, Titulky.com, statistics. **Verify** checks the keys (`t=caps`) and, when it is on, the Titulky.com API. Settings from older versions keep working: *Czech/Slovak first* off becomes *No preference*. |

The plugin runs on Apple TV only (`supportedPlatforms: ["tvos"]`); Nuvio on
Android doesn't offer it because it can't play `nzbUrl` streams.

## CzechShare

Czech and Slovak movies, series and anime from **Webshare.cz** (your own account;
playing needs VIP), **Hellspy** (free, no account) and **Fastshare** (your own account;
playing needs unlimited downloads or credit) — turn on the ones you use. It has its
own repository link, so it is installed separately from Usenet Direct:

```
https://raw.githubusercontent.com/david325345/nuvio-plugins/main/czechshare/manifest.json
```

| | |
|---|---|
| **Search and parser** | The same as the [CzechShare add-on](https://github.com/david325345/webshare-stremio-docker): Czech/Slovak titles from TMDB and ČSFD, anime names from the NimeToDex indexer, file names checked against the title, year, season/episode and runtime; Czech/Slovak dubbing and subtitles first. With the same quality and language, Webshare comes first, then Fastshare, then Hellspy. The add-on's `lib/engine.js` is bundled into `czechshare/czechshare.js` by `czechshare/build.mjs`, so a parser fix in the add-on reaches the plugin with the next build. |
| **Sources** | Webshare and Fastshare are on when their login is filled in, Hellspy with its switch. All of them are searched at once. |
| **Ids** | `tt…` (movies and episodes), `kitsu:`, `anilist:` (anime), `csfd:` (titles only on ČSFD), and its own catalog items. |
| **Playing** | Links are made when a stream is played (`resolve`): Webshare's `file_link` from your own connection, Hellspy's MP4 conversion, Fastshare's link with a fresh session. Hellspy answers Czech and Slovak addresses only, which a TV at home has, so no proxy is needed. Hellspy's subtitles come with its streams. |
| **Catalogs** | "Webshare Hledat", "Hellspy Hledat" and "Fastshare Hledat" in Search (each can be turned off), with details of each file. |
| **Settings** | Webshare and Fastshare logins (kept in the Keychain), Hellspy on/off, the three catalogs, your own TMDB key (Nuvio's is used otherwise). **Verify** logs in and shows the VIP days / Fastshare's unlimited downloads or credit. |
| **Help improve search** | Off by default. When on, every search sends an anonymous record (the title searched for and the file names found, with the verdict) to the add-on's server, where the parser is fixed from them for everyone. Nothing about the user is sent or stored. |

The plugin's texts are in Czech, like the add-on's. It runs on Apple TV only.
Build: `npm install && node czechshare/build.mjs ../webshare-stremio-docker`.

## SKTorrent

Czech and Slovak torrents from **sktorrent.eu**, played through **Real-Debrid**
and/or **TorBox** (your own keys). Its own repository link:

```
https://raw.githubusercontent.com/david325345/nuvio-plugins/main/sktorrent/manifest.json
```

| | |
|---|---|
| **Search and parser** | The [SKTorrent add-on](https://github.com/david325345/sktorrent-realdebrid-docker)'s own code (`lib/`: search, title matching, ČSFD checks, ordering, playing), bundled into `sktorrent/sktorrent.js` by `sktorrent/build.mjs`. A parser fix in the add-on reaches the plugin with the next build. |
| **Ids** | `tt…` (movies and episodes), `csfd:` (titles only on ČSFD), and its own catalog items. |
| **Playing** | Links are made when a stream is played (`resolve`): the torrent is added to Real-Debrid/TorBox and the right file unrestricted, from your own connection. A torrent still downloading plays the add-on's info video. Each stream list gets its own mark, so a torrent that was downloading is resolved again the next time the streams are opened (Nuvio keeps a resolved link for 10 minutes). |
| **SKT login** | Optional (more content). The plugin logs in with your name and password and keeps the cookies; **Verify** checks the keys and the login. |
| **Catalog** | "SKTorrent" in Search, with details of each torrent. |

Build: `npm install && node sktorrent/build.mjs ../sktorrent-realdebrid-docker`
(`SKT_ARCHIVE_URL=https://…/api/archive` adds the "Help improve search" option, off by default).
The tests run cheerio through `test/dom-natives.js` (the app uses SwiftSoup).

## The plugin format on Apple TV

Plugins use the same format as Nuvio on Android (`manifest.json` with a
`scrapers` list, `getStreams(tmdbId, mediaType, season, episode)` and
`onSettings()`), and get the same environment: `fetch`, `cheerio`, `CryptoJS`,
`require()` for both, `TMDB_API_KEY`, `SCRAPER_SETTINGS`. Apple TV adds:

- a fifth `getStreams` argument: `{ imdbId, tmdbId, videoId, type, season, episode, platform: "tvos" }`,
- results with `nzbUrl` (and `fileMustInclude`, `fileIdx`) instead of `url`, played by Nuvio Usenet;
  the Stremio fields `description` and `behaviorHints` are read too,
- `onVerify(settings)` → `{ ok, message }` for the Verify button in the settings,
- `localStorage` (per plugin and profile, up to 5 MB) and `NUVIO.files` for bigger data (below),
- `NUVIO_PLATFORM === "tvos"`,
- subtitles, catalogs, metadata, search and ratings from plugins (below),
- a context that stays loaded, results shown as they come, links resolved
  only when played, the plugin's own pages and routes (below).

### Subtitles

A provider can give subtitles instead of (or besides) streams. List it in the
manifest with the resources it answers:

```json
{
  "id": "my-subs",
  "name": "My Subtitles",
  "filename": "my-subs.js",
  "supportedTypes": ["movie", "series"],
  "resources": ["subtitles"],
  "idPrefixes": ["tt"],
  "supportedPlatforms": ["tvos"]
}
```

- `resources`: `"stream"` (`getStreams`, the default when the key is missing)
  and/or `"subtitles"` (`getSubtitles`).
- `idPrefixes` (optional): only content whose id starts with one of these.
- `supportedPlatforms: ["tvos"]` keeps a provider without `getStreams` out of
  Nuvio on Android, which only knows streams and ignores the other keys.

```js
async function getSubtitles(type, id, context) {
  // type: "movie" | "series"; id: Stremio video id ("tt0133093", "tt0903747:1:1")
  // context: { imdbId, tmdbId, season, episode, filename, videoSize, videoHash, platform }
  return [{ url: 'https://…/file.srt', lang: 'cze', label: 'Release name' }];
}
module.exports = { getSubtitles };
```

Return `[{ url, lang, label }]` (or `{ subtitles: [...] }` like a Stremio
add-on). `url` must be http(s); `lang` is best an ISO 639-2 code (`cze`,
`slo`, `eng`) so the player's preferred-language matching picks it. The player
asks every enabled subtitle provider when playback starts, next to the
subtitle add-ons, with a 20-second limit; answers are kept for 10 minutes
(saving a provider's settings clears them).

The [examples](examples) repository has a working one —
`Example: OpenSubtitles`, which filters the OpenSubtitles v3 add-on by language
(the same repository has `Example: TVmaze`, below):

```
https://raw.githubusercontent.com/david325345/nuvio-plugins/main/examples/manifest.json
```

### Catalogs, metadata, search and ratings

A provider can also fill Home and Discover rows, Details and the ratings. The
app treats it as a Stremio add-on that exists only on the Apple TV, so the
answers use the Stremio / Nuvio add-on formats, and the rows can be ordered and
hidden in Settings like any add-on's. Nothing is added to the add-on list that
syncs with the account.

```json
{
  "id": "my-catalogs",
  "name": "My Catalogs",
  "filename": "my-catalogs.js",
  "supportedTypes": ["series"],
  "resources": ["catalog", "meta", "ratings"],
  "idPrefixes": ["mysite:", "tt"],
  "catalogs": [
    { "type": "series", "id": "new", "name": "New", "extra": [{ "name": "skip" }, { "name": "genre", "options": ["Drama"] }] },
    { "type": "series", "id": "search", "name": "My Site", "extra": [{ "name": "search", "isRequired": true }] }
  ],
  "ratingSources": [{ "source": "mysite", "name": "My Site", "max": 10, "episodes": true }],
  "supportedPlatforms": ["tvos"]
}
```

```js
// catalogs (Home, Discover; a catalog with a "search" extra is used for search)
async function getCatalog(type, id, extra) {   // extra: { skip, genre, search } as strings
  return { metas: [{ id: 'tt0903747', type: 'series', name: 'Breaking Bad', poster: 'https://…' }] };
}
// metadata — only for the provider's own prefixes (here "mysite:"); tt/tmdb ids keep Cinemeta/TMDB
async function getMeta(type, id) {
  return { meta: { id, type, name: '…', poster: '…', description: '…',
    videos: [{ id: id + ':1:1', title: 'Pilot', season: 1, episode: 1, released: '2024-01-01' }] } };
}
// ratings — for the provider's idPrefixes (all ids without them); episodes come as "tt…:1:2"
async function getRatings(type, id, context) {
  return [{ source: 'mysite', value: 8.4, url: 'https://…' }];
}
module.exports = { getCatalog, getMeta, getRatings };
```

- `metas` and `meta` follow the Stremio add-on format (`id`, `type`, `name`,
  `poster`, `background`, `description`, `releaseInfo`, `genres`, `videos`…).
  List IMDb ids (`tt…`) where you have them: Details, streams from other
  add-ons and plugins, and ratings then work for those items as usual.
- `ratingSources` is Nuvio's add-on format (`source`, `name`, `icon`, `max`,
  `episodes`); the sources show up in the rating settings. The built-in
  sources (IMDb, TMDB, Rotten Tomatoes…) can't be replaced.
- Every call must answer within **8 seconds** (the app's add-on time limit).
  Answers are kept for a while (catalogs 10 minutes, searches 2, metadata and
  ratings an hour); keep slow lookups in `localStorage` yourself.

`Example: TVmaze` in the [examples](examples) repository does all four
(catalog, search, metadata for shows without an IMDb id, show and episode
ratings) with the free TVmaze API.

### Kept loaded

A plugin that lists `tvos` in `supportedPlatforms` (or says `"keepAlive": true`)
is loaded once and stays loaded while Nuvio runs: module-level variables,
caches in memory and timers survive between calls, and a big plugin doesn't
pay for parsing its code on every search. Several calls can run at the same
time in that one context. It is loaded again when its code or settings change,
after 10 minutes without calls, or when a call runs out of time.
`"keepAlive": false` turns it off. Other plugins get a fresh context for every
call, as on Android.

### Results as they come

`getStreams`' fifth argument has `emit(list)` on Apple TV. Each list (same
format as the result) shows in the provider's group right away, while the
plugin keeps searching; the list `getStreams` returns replaces them all. When
the plugin fails or runs out of time, what it emitted stays.

```js
async function getStreams(tmdbId, type, season, episode, context) {
  var emit = context && typeof context.emit === 'function' ? context.emit : null; // not on Android
  var lists = await Promise.all(sources.map(async function (source) {
    var found = await search(source);
    if (emit) emit(found);
    return found;
  }));
  return sortAll([].concat.apply([], lists));
}
```

### Links resolved when played

A stream can carry `resolve` (any JSON) instead of `url`. Nuvio gives it an
address on the Apple TV itself; when the stream is played, the plugin's
`resolveStream(resolve, { platform })` returns the real link (a string or
`{ url }`) and the player is sent there. Use it for file hosts and services
whose links expire or cost a request: nothing is resolved for the streams
that aren't played. A resolved link is reused for 10 minutes.

```js
// getStreams result
{ name: 'Webshare 1080p', title: 'Movie.2024.1080p.mkv', resolve: { ident: 'abc123' },
  behaviorHints: { filename: 'Movie.2024.1080p.mkv' } }

async function resolveStream(payload) {
  var link = await fileLink(payload.ident); // e.g. Webshare file_link
  return link;                              // or { url: link }
}
```

- `resolve` must stay small (a few kB of JSON): it travels in the address.
- `headers` on the stream are sent by the player (also after the redirect);
  headers in `resolveStream`'s answer aren't.
- The address stays the same between launches, so Continue Watching works.

### Pages and routes

`handleRequest(request)` answers web requests for the plugin:

- **On the setup page.** With `"configPage": true` in the manifest, the
  provider gets a **Configure** link on the "Set Up from a Computer" page that
  opens the plugin's own page — for logins, lists of folders, anything the
  Settings form can't do. Save what the user entered with
  `NUVIO.settings.save(values)`. The page runs sandboxed: it can't use the
  setup page's own API.
- **For the player.** `NUVIO.server.url('path')` is the address of the
  plugin's `handleRequest` on the Apple TV (`http://127.0.0.1:8766/…`) — use
  it for a playlist the plugin builds, subtitles it converts, and the like.

```js
function handleRequest(request) {
  // request: { method, path, query, headers, body, form, json, baseUrl, origin: 'setup' | 'device' }
  if (request.method === 'POST' && request.path === '/save') {
    NUVIO.settings.save({ token: request.form.token });
    return { redirect: request.baseUrl };
  }
  if (request.path === '/list.m3u8') {
    return { contentType: 'application/vnd.apple.mpegurl', body: '#EXTM3U\n…' };
  }
  return '<form method="post" action="save"><input name="token"><button>Save</button></form>';
}
```

An answer is an HTML string or `{ status, headers, contentType, body | bodyBase64 | json, redirect }`;
it must come within 30 seconds.

### Storage

- `localStorage` — up to 5 MB per plugin and profile, kept in one file.
- `NUVIO.files` — text files up to **50 MB** together (500 files):
  `write(name, text)` (throws `QuotaExceededError` when full), `read(name)`
  (`null` when missing), `remove(name)`, `list()`, `usage()` (bytes). For
  indexes, downloaded lists and other bigger data.
- `NUVIO.settings` — `get()` the saved settings, `save(values)` new ones (as
  the Settings form does).

Both live in the Apple TV's cache, which the system may clear when space runs
low — a plugin must be able to build them again.

### Writing and testing a plugin

- **Test** (next to each provider on the TV and on the setup page) runs one
  search for The Matrix or Breaking Bad S1E1 (or any IMDb id on the page) and
  shows what the provider offers — streams, subtitles, the first catalog, a
  search, metadata of a catalog item with its own id, ratings — with the time
  it took and everything the plugin logged.
- **Developer mode** (per repository) downloads the plugin code again before
  every search, so you can edit and retry without bumping versions. GitHub's
  raw files are cached for up to 5 minutes; for instant changes serve the
  folder from your computer (`npx http-server -p 8080`) and add
  `http://<computer-ip>:8080/manifest.json`.
- **Upload code** (setup page, Developer Mode on): runs a `.js` file from your
  computer instead of the repository's, until you choose **Use the
  repository's code**, turn Developer Mode off or remove the repository.
- **Logs** show the latest `console.log` / `warn` / `error` lines per provider,
  every request the plugin made (method, address with keys hidden, status,
  time, size) and how long each call took; the setup page refreshes them live.
- **Update Automatically** (Settings → Plugins, on by default) downloads the
  repositories again at most once a day when Nuvio starts, so new plugin
  versions arrive without pressing Update.

## Tests

```
node test/plugin.test.js
node test/platform.test.js
node test/example-subtitles.test.js
node test/example-tvmaze.test.js
node test/webshare.test.js
```

Runs the plugins the way Apple TV does (a bare JavaScript context with the
app's polyfills) against local fake servers. To test your own plugin, copy
`test/harness.js` and `test/nuvio-tvos-polyfills.js`:

```js
const { createRuntime } = require('./harness');
const rt = createRuntime({ code: fs.readFileSync('my-plugin.js', 'utf8'), scraperId: 'my-plugin' });
const subs = await rt.call({ /* settings */ }, 'getSubtitles', ['movie', 'tt0133093', { imdbId: 'tt0133093' }]);
// emit, NUVIO.files and a kept-loaded plugin:
const kept = createRuntime({ code, scraperId: 'my-plugin', keepAlive: true });
const streams = await kept.call({}, 'getStreams', ['tt0133093', 'movie', null, null, {}], { emitIndex: 4, onEmit: console.log });
```

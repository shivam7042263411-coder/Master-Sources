# Sports Live Addon

Stremio/Nuvio protocol addon with **Cricket** (Hindi live channels, Hindi YouTube highlights from official channels and re-uploaders, BCCI highlights, IPL highlights across all seasons), **Formula 1** (FullRaces replays from 2000 to today, a live English F1 channel) and **Hindi Live TV** (Hindi-language live channels from iptv-org: news, movies, sports, entertainment, music, kids, religious, documentary and more, each stream verified playable before listing). No npm dependencies; one Web-standard fetch handler (`core.js`) runs on Node, Cloudflare Workers and Deno Deploy (direct YouTube playback needs `yt-dlp` on Node; on Workers it falls back to opening YouTube).

## Run locally

```bash
node sports-addon/index.js            # http://localhost:7077/manifest.json
PORT=8080 node sports-addon/index.js
```

## Deploy (Cloudflare Workers)

Live addon: **https://sports-addon.shivam7042263411.workers.dev/manifest.json**

This repo is the single source of truth; there is no local server needed. Every update is `git push` to `main`, then `.github/workflows/sports-snapshot.yml`:

1. runs the addon tests on Node,
2. builds the catalog snapshot (`node sports-addon/build-snapshot.js`) with all scraped providers (Workers cannot fan out the hundreds of scrapes themselves),
3. force-pushes the snapshot to the `snapshot` branch.

The Worker (`worker.js`) fetches `snapshot.json` from that branch (cached 5 min in memory), but resolves `/stream/` requests live: direct HLS/MP4 for BCCI, IPL, FullRaces (ok.ru), live TV and Hindi TV; YouTube falls back to its external watch URL on Workers (direct 360p MP4 needs `yt-dlp` and runs on Node only). The workflow also runs every 15 minutes so Mux tokens and IPTV checks stay fresh. Because `fullraces.com` blocks GitHub runner IPs, `fullraces.js` falls back to the `fullraces.ucoz.net` mirror (the same listing served by uCoz) and then the Worker's `/proxy/fullraces?page=N` relay when the direct fetch fails, so new F1 replays appear in the snapshot automatically.

Redeploy the Worker after changing code in `sports-addon/`:

```bash
cd sports-addon && npx wrangler deploy
```

The workflow rebuilds the snapshot on every `sports-addon/**` push, so existing Nuvio installs pick up data changes automatically after the CDN/Worker cache expires.

## Routes

- `/manifest.json` — three `tv` catalogs: `sports_cricket` (🏏 क्रिकेट • Cricket), `sports_f1` (🏎️ Formula 1) and `hindi_tv` (📺 Hindi Live TV), all searchable via `?search=`; `hindi_tv` also supports `genre=News|Movies|Sports|Entertainment|...` (as a path segment like `/catalog/tv/hindi_tv/genre=News.json` or `?genre=News`). Other sports are filtered out.
- `/catalog/tv/<catalogId>.json` — merged match cards (same fixture from multiple scrapers is one card).
- `/meta/tv/<id>.json` — match details + playable video entry.
- `/stream/tv/<id>.json` — playable streams (direct HLS/MP4 where available, web fallback otherwise).
- `/poster/<id>.png` — self-hosted 640x360 PNG posters (fallback artwork; scrapers that provide a real thumbnail, like BCCI TV and IPL, use it instead).

## Scrapers

| Source | List API | Playback |
| --- | --- | --- |
| BCCI TV | `www.bcci.tv/api/bff/cms/videos?channel=web&category=highlights` (all ~885 videos, `language: en`) | signed mux HLS `.m3u8` + bcci.tv web fallback (on-demand highlights, real thumbnails) |
| IPL | `www.iplt20.com/api/bff/cms/videos?channel=web&category=highlights&tags=season:<year>` (every season 2008→today, all pages, `language: en`) | signed mux HLS `.m3u8` + iplt20.com web fallback (on-demand highlights, real thumbnails) |
| YouTube Hindi | recent uploads from official channels (Sony LIV, Sony Sports Network, Star Sports, ICC) + innertube search when available, falling back to `yt-dlp ytsearch` across India/IPL/ICC Hindi highlight queries (official channels + Hindi re-uploaders, `language: hi`) | on-demand 360p MP4 resolved with `yt-dlp -f 18 --extractor-args youtube:player_client=tv_simply` (cached ~50 min) + YouTube web fallback |
| Live TV | curated iptv-org channels (all verified playable) | DD Sports, DD Sports HD, Star Sports Khel (cricket, Hindi) and F1 Channel (Formula 1, English) direct live HLS |
| Hindi Live TV | `iptv-org.github.io/iptv/languages/hin.m3u` (~347 Hindi channels); every stream probed (master → variant → first media segment) before listing, 6h cache | direct live HLS with channel logos, categories (News, Movies, Sports, Entertainment, Music, Kids, Religious, ...) |
| FullRaces | `fullraces.com/f1-race-replays` all paginated pages (~97 pages, 2000→2026, `language: en`) | race page → ok.ru embed → direct 1080p MP4/HLS (cached 30 min) + dailymotion/fullraces web fallbacks |

Honest gaps: BCCI and IPL publish English commentary only; Hindi IPL highlights exist only via unofficial YouTube re-uploaders (e.g. SportsMax TV), so they cover selected matches/finals and can disappear or be taken down (uploader quality varies). Star Sports Khel is a Hindi cricket channel but airs English commentary on some matches (whisper checks found both). YouTube direct URLs are IP-bound to the machine resolving them (Node/local deploys can return 360p MP4; the Cloudflare Worker falls back to opening YouTube). JioHotstar/Hotstar and Jio TV Star Sports 1 Hindi are DRM-protected (ClearKey/Widevine + tokens) and not used. Checked and skipped: iptv-org (no Star Sports Hindi stream; DD Sports alternatives were less reliable), GitHub Stremio cricket addons (`ImNotVarun/Cricket_streaming_stremio` deployment dead; `schmos/stremio-cricket-addon` English BCCI/ICC/CA/ECB only; `streamsports99-stremio` repo gone), `dillzycreations/Star-Sports-Hindi` (static obfuscated Jio TV token embed, expired/DRM), Diljan707/amazeyourself IPTV playlists (Jio TV MPDs need tokens, other links unreliable/dead), streamed.pk/sportsurge/crichd/cricfree (unreachable or connection reset from this network).

The older CDNLive/Streamic/SportsBite/TimStreams scraper modules remain in `providers/` with unit tests, but are no longer wired into the catalog: CDNLive's secure playlist endpoint returns HTTP 453 from India (geo-block), and the other hosts are unreachable from this network. Match caches: 60s aggregate, 10 min BCCI, 30 min IPL/FullRaces, 15 min YouTube listing, 6h Hindi Live TV (first Hindi TV request after a restart takes ~10s while streams are probed; warm requests are instant). Direct streams carry `behaviorHints.proxyHeaders` when the host requires Referer/Origin. Hindi Live TV streams are public iptv-org contributions (some channels are unofficial/unlicensed re-streams and can disappear or change quality at any time).

## Tests

```bash
node --test test/sports-addon.test.mjs
```

`time.js` ports the wall-clock-to-UTC logic (Intl offset math, no ICU data files) from the audited plugin.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { handleRequest, MANIFEST } from "../sports-addon/core.js";
import { resetCache } from "../sports-addon/aggregate.js";
import { mergeMatches, matchIdFromKey, keyFromMatchId } from "../sports-addon/model.js";
import { parseWallClock } from "../sports-addon/time.js";
import * as streamic from "../sports-addon/providers/streamic.js";
import * as sportsbite from "../sports-addon/providers/sportsbite.js";
import * as timstreams from "../sports-addon/providers/timstreams.js";
import * as cdnlive from "../sports-addon/providers/cdnlive.js";
import * as bcci from "../sports-addon/providers/bcci.js";
import * as fullraces from "../sports-addon/providers/fullraces.js";
import * as ipl from "../sports-addon/providers/ipl.js";
import * as livetv from "../sports-addon/providers/livetv.js";
import * as hindiTv from "../sports-addon/providers/hinditv.js";
import * as youtube from "../sports-addon/providers/youtube.js";

function json(value, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json" } });
}

function html(body) {
  return new Response(body, { status: 200, headers: { "content-type": "text/html" } });
}

function mockFetch(routes) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, options });
    const route = routes.find((entry) => target.includes(entry.match));
    if (!route) throw new Error("unexpected request: " + target);
    return typeof route.response === "function" ? route.response(target, options) : route.response;
  };
  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

function nyWallClock(ms) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(ms))) {
    parts[p.type] = p.value;
  }
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

test("manifest exposes cricket, Formula 1 and Hindi TV catalogs", () => {
  assert.deepEqual(MANIFEST.types, ["tv"]);
  assert.deepEqual(MANIFEST.resources, ["catalog", "meta", "stream"]);
  assert.deepEqual(MANIFEST.idPrefixes, ["sports_"]);
  assert.deepEqual(
    MANIFEST.catalogs.map((c) => c.id),
    ["sports_cricket", "sports_f1", "hindi_tv"]
  );
  assert.match(MANIFEST.catalogs[0].name, /Cricket/);
  assert.match(MANIFEST.catalogs[1].name, /Formula 1/);
  assert.ok(MANIFEST.catalogs[2].extra[0].options.includes("News"));
});

test("match ids round-trip and identical fixtures merge across providers", () => {
  const now = Date.now();
  const start = now + 60 * 60 * 1000;
  const merged = mergeMatches(
    [
      { source: "streamic", sourceId: "1", title: "Team A vs Team B", category: "football", start, status: "upcoming", sources: [{ source: "streamic", id: "1" }] },
      { source: "sportsbite", sourceId: "2", title: "Team A vs Team B", category: "football", start, status: "upcoming", sources: [{ source: "sportsbite", id: "2" }] },
    ],
    now
  );
  assert.equal(merged.length, 1);
  assert.equal(merged[0].sources.length, 2);
  assert.equal(merged[0].team1.name, "Team A");
  assert.equal(merged[0].team2.name, "Team B");
  assert.equal(matchIdFromKey(keyFromMatchId(merged[0].id)), merged[0].id);
});

test("parseWallClock converts a wall-clock time in a named zone to epoch ms", () => {
  // 2026-01-15 12:00 America/New_York is EST (UTC-5) -> 17:00 UTC.
  assert.equal(parseWallClock("2026-01-15 12:00", "America/New_York"), Date.UTC(2026, 0, 15, 17, 0, 0));
  // 2026-07-15 12:00 America/New_York is EDT (UTC-4) -> 16:00 UTC.
  assert.equal(parseWallClock("2026-07-15 12:00", "America/New_York"), Date.UTC(2026, 6, 15, 16, 0, 0));
});

test("Streamic parses events and emits embed externalUrls", async () => {
  const now = Date.now();
  const startTime = Math.floor((now + 15 * 60 * 1000) / 1000);
  const mock = mockFetch([
    {
      match: "streamic.st/api/J.php",
      response: json([
        {
          id: 42,
          title: "Alpha vs Beta",
          category: "Basketball",
          startTime,
          league: "Test Cup",
          _embeds: [{ language: "English", embeds: [{ embed: "https://streami.fit/live/?channel_id=", label: "Main" }] }],
        },
      ]),
    },
  ]);
  try {
    const matches = await streamic.getMatches();
    assert.equal(matches.length, 1);
    assert.equal(matches[0].source, "streamic");
    assert.equal(matches[0].category, "basketball");
    const streams = await streamic.resolve(matches[0].sources[0], matches[0]);
    assert.equal(streams.length, 1);
    assert.equal(streams[0].externalUrl, "https://streami.fit/live/?channel_id=42");
    assert.equal(streams[0].name, "Streamic");
    assert.match(streams[0].title, /English \(Main\)/);
  } finally {
    mock.restore();
  }
});

test("SportsBite parses selfhost feeds and resolves the embed to an m3u8", async () => {
  const now = Date.now();
  const iso = new Date(now + 2 * 60 * 60 * 1000).toISOString();
  const mock = mockFetch([
    {
      match: "sportsbite.org/api/forestgump/matches",
      response: json({
        days: [
          {
            date: iso,
            events: [
              {
                id: "ev1",
                title: "Home vs Away",
                sport: "football",
                start_time: iso,
                streams: [
                  { source: "selfhost", name: "Main", manifest_url: "https://sportsbite.org/selfhost/embed/abc123", quality: "720p", language: "en" },
                  { source: "stego", name: "Junk", manifest_url: "https://sportsbite.org/selfhost/embed/junk" },
                ],
              },
            ],
          },
        ],
      }),
    },
    {
      match: "sportsbite.org/selfhost/embed/abc123",
      response: html('<script>var source = window.atob("c2VsZmhvc3QvcGxheS94eXo=");</script>'),
    },
  ]);
  try {
    const matches = await sportsbite.getMatches();
    assert.equal(matches.length, 1);
    assert.equal(matches[0].sources.length, 1);
    assert.equal(matches[0].sources[0].id, "abc123");

    const streams = await sportsbite.resolve(matches[0].sources[0], matches[0]);
    assert.equal(streams.length, 1);
    assert.equal(streams[0].url, "https://sportsbite.org/selfhost/cdn/xyz.m3u8?cdn=1");
    assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, "https://sportsbite.org/selfhost/embed/abc123");
  } finally {
    mock.restore();
  }
});

test("TimStreams parses events and decodes XOR-obfuscated embeds to an m3u8", async () => {
  const now = Date.now();
  const target = now + 30 * 60 * 1000;
  const embedUrl = "https://logic.icelanders.st/embed/feed1";
  const m3u8 = "https://cdn.example/stream.m3u8?token=1";
  const plain = `loadStreamUrl("${m3u8}")`;
  // Inverse of decoder: ((code ^ xor) - sub + 256) % 256 === charCode
  const xor = 5;
  const sub = 2;
  const codes = Array.from(plain).map((ch) => ((ch.charCodeAt(0) + sub) & 255) ^ xor);
  const embedHtml = `<script>var _p=[${codes.join(",")}]; String.fromCharCode(((_p[_i]^_x)-_s+256)%256) _x = ${xor}; _s = ${sub};</script>`;

  const mock = mockFetch([
    {
      match: "tim-streams.com/api/live-upcoming",
      response: json({
        genres: { 1: { id: 1, name: "Soccer" } },
        events: [
          {
            name: "Home vs Away",
            genre: 1,
            time: nyWallClock(target),
            streams: [{ name: "Sky Sports 1", url: embedUrl }],
          },
        ],
      }),
    },
    { match: embedUrl, response: html(embedHtml) },
  ]);
  try {
    const matches = await timstreams.getMatches();
    assert.equal(matches.length, 1);
    assert.equal(matches[0].category, "football");
    assert.equal(matches[0].sources.length, 1);

    const streams = await timstreams.resolve(matches[0].sources[0], matches[0]);
    const direct = streams.find((s) => s.url);
    const web = streams.find((s) => s.externalUrl);
    assert.equal(direct.url, m3u8);
    assert.match(direct.title, /\(Sky Sports 1\) Home vs Away/);
    assert.equal(direct.behaviorHints.proxyHeaders.request.Referer, "https://logic.icelanders.st/");
    assert.equal(web.externalUrl, embedUrl);
  } finally {
    mock.restore();
  }
});

test("CDNLive keeps only cricket and F1 channels and decodes the obfuscated player URL", async () => {
  const playerUrl = "https://cdnlivetv.is/api/v1/channels/player/?name=Willow%20Cricket";
  const playerHtml =
    "<script>function dec(s){return atob(s)}; var a='aHR0cHM6Ly9leGFtcGxl'; var b='LmNvbS9saXZlLm0zdTg'; var u=dec(a)+dec(b);</script>";
  const mock = mockFetch([
    {
      match: "api.cdnlivetv.is/api/v1/channels/",
      response: json({
        channels: [
          { name: "Willow Cricket HD US", code: "us", url: playerUrl, status: "online" },
          { name: "Sky Sports F1 FHD UK", code: "uk", url: "https://cdnlivetv.is/api/v1/channels/player/?name=F1", status: "online" },
          { name: "Test TV", code: "us", url: "https://cdnlivetv.is/x", status: "online" },
          { name: "Offline TV", code: "us", url: "https://cdnlivetv.is/y", status: "offline" },
        ],
      }),
    },
    {
      match: "api.cdnlivetv.is/api/v1/events/sports/",
      response: json({ "cdn-live-tv": { Soccer: [{ gameID: "g1", homeTeam: "X", awayTeam: "Y", start: "2026-01-01 00:00", status: "NS", channels: [] }] } }),
    },
    { match: playerUrl, response: html(playerHtml) },
  ]);
  try {
    assert.equal(cdnlive.decodePlayerHtml(playerHtml), "https://example.com/live.m3u8");
    const matches = await cdnlive.getMatches();
    assert.equal(matches.length, 2);
    assert.equal(matches[0].title, "Willow Cricket HD US");
    assert.equal(matches[0].category, "cricket");
    assert.equal(matches[0].status, "live");
    assert.equal(matches[1].title, "Sky Sports F1 FHD UK");
    assert.equal(matches[1].category, "motorsport");

    const streams = await cdnlive.resolve(matches[0].sources[0], matches[0]);
    const direct = streams.find((s) => s.url);
    const web = streams.find((s) => s.externalUrl);
    assert.equal(direct.url, "https://example.com/live.m3u8");
    assert.match(direct.title, /Willow Cricket/);
    assert.equal(web.externalUrl, playerUrl);
  } finally {
    mock.restore();
  }
});

test("BCCI TV lists cricket highlights as on-demand with poster and direct stream", async () => {
  const mock = mockFetch([
    {
      match: "www.bcci.tv/api/bff/cms/videos",
      response: json({
        data: {
          videos: [
            {
              id: "v1",
              title: "IND vs SL 2026, 3rd T20I: Match Highlights",
              slug: "ind-vs-sl-highlights",
              playbackUrl: "https://stream.mux.com/abc123.m3u8?token=tok",
              thumbnailUrl: "https://video-images-cdn.staylive.tv/thumb.jpg",
              publishedDate: "2026-12-27T15:20:00.000Z",
              duration: "14:23",
            },
            { id: "v2", title: "No playback", playbackUrl: "" },
          ],
        },
      }),
    },
  ]);
  try {
    const matches = await bcci.getMatches();
    assert.equal(matches.length, 1);
    assert.equal(matches[0].source, "bcci");
    assert.equal(matches[0].category, "cricket");
    assert.equal(matches[0].status, "vod");
    assert.equal(matches[0].poster, "https://video-images-cdn.staylive.tv/thumb.jpg");

    // On-demand items bypass the upcoming-window filter and use the thumbnail artwork.
    const merged = mergeMatches(matches, Date.parse("2026-12-31T00:00:00Z"));
    assert.equal(merged.length, 1);
    assert.equal(merged[0].status, "vod");
    assert.equal(merged[0].poster, "https://video-images-cdn.staylive.tv/thumb.jpg");

    const streams = await bcci.resolve(matches[0].sources[0], matches[0]);
    assert.equal(streams[0].url, "https://stream.mux.com/abc123.m3u8?token=tok");
    assert.equal(streams[1].externalUrl, "https://www.bcci.tv/videos/ind-vs-sl-highlights");
  } finally {
    mock.restore();
  }
});

test("FullRaces lists F1 replays and resolves ok.ru direct streams", async () => {
  fullraces.resetCache();
  const listingHtml =
    '<div class="short_item block_elem"><div class="poster"><a href="/race-f1-2026-test"><img src="/thumb.jpg"></a></div><h3><a href="/race-f1-2026-test">RACE - F1 2026 - Test Grand Prix - December 6, 2026</a></h3><div class="short_cat"><a href="/2026">Formula 1 2026</a></div><div class="short_descr"><p>December 6, 2026&nbsp;- RACE&nbsp;- F1 2026 Test</p></div></div>';
  const detailHtml =
    '<iframe src="//ok.ru/videoembed/12345"></iframe><a href="https://www.dailymotion.com/video/xabc">Part 1</a>';
  const okMeta = JSON.stringify({
    flashvars: {
      metadata: {
        videos: [
          { name: "sd", url: "https://cdn.example/480.mp4" },
          { name: "full", url: "https://cdn.example/1080.mp4" },
        ],
        hlsManifestUrl: "https://cdn.example/hls.m3u8",
      },
    },
  });
  const okHtml = `<div data-options="${okMeta.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></div>`;
  const mock = mockFetch([
    { match: "fullraces.com/f1-race-replays", response: html(listingHtml) },
    { match: "fullraces.com/race-f1-2026-test", response: html(detailHtml) },
    { match: "ok.ru/videoembed/12345", response: html(okHtml) },
  ]);
  try {
    const matches = await fullraces.getMatches();
    assert.equal(matches.length, 1);
    assert.equal(matches[0].source, "fullraces");
    assert.equal(matches[0].category, "motorsport");
    assert.equal(matches[0].status, "vod");
    assert.equal(matches[0].start, Date.parse("2026-12-06T00:00:00Z"));
    assert.equal(matches[0].poster, "https://fullraces.com/thumb.jpg");

    const streams = await fullraces.resolve(matches[0].sources[0], matches[0]);
    assert.equal(streams[0].url, "https://cdn.example/1080.mp4");
    assert.equal(streams[0].behaviorHints.proxyHeaders.request.Referer, "https://ok.ru/");
    assert.ok(streams.some((s) => s.url === "https://cdn.example/hls.m3u8"));
    assert.ok(streams.some((s) => s.externalUrl === "https://www.dailymotion.com/video/xabc"));
    assert.ok(streams.some((s) => s.externalUrl === "https://fullraces.com/race-f1-2026-test"));
  } finally {
    mock.restore();
    fullraces.resetCache();
  }
});

test("FullRaces follows ?pageN listing pages to cover all seasons", async () => {
  fullraces.resetCache();
  const card = (slug, title) =>
    `<div class="short_item block_elem"><div class="poster"><a href="/${slug}"><img src="/${slug}.jpg"></a></div><h3><a href="/${slug}">${title}</a></h3><div class="short_cat"><a href="/1999">Formula 1 1999</a></div><div class="short_descr"><p>December 6, 2026&nbsp;- ${title}</p></div></div>`;
  const page1 = card("race-f1-2026-a", "RACE - F1 2026 - A Grand Prix") + '<a href="?page2">2</a>';
  const page2 =
    card("race-f1-1999-b", "RACE - F1 1999 - B Grand Prix") +
    card("nascar-race", "NASCAR Cup Series Championship Race - Full Race Replay");
  const mock = mockFetch([
    { match: "fullraces.com/f1-race-replays?page2", response: html(page2) },
    { match: "fullraces.com/f1-race-replays", response: html(page1) },
  ]);
  try {
    const matches = await fullraces.getMatches();
    assert.deepEqual(
      matches.map((m) => m.sourceId).sort(),
      ["https://fullraces.com/race-f1-1999-b", "https://fullraces.com/race-f1-2026-a"]
    );
    const calls = mock.calls.length;
    await fullraces.getMatches();
    assert.equal(mock.calls.length, calls, "listing cached between calls");
  } finally {
    mock.restore();
    fullraces.resetCache();
  }
});

test("FullRaces falls back to the Worker relay when fullraces.com blocks the IP", async () => {
  fullraces.resetCache();
  const card =
    '<div class="short_item block_elem"><div class="poster"><a href="/race-f1-2026-a"><img src="/race.jpg"></a></div><h3><a href="/race-f1-2026-a">RACE - F1 2026 - A Grand Prix</a></h3><div class="short_cat"><a href="/2026">Formula 1 2026</a></div><div class="short_descr"><p>December 6, 2026&nbsp;- A Grand Prix</p></div></div>';
  const mock = mockFetch([
    { match: "fullraces.com/f1-race-replays", response: new Response("Forbidden", { status: 403 }) },
    { match: "workers.dev/proxy/fullraces?page=1", response: html(card) },
  ]);
  try {
    const matches = await fullraces.getMatches();
    assert.equal(matches.length, 1);
    assert.equal(matches[0].sourceId, "https://fullraces.com/race-f1-2026-a");
  } finally {
    mock.restore();
    fullraces.resetCache();
  }
});

test("IPL provider lists highlights across every season", async () => {
  ipl.resetCache();
  const mock = mockFetch([
    {
      match: "iplt20.com/api/bff/cms/videos",
      response: (target) => {
        if (target.includes("tags=season%3A2008")) {
          return json({
            data: {
              videos: [
                {
                  id: "old1",
                  title: "IPL 2008 Final Highlights RR vs CSK",
                  slug: "ipl-2008-final-highlights",
                  playbackUrl: "https://stream.mux.com/old.m3u8?token=1",
                  thumbnailUrl: "https://video-images-cdn.staylive.tv/old.jpg",
                  publishedDate: "2008-06-01T18:00:00.000Z",
                  duration: "12:00",
                },
              ],
            },
          });
        }
        if (target.includes("tags=season%3A")) return json({ data: { videos: [] } });
        return json({
          data: {
            moreFilters: [
              { title: "Season", tags: [{ slug: "all-years" }, { slug: "season:2025" }, { slug: "season:2008" }] },
            ],
            videos: [
              {
                id: "new1",
                title: "IPL 2025 Final Highlights RCB vs PBKS",
                slug: "ipl-2025-final-highlights",
                playbackUrl: "https://stream.mux.com/new.m3u8?token=2",
                thumbnailUrlSet: { medium: "https://video-images-cdn.staylive.tv/new.jpg" },
                publishedDate: "2025-06-03T18:00:00.000Z",
                duration: "15:00",
              },
            ],
          },
        });
      },
    },
  ]);
  try {
    const matches = await ipl.getMatches();
    assert.equal(matches.length, 2);
    assert.equal(matches[0].category, "cricket");
    assert.equal(matches[0].status, "vod");
    assert.equal(matches[0].language, "en");
    assert.equal(matches[0].league, "IPL 2025");
    assert.equal(matches[0].poster, "https://video-images-cdn.staylive.tv/new.jpg");
    const old = matches.find((m) => m.sourceId === "old1");
    assert.equal(old.league, "IPL 2008");
    assert.equal(old.start, Date.parse("2008-06-01T18:00:00.000Z"));

    const streams = await ipl.resolve(old.sources[0], old);
    assert.equal(streams[0].url, "https://stream.mux.com/old.m3u8?token=1");
    assert.equal(streams[1].externalUrl, "https://www.iplt20.com/videos/ipl-2008-final-highlights");
  } finally {
    mock.restore();
    ipl.resetCache();
  }
});

test("Live TV provider exposes working Hindi cricket and English F1 HLS channels", async () => {
  const matches = await livetv.getMatches();
  const cricket = matches.filter((m) => m.category === "cricket");
  const f1 = matches.find((m) => m.category === "motorsport");
  assert.ok(cricket.length >= 3 && f1);
  assert.ok(cricket.some((m) => m.title === "DD Sports (Hindi)"));
  assert.ok(cricket.some((m) => m.title === "DD Sports HD (Hindi)"));
  for (const m of cricket) {
    assert.equal(m.status, "live");
    assert.equal(m.language, "hi");
    assert.match(m.title, /Hindi/);
    assert.match(m.sources[0].url, /\.m3u8$/);
  }
  assert.equal(f1.language, "en");
  assert.match(f1.title, /English/);
  assert.match(f1.sources[0].url, /\.m3u8$/);
  const streams = await livetv.resolve(f1.sources[0], f1);
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, f1.sources[0].url);
  assert.equal(streams[0].behaviorHints.notWebReady, false);
});

function searchPage(videos) {
  return json({ contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer: { contents: videos.map((videoRenderer) => ({ videoRenderer })) } } } } });
}

function ytVideo(id, title, channelId, duration, published, channel = "") {
  return {
    videoId: id,
    title: { runs: [{ text: title }] },
    ownerText: { runs: [{ text: channel, navigationEndpoint: { browseEndpoint: { browseId: channelId } } }] },
    lengthText: { simpleText: duration },
    publishedTimeText: { simpleText: published },
  };
}

const YT_VIDEOS = [
  ytVideo("vid12345678", "India vs Australia 1st ODI Highlights हिंदी", "UCOQNJjhXwvAScuELTT_i7cQ", "12:34", "2 days ago", "Sony LIV"),
  ytVideo("vidUnauth01", "India vs Australia Highlights हिंदी", "UCunofficial00000000000", "12:00", "2 days ago", "Cricket Reuploads"),
  ytVideo("vidEnglish1", "India vs Australia Highlights English", "UCOQNJjhXwvAScuELTT_i7cQ", "12:00", "2 days ago", "Sony LIV"),
  ytVideo("vidFootball", "FC Goa vs Mohun Bagan | Hindi | Highlights | Indian Super League", "UC_WKb6N9iTGc77hxwXLDrbA", "10:00", "1 day ago", "Sony Sports Network"),
];

function youtubeRoutes() {
  return [
    { match: "youtube.com/youtubei/v1/search", response: searchPage(YT_VIDEOS) },
    { match: "youtube.com/youtubei/v1/browse", response: json({}) },
    {
      match: "youtube.com/youtubei/v1/player",
      response: json({ microformat: { playerMicroformatRenderer: { publishDate: "2026-12-29T10:00:00Z", lengthSeconds: "754" } } }),
    },
  ];
}

test("YouTube uploads parser extracts lockup videos and keeps official Hindi highlights", () => {
  const now = 1000000000;
  const lockup = (id, title) => ({
    lockupViewModel: {
      contentId: id,
      metadata: {
        lockupMetadataViewModel: {
          title: { content: title },
          metadata: {
            contentMetadataViewModel: {
              metadataRows: [
                {
                  metadataParts: [
                    { text: { content: "Sony Sports Network" } },
                    { text: { content: "9 days ago" } },
                  ],
                },
              ],
            },
          },
        },
      },
    },
  });
  const vids = youtube.parseUploads(
    { contents: [lockup("vidUpload01", "India Tour of New Zealand 2026 Highlights Hindi")] },
    "UC_WKb6N9iTGc77hxwXLDrbA",
    now
  );
  assert.equal(vids.length, 1);
  const picked = youtube.pickVideos(vids, now);
  assert.equal(picked.length, 1);
  assert.equal(picked[0].channel, "Sony Sports Network");
  assert.equal(picked[0].approximateStart, now - 9 * 24 * 60 * 60 * 1000);
});

test("YouTube provider lists Hindi cricket highlights (official and re-uploads) and resolves playable URLs", async () => {
  youtube.resetCache();
  const mock = mockFetch(youtubeRoutes());
  try {
    const matches = await youtube.getMatches();
    assert.equal(matches.length, 2);
    const official = matches.find((m) => m.sourceId === "vid12345678");
    assert.ok(official);
    assert.equal(official.source, "youtube");
    assert.equal(official.category, "cricket");
    assert.equal(official.status, "vod");
    assert.equal(official.language, "hi");
    assert.equal(official.league, "Sony LIV");
    assert.equal(official.start, Date.parse("2026-12-29T10:00:00Z"));
    assert.equal(official.poster, "https://i.ytimg.com/vi/vid12345678/hqdefault.jpg");

    const unofficial = matches.find((m) => m.sourceId === "vidUnauth01");
    assert.ok(unofficial);
    assert.equal(unofficial.league, "Cricket Reuploads");

    const source = official.sources[0];
    assert.equal(source.url, "https://www.youtube.com/watch?v=vid12345678");

    const streams = await youtube.resolve(source, official, async (videoId) => `https://googlevideo.example/play?v=${videoId}`);
    assert.equal(streams[0].url, "https://googlevideo.example/play?v=vid12345678");
    assert.match(streams[0].title, /360p/);
    assert.equal(streams[1].externalUrl, "https://www.youtube.com/watch?v=vid12345678");

    const fallback = await youtube.resolve(
      { source: "youtube", id: "vidFallback", url: "https://www.youtube.com/watch?v=vidFallback" },
      null,
      async () => {
        throw new Error("yt-dlp missing");
      }
    );
    assert.equal(fallback.length, 1);
    assert.equal(fallback[0].externalUrl, "https://www.youtube.com/watch?v=vidFallback");
  } finally {
    mock.restore();
    youtube.resetCache();
  }
});

test("YouTube falls back to yt-dlp search when innertube search is rate-limited", async () => {
  youtube.resetCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ytfake-"));
  const fake = path.join(dir, "yt-dlp");
  fs.writeFileSync(
    fake,
    "#!/bin/sh\nprintf '%s\\n' 'ytFallback1\tUCreuploader0000000\tCricket Reuploads\t900\tIPL Final 2024 Highlights हिंदी'\n"
  );
  fs.chmodSync(fake, 0o755);
  const prev = process.env.YTDLP_PATH;
  process.env.YTDLP_PATH = fake;
  const mock = mockFetch([
    { match: "youtube.com/youtubei/v1/search", response: json({}, 403) },
    { match: "youtube.com/youtubei/v1/browse", response: json({}) },
    {
      match: "youtube.com/youtubei/v1/player",
      response: json({ microformat: { playerMicroformatRenderer: { publishDate: "2024-05-26T18:00:00Z", lengthSeconds: "900" } } }),
    },
  ]);
  try {
    const parsed = youtube.parseYtSearch(
      "abcDEF12345\tUCreuploader0000000\tCricket Reuploads\t900\tIPL Final 2024 Highlights हिंदी\n"
    );
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].duration, 900);

    const matches = await youtube.getMatches();
    assert.equal(matches.length, 1);
    assert.equal(matches[0].sourceId, "ytFallback1");
    assert.equal(matches[0].league, "Cricket Reuploads");
    assert.equal(matches[0].start, Date.parse("2024-05-26T18:00:00Z"));
  } finally {
    if (prev === undefined) delete process.env.YTDLP_PATH;
    else process.env.YTDLP_PATH = prev;
    fs.rmSync(dir, { recursive: true, force: true });
    mock.restore();
    youtube.resetCache();
  }
});

function mediaPlaylist(segment) {
  return new Response(`#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\n${segment}\n`, {
    headers: { "content-type": "application/vnd.apple.mpegurl" },
  });
}

function tsSegment() {
  return new Response(new Uint8Array([0x47, 0x40, 0, 0x10]), {
    headers: { "content-type": "video/mp2t" },
  });
}

function hindiTvRoutes() {
  const playlist = [
    "#EXTM3U",
    '#EXTINF:-1 tvg-id="news1.in" tvg-logo="https://logo.example/news.png" group-title="News",Aaj Tak Test (1080p)',
    "https://cdn.example/live/news/index.m3u8",
    '#EXTINF:-1 tvg-id="movies1.in" tvg-logo="https://logo.example/movies.png" group-title="Movies;Classic",Movies Test (720p)',
    "https://cdn.example/live/movies/index.m3u8",
    '#EXTINF:-1 tvg-id="dead1.in" group-title="News",Dead Channel (576p)',
    "https://cdn.example/live/dead/index.m3u8",
  ].join("\n");
  return [
    { match: "iptv-org.github.io/iptv/languages/hin.m3u", response: new Response(playlist) },
    {
      match: "cdn.example/live/news/index.m3u8",
      response: mediaPlaylist("https://cdn.example/live/news/720.m3u8"),
    },
    { match: "cdn.example/live/news/720.m3u8", response: mediaPlaylist("seg1.ts") },
    { match: "cdn.example/live/news/seg1.ts", response: tsSegment() },
    { match: "cdn.example/live/movies/index.m3u8", response: mediaPlaylist("https://cdn.example/live/movies/seg1.ts") },
    { match: "cdn.example/live/movies/seg1.ts", response: tsSegment() },
    { match: "cdn.example/live/dead/index.m3u8", response: new Response("not found", { status: 404 }) },
  ];
}

test("Hindi TV provider parses iptv-org playlist, verifies streams and resolves live channels", async () => {
  hindiTv.resetCache();
  const mock = mockFetch(hindiTvRoutes());
  try {
    const parsed = hindiTv.parsePlaylist("#EXTM3U\n#EXTINF:-1 tvg-id=\"a\" tvg-logo=\"https://logo.example/a.png\" group-title=\"News\",Aaj Tak (1080p)\nhttps://cdn.example/a.m3u8\n");
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].title, "Aaj Tak");
    assert.equal(parsed[0].category, "news");
    assert.equal(parsed[0].logo, "https://logo.example/a.png");

    const matches = await hindiTv.getMatches();
    assert.equal(matches.length, 2);
    const news = matches.find((m) => m.title === "Aaj Tak Test");
    assert.ok(news);
    assert.equal(news.category, "news");
    assert.equal(news.status, "live");
    assert.equal(news.language, "hi");
    assert.equal(news.poster, "https://logo.example/news.png");
    const movies = matches.find((m) => m.title === "Movies Test");
    assert.equal(movies.category, "movies");
    assert.ok(!matches.some((m) => m.title === "Dead Channel"));

    const streams = await hindiTv.resolve(news.sources[0], news);
    assert.equal(streams[0].url, "https://cdn.example/live/news/index.m3u8");
    assert.equal(streams[0].behaviorHints.notWebReady, false);
  } finally {
    mock.restore();
    hindiTv.resetCache();
  }
});

test("HTTP handler serves catalog, meta, stream and poster end to end", async () => {
  resetCache();
  ipl.resetCache();
  fullraces.resetCache();
  youtube.resetCache();
  hindiTv.resetCache();
  const frListing =
    '<div class="short_item block_elem"><div class="poster"><a href="/race-f1-2026-test"><img src="/thumb.jpg"></a></div><h3><a href="/race-f1-2026-test">RACE - F1 2026 - Test Grand Prix - December 6, 2026</a></h3><div class="short_cat"><a href="/2026">Formula 1 2026</a></div><div class="short_descr"><p>December 6, 2026&nbsp;- RACE - Test</p></div></div>';
  const frDetail = '<iframe src="//ok.ru/videoembed/12345"></iframe>';
  const frOkMeta = JSON.stringify({
    flashvars: { metadata: { videos: [{ name: "full", url: "https://cdn.example/1080.mp4" }] } },
  });
  const frOkHtml = `<div data-options="${frOkMeta.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></div>`;
  const mock = mockFetch([
    {
      match: "www.bcci.tv/api/bff/cms/videos",
      response: json({
        data: {
          videos: [
            {
              id: "v1",
              title: "IND vs SL 2026, 3rd T20I: Match Highlights",
              slug: "ind-vs-sl-highlights",
              playbackUrl: "https://stream.mux.com/abc123.m3u8?token=tok",
              thumbnailUrl: "https://video-images-cdn.staylive.tv/thumb.jpg",
              publishedDate: "2026-12-27T15:20:00.000Z",
              duration: "14:23",
            },
          ],
        },
      }),
    },
    {
      match: "iplt20.com/api/bff/cms/videos",
      response: (target) => {
        if (target.includes("tags=season%3A2008")) {
          return json({
            data: {
              videos: [
                {
                  id: "ipl-old",
                  title: "IPL 2008 Final Highlights RR vs CSK",
                  slug: "ipl-2008-final-highlights",
                  playbackUrl: "https://stream.mux.com/ipl-old.m3u8?token=old",
                  thumbnailUrl: "https://video-images-cdn.staylive.tv/ipl-old.jpg",
                  publishedDate: "2008-06-01T18:00:00.000Z",
                  duration: "12:00",
                },
              ],
            },
          });
        }
        if (target.includes("tags=season%3A")) return json({ data: { videos: [] } });
        return json({
          data: {
            moreFilters: [
              { title: "Season", tags: [{ slug: "all-years" }, { slug: "season:2025" }, { slug: "season:2008" }] },
            ],
            videos: [
              {
                id: "ipl-new",
                title: "IPL 2025 Final Highlights RCB vs PBKS",
                slug: "ipl-2025-final-highlights",
                playbackUrl: "https://stream.mux.com/ipl-new.m3u8?token=new",
                thumbnailUrl: "https://video-images-cdn.staylive.tv/ipl-new.jpg",
                publishedDate: "2025-06-03T18:00:00.000Z",
                duration: "15:00",
              },
            ],
          },
        });
      },
    },
    { match: "fullraces.com/f1-race-replays", response: html(frListing) },
    { match: "fullraces.com/race-f1-2026-test", response: html(frDetail) },
    { match: "ok.ru/videoembed/12345", response: html(frOkHtml) },
    ...youtubeRoutes(),
    ...hindiTvRoutes(),
  ]);
  try {
    const manifestRes = await handleRequest(new Request("https://addon.test/manifest.json"));
    assert.equal(manifestRes.status, 200);
    const manifest = await manifestRes.json();
    assert.equal(manifest.id, MANIFEST.id);
    assert.equal(manifestRes.headers.get("access-control-allow-origin"), "*");

    const catalogRes = await handleRequest(new Request("https://addon.test/catalog/tv/sports_cricket.json"));
    const catalog = await catalogRes.json();
    const cricketNames = catalog.metas.map((m) => m.name).sort();
    assert.deepEqual(cricketNames, [
      "DD Sports (Hindi)",
      "DD Sports HD (Hindi)",
      "IND vs SL 2026, 3rd T20I: Match Highlights",
      "IPL 2008 Final Highlights RR vs CSK",
      "IPL 2025 Final Highlights RCB vs PBKS",
      "India vs Australia 1st ODI Highlights हिंदी",
      "India vs Australia Highlights हिंदी",
      "Star Sports Khel (Hindi)",
    ]);

    const dd = catalog.metas.find((m) => m.name === "DD Sports (Hindi)");
    assert.ok(dd);
    assert.match(dd.description, /हिंदी/);

    const ytCard = catalog.metas.find((m) => m.name === "India vs Australia 1st ODI Highlights हिंदी");
    assert.ok(ytCard);
    assert.equal(ytCard.poster, "https://i.ytimg.com/vi/vid12345678/hqdefault.jpg");
    assert.match(ytCard.description, /हिंदी/);
    assert.match(ytCard.description, /Sony LIV/);

    const live = catalog.metas.find((m) => m.name === "Star Sports Khel (Hindi)");
    assert.ok(live);
    assert.match(live.id, /^sports_/);
    assert.match(live.poster, /^https:\/\/addon\.test\/poster\/.+\.png$/);
    assert.equal(live.logo, live.poster);
    assert.equal(live.background, live.poster);
    assert.match(live.description, /हिंदी/);
    const liveStreamRes = await handleRequest(new Request(`https://addon.test/stream/tv/${live.id}.json`));
    const liveStreams = await liveStreamRes.json();
    assert.equal(liveStreams.streams[0].url, "http://103.175.73.12:8080/live/151/151_0.m3u8");

    const highlight = catalog.metas.find((m) => m.name.includes("IND vs SL"));
    assert.ok(highlight);
    assert.equal(highlight.poster, "https://video-images-cdn.staylive.tv/thumb.jpg");
    assert.match(highlight.description, /English/);
    const highlightStreamRes = await handleRequest(
      new Request(`https://addon.test/stream/tv/${highlight.id}.json`)
    );
    const highlightStreams = await highlightStreamRes.json();
    assert.equal(highlightStreams.streams[0].url, "https://stream.mux.com/abc123.m3u8?token=tok");

    const iplOld = catalog.metas.find((m) => m.name.startsWith("IPL 2008"));
    assert.ok(iplOld);
    const iplStreamRes = await handleRequest(new Request(`https://addon.test/stream/tv/${iplOld.id}.json`));
    const iplStreams = await iplStreamRes.json();
    assert.equal(iplStreams.streams[0].url, "https://stream.mux.com/ipl-old.m3u8?token=old");
    assert.ok(iplStreams.streams.some((s) => s.externalUrl === "https://www.iplt20.com/videos/ipl-2008-final-highlights"));

    const f1Res = await handleRequest(new Request("https://addon.test/catalog/tv/sports_f1.json"));
    const f1 = await f1Res.json();
    assert.deepEqual(
      f1.metas.map((m) => m.name).sort(),
      ["F1 Channel (English)", "RACE - F1 2026 - Test Grand Prix - December 6, 2026"]
    );
    const race = f1.metas.find((m) => m.name.startsWith("RACE - F1"));
    assert.equal(race.poster, "https://fullraces.com/thumb.jpg");
    assert.match(race.description, /English/);
    const raceStreamRes = await handleRequest(new Request(`https://addon.test/stream/tv/${race.id}.json`));
    const raceStreams = await raceStreamRes.json();
    assert.equal(raceStreams.streams[0].url, "https://cdn.example/1080.mp4");

    const f1Channel = f1.metas.find((m) => m.name === "F1 Channel (English)");
    assert.ok(f1Channel);
    const f1ChannelStreamRes = await handleRequest(new Request(`https://addon.test/stream/tv/${f1Channel.id}.json`));
    const f1ChannelStreams = await f1ChannelStreamRes.json();
    assert.match(f1ChannelStreams.streams[0].url, /amagi\.tv\/playlist\.m3u8$/);

    const metaRes = await handleRequest(new Request(`https://addon.test/meta/tv/${iplOld.id}.json`));
    const metaBody = await metaRes.json();
    assert.equal(metaBody.meta.name, "IPL 2008 Final Highlights RR vs CSK");
    assert.equal(metaBody.meta.videos[0].id, iplOld.id);
    assert.equal(metaBody.meta.background, metaBody.meta.poster);
    assert.equal(metaBody.meta.logo, metaBody.meta.poster);

    const posterRes = await handleRequest(new Request(live.poster));
    assert.equal(posterRes.status, 200);
    assert.match(posterRes.headers.get("content-type"), /image\/png/);
    const png = new Uint8Array(await posterRes.arrayBuffer());
    assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    assert.ok(png.length > 500, "poster has image data");

    const hindiRes = await handleRequest(new Request("https://addon.test/catalog/tv/hindi_tv.json"));
    const hindi = await hindiRes.json();
    assert.deepEqual(hindi.metas.map((m) => m.name).sort(), ["Aaj Tak Test", "Movies Test"]);
    const newsCard = hindi.metas.find((m) => m.name === "Aaj Tak Test");
    assert.equal(newsCard.poster, "https://logo.example/news.png");
    assert.equal(newsCard.releaseInfo, "LIVE");
    assert.match(newsCard.description, /हिंदी/);
    assert.deepEqual(newsCard.genres, ["News"]);

    const newsCatalogRes = await handleRequest(new Request("https://addon.test/catalog/tv/hindi_tv/genre=News.json"));
    const newsCatalog = await newsCatalogRes.json();
    assert.deepEqual(newsCatalog.metas.map((m) => m.name), ["Aaj Tak Test"]);
    const moviesCatalogRes = await handleRequest(new Request("https://addon.test/catalog/tv/hindi_tv.json?genre=Movies"));
    const moviesCatalog = await moviesCatalogRes.json();
    assert.deepEqual(moviesCatalog.metas.map((m) => m.name), ["Movies Test"]);

    const hindiStreamRes = await handleRequest(new Request(`https://addon.test/stream/tv/${newsCard.id}.json`));
    const hindiStreams = await hindiStreamRes.json();
    assert.equal(hindiStreams.streams[0].url, "https://cdn.example/live/news/index.m3u8");
  } finally {
    mock.restore();
    resetCache();
    ipl.resetCache();
    fullraces.resetCache();
    youtube.resetCache();
    hindiTv.resetCache();
  }
});

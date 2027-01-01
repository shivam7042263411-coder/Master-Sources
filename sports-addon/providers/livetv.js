// Curated live HLS channels for cricket and Formula 1 (from the public iptv-org
// catalogue), verified to serve playable segments. The CDNLive channels were
// dropped because their secure playlist endpoint returns 453 from India.
export const id = "livetv";
export const name = "Live TV";

const CHANNELS = [
  {
    id: "star-sports-khel",
    title: "Star Sports Khel (Hindi)",
    category: "cricket",
    language: "hi",
    url: "http://103.175.73.12:8080/live/151/151_0.m3u8",
  },
  {
    id: "dd-sports",
    title: "DD Sports (Hindi)",
    category: "cricket",
    language: "hi",
    url: "https://d3qs3d2rkhfqrt.cloudfront.net/out/v1/b17adfe543354fdd8d189b110617cddd/index.m3u8",
  },
  {
    id: "dd-sports-hd",
    title: "DD Sports HD (Hindi)",
    category: "cricket",
    language: "hi",
    url: "https://cdn.pishow.tv/ott/live/1161/master.m3u8",
  },
  {
    id: "f1-channel",
    title: "F1 Channel (English)",
    category: "motorsport",
    language: "en",
    url: "https://amg12058-c15studio-amg12058c1-lg-us-5787.playouts.now.amagi.tv/playlist.m3u8",
  },
];

export async function getMatches() {
  return CHANNELS.map((c) => ({
    source: id,
    sourceId: c.id,
    title: c.title,
    category: c.category,
    league: "Live TV",
    start: 0,
    status: "live",
    language: c.language,
    sources: [{ source: id, id: c.id, url: c.url, language: c.language }],
  }));
}

export async function resolve(source) {
  if (!source || typeof source.url !== "string" || !/^https?:\/\//i.test(source.url)) return [];
  return [
    {
      name: name,
      title: `Live HLS (${source.language === "hi" ? "Hindi" : "English"})`,
      url: source.url,
      behaviorHints: { notWebReady: false },
    },
  ];
}

import { CATEGORIES } from "./providers/hinditv.js";

export const MANIFEST = {
  id: "community.mastersources.sports",
  version: "0.5.0",
  name: "🏆 Sports & Hindi Live TV",
  description:
    "Cricket (Hindi live channels, Hindi YouTube highlights, BCCI and IPL highlights from 2008 to today), Formula 1 (English live channel, FullRaces replays from 2000 to today) and Hindi live TV channels (news, movies, sports, music, kids and more) with direct streams.",
  types: ["tv"],
  resources: ["catalog", "meta", "stream"],
  catalogs: [
    { type: "tv", id: "sports_cricket", name: "🏏 क्रिकेट • Cricket", extra: [{ name: "search", isRequired: false }] },
    { type: "tv", id: "sports_f1", name: "🏎️ Formula 1", extra: [{ name: "search", isRequired: false }] },
    {
      type: "tv",
      id: "hindi_tv",
      name: "📺 Hindi Live TV",
      extra: [
        { name: "genre", options: CATEGORIES },
        { name: "search", isRequired: false },
      ],
    },
  ],
  idPrefixes: ["sports_"],
  behaviorHints: { adult: false, p2p: false, configurable: false },
};

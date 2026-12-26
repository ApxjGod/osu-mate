// tosu, playing osu! by itself, for "Follow osu!" in the preview:
//   node scripts/preview/tosu.mjs [port] [pass|fail|fc|quit|unknown …]
// It goes round and round: song select, the map loading, the play, how it ended. With no names it plays each of
// them in turn. When tosu itself runs, use another port and tell the preview in its console:
//   localStorage["osu-mate-preview-tosu"] = "ws://127.0.0.1:<port>/websocket/v2"
import { serve } from "./socket.mjs";

/** what osu! shows, as tosu numbers it */
const [SELECT, PLAY, RESULTS] = [5, 2, 7];
/** notes a second */
const NOTES = 8;

// `map` is its place in the preview's library; `misses` when each comes, `health` where it runs out: song seconds
const ROUNDS = {
  pass: { map: 9, seconds: 34, misses: [8.2, 21], rate: 1.5 },
  fail: { map: 13, seconds: 60, misses: [6, 11, 12.6, 14.2, 15.4], health: 17 },
  fc: { map: 5, seconds: 30, misses: [] },
  quit: { map: 5, seconds: 30, misses: [], quit: 5 },
  unknown: { map: null, seconds: 20, misses: [], quit: 6 },
};

/** The round `s` seconds in, as [what osu! shows, the song's time, whether that stands still]; null once it's over.
 * After song select its music goes on for a bit, then the map waits just before its start. */
function phase({ seconds, health = Infinity, quit = Infinity, rate = 1 }, s) {
  if (s < 3) return [SELECT, 30 + s, false];
  if (s < 5) return [PLAY, 30 + s, false];
  if (s < 7) return [PLAY, -0.013, true];
  const song = (s - 7) * rate;
  if (song < Math.min(seconds + 1.5, health, quit)) return [PLAY, song, false];
  const since = (song - Math.min(seconds + 1.5, health, quit)) / rate;
  if (quit < seconds) return null;
  if (health < seconds) return since < 4 ? [PLAY, health + since * 0.2, true] : null;
  return since < 5 ? [RESULTS, seconds + 1.5 + since, false] : null;
}

const round = (value) => Math.round(value * 100) / 100;

function message(round_, s) {
  const now = phase(round_, s);
  if (!now) return null;
  const [state, song, still] = now;
  const { map, seconds, misses, health: out = Infinity, rate = 1 } = round_;
  const playing = state !== SELECT && s >= 5;
  const time = playing ? Math.max(0, Math.min(song, seconds, out)) : 0;
  const missed = misses.filter((at) => at <= time);
  const notes = Math.floor(time * NOTES);
  const runs = [0, ...missed, time];
  const combos = runs.slice(1).map((end, i) => Math.floor((end - runs[i]) * NOTES));
  const accuracy = round(notes ? 100 - (missed.length / notes) * 100 - 0.4 : 100);
  const rank = accuracy === 100 ? "SS" : accuracy >= 95 ? "S" : accuracy >= 90 ? "A" : "B";
  const health = out === Infinity ? 95 + 5 * Math.cos(time) : Math.max(0, Math.min(100, ((out - time) / 8) * 100));
  const pp = { current: Math.round(notes * 0.4) };
  return {
    state: { number: state, name: "" },
    game: { paused: still },
    beatmap: {
      // the preview takes the place back out of this
      checksum: map === null ? "f".repeat(32) : map.toString(16).padStart(32, "0"),
      isBreak: false,
      time: { live: Math.round(song * 1000), firstObject: 0, lastObject: seconds * 1000, mp3Length: 180_000 },
      stats: { maxCombo: seconds * NOTES },
      artist: "The preview",
      title: map === null ? "Not in the library" : `Map ${map}`,
      version: "Test",
    },
    play: {
      mode: { number: 3 },
      failed: playing && song >= out,
      accuracy,
      combo: { current: combos.at(-1), max: Math.max(...combos) },
      hits: playing ? { 300: notes - missed.length, 0: missed.length } : {},
      healthBar: { normal: health, smooth: health },
      rank: { current: rank },
      pp,
      mods: rate === 1 ? { number: 0, name: "", array: [], rate } : { number: 64, name: "DT", array: [{ acronym: "DT" }], rate },
    },
    ...(state === RESULTS && { resultsScreen: { scoreId: 9001, rank, accuracy, score: 812_345, maxCombo: Math.max(...combos), pp } }),
  };
}

const [first, ...others] = process.argv.slice(2);
const names = [first, ...others].filter((name) => name in ROUNDS);
const order = names.length ? names : Object.keys(ROUNDS);
const { all } = serve(Number(first) || 24_050, "/websocket/v2");
let turn = -1;
let since = 0;
setInterval(() => {
  let now = turn < 0 ? null : message(ROUNDS[order[turn % order.length]], (Date.now() - since) / 1000);
  if (!now) {
    since = Date.now();
    const name = order[++turn % order.length];
    console.log(name);
    now = message(ROUNDS[name], 0);
  }
  all(now);
}, 100);

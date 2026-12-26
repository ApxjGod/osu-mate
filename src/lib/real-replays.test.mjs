/* real-replays.test.mjs: judges the replays of a whole library, which should come out as lazer has judged them.
 *
 * They're written down first, by the test write_down_all in src-tauri/src/replay.rs. OSU_MATE_REPLAYS is the folder. */
import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { canReplay } from "./replay";
import { judge } from "./score-review";

const folder = process.env.OSU_MATE_REPLAYS;
const NAMES = ["perfect", "great", "good", "ok", "meh", "miss"];
/** lazer judges at the moment itself, but a replay only has whole ms: a few can fall to the other side */
const ALLOWED = 0.003;

it.skipIf(!folder)("judges like lazer", () => {
  const wrong = [];
  let judged = 0;
  for (const file of readdirSync(folder)) {
    const { chart, od, mods, rate, frames, counts, date, accuracy } = JSON.parse(readFileSync(`${folder}/${file}`, "utf8"));
    const replay = canReplay(chart.mode, mods) && judge(chart, od, mods, rate ?? 1, frames);
    if (!replay) continue;
    judged++;
    const ours = replay.stats(Infinity);
    // the other rulesets have results of their own, and more that count
    const known = NAMES.filter((_, i) => replay.results.includes(i));
    const all = known.reduce((sum, name) => sum + (counts[name] ?? 0), 0);
    const off = known.reduce((sum, name) => sum + Math.abs(ours.counts[NAMES.indexOf(name)] - (counts[name] ?? 0)), 0) / 2;
    if (off > Math.max(2, all * ALLOWED)) wrong.push([file.slice(0, 8), chart.mode, mods.join(""), new Date(date).toISOString().slice(0, 10), `${off} of ${all}`, accuracy, ours.accuracy].join(" "));
  }
  console.log(`${judged} replays, ${wrong.length} differ\n${wrong.join("\n")}`);
  expect(judged).toBeGreaterThan(0);
  expect(wrong.length).toBeLessThanOrEqual(judged * 0.02);
}, 600_000);

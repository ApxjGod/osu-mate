/* raised.ts: in osu!mania with 4 to 7 keys: the skills that a pass brought up, and what it's worth. */
import { fixed, pct } from "../../lib/format";
import { type GoalSkill, skillName } from "../../lib/goals";
import { historyLoading, historyNow, loadHistory, mapIndexOf } from "../../lib/history";
import { t } from "../../lib/i18n";
import { bestPerChart, isLeftOut, keysOf, looksOverrated, SKILLSETS, skills, ssrOf, vibroOut } from "../../lib/skills";
import { leftOutNow } from "../../lib/skills-left-out";
import { store } from "../../lib/store";
import type { LivePlay, MapRow } from "../../lib/types";
import { icon, type IconName } from "../../ui/icons";

/** "" if there's nothing to say about it. */
export function raisedHtml(play: LivePlay, map: MapRow): string {
  const keys = keysOf(map);
  if (play.mode !== 3 || map.mode !== 3 || keys < 4 || keys > 7 || play.rank === "F") return "";
  const head = `<header><h2 class="section-title">${t("Skills")} <span class="section-count num">${keys}K</span></h2><button class="btn btn-ghost btn-sm" type="button" data-do="skills">${icon("radar")}<span>${t("Open Skills")}</span></button></header>`;
  const history = historyNow();
  if (!history) loadHistory().catch(() => {});
  const own = history?.plays.find(({ mode, map: id, date, acc }) => mode === 3 && id === map.id && Math.abs(date - play.date) < 5000 && Math.abs(acc - play.accuracy) < 5e-4);
  // it may be on its way still, or somebody else's
  if (!own) return !history || historyLoading() ? `${head}<div class="skeleton" style="height:58px"></div>` : "";
  // some mods make another chart of it, which has no rating
  if (!own.ssr || own.wife === undefined) return "";

  const note = (art: IconName, text: string, button = "", warn = false): string => `<div class="play-note${warn ? " warn" : ""}">${icon(art)}<span>${text}</span>${button}</div>`;
  const act = (name: string, label: string): string => `<button class="btn btn-ghost btn-sm" type="button" data-do="${name}">${label}</button>`;
  if (vibroOut(own)) return head + note("info", own.vibro === "vibro" ? t("With this rate the map is vibro, so it doesn't count.") : t("MinaCalc has no rating for this map, so it doesn't count."));
  const leftOut = leftOutNow();
  if (isLeftOut(map, leftOut)) return head + note("eye-off", t("Doesn't count: you left this map out."), act("count", t("Count again")));

  const [before, after] = [own.date - 1, own.date].map((until) => skills(bestPerChart(history!.plays, mapIndexOf, store.snap!.maps, keys, { until, leftOut })));
  const all: [GoalSkill, number | null, number | null][] = [["overall", before.overall, after.overall], ...SKILLSETS.map((name, i): [GoalSkill, number | null, number | null] => [name, before.skills[i].value, after.skills[i].value])];
  const up = all.flatMap(([name, was, now]) => (now !== null && now - (was ?? 0) >= 0.005 ? [{ name, was, now }] : []));
  // where it stands out from all the others the most
  const counted = { ssr: own.ssr } as Parameters<typeof ssrOf>[0];
  const odd = SKILLSETS.map((name, i) => ({ name, worth: ssrOf(counted, i), skill: after.skills[i].value }))
    .filter(({ worth, skill }) => looksOverrated(worth, skill, after.plays)).sort((a, b) => b.worth / b.skill! - a.worth / a.skill!)[0];
  const words = [
    up.length ? "" : t("No skill went up this time."),
    t("In Etterna you'd have {wife} here, which makes this pass {value} overall.", { value: fixed(own.ssr[0], 2), wife: pct(own.wife) }),
    own.vibro === "adjusted" ? t("Vibro parts were cut out before rating.") : "",
  ];
  return `
    ${head}
    ${up.length ? `<div class="play-raised">${up.map(({ name, was, now }) => `<div><span>${skillName(name)}</span><b class="num">${fixed(now, 2)}</b><i class="num">${was === null ? t("new") : `+${fixed(now - was, 2)}`}</i></div>`).join("")}</div>` : ""}
    <p class="chart-note">${words.filter(Boolean).join(" ")}</p>
    ${odd ? note("alert", t("Far above your {skill}, maybe it's rated too high.", { skill: skillName(odd.name) }), act("leave-out", t("Leave out")), true) : ""}`;
}

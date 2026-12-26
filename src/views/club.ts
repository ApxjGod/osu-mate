/* club.ts — the club's challenge of the week: the same three maps for everyone who pasted its code,
 * and how you and your friends stand on them. osu! has the scores; the code is all that's shared. */
import { api, asApiError } from "../lib/api";
import { coachNow } from "../lib/coach";
import { needOnline } from "../lib/consent";
import { esc, pct, num } from "../lib/format";
import { historyNow } from "../lib/history";
import { keep, kept, type ClubNow } from "../lib/kept";
import { rankClub, readClub, writeClub } from "../lib/share-code";
import { store } from "../lib/store";
import type { MapRow, OtherScore } from "../lib/types";
import { isWeb } from "../lib/web-rows";
import { weekStart } from "../lib/sittings";
import { toast, uiPrompt } from "../ui/controls";
import { icon } from "../ui/icons";
import { t } from "../lib/i18n";

const RULESET = ["osu", "taiko", "fruits", "mania"] as const;
const scores = new Map<string, OtherScore | null>();
let busy = false;
let askedAt = 0;

export async function makeClub(): Promise<void> {
  const c = coachNow();
  if (!c?.level) return void toast(t("Pass a few more maps first, so osu!mate knows your level."));
  // three lengths of difficulty around your level, all on osu!'s leaderboards
  if (c.source === "loading") return void toast(t("Loading osu!'s maps…"));
  const setOf = (m: MapRow) => (isWeb(m) ? { id: m.web.set, title: m.web.title, status: 1 } : { id: store.snap!.sets[m.set].onlineId, title: store.snap!.sets[m.set].title, status: store.snap!.sets[m.set].status });
  const near = c.maps.filter((m) => m.onlineId && setOf(m).id && [1, 2, 4].includes(setOf(m).status) && m.length > 60_000 && m.length < 300_000);
  const picked = [-0.4, 0, 0.35].flatMap((d) => {
    const pool = near.filter((m) => Math.abs(m.sr - (c.level!.comfort + d)) < 0.15);
    return pool.length ? [pool[Math.floor(Math.random() * pool.length)]] : [];
  });
  const maps = [...new Map(picked.map((m) => [m.onlineId!, m])).values()];
  if (maps.length < 3) return void toast(c.source === "web" ? t("No map near your level was found.") : t("Your library doesn't have three ranked maps near your level."));
  const name = await uiPrompt(t("Three maps near your level, the same for everyone who pastes the code."), { title: t("New club challenge"), placeholder: t("Name"), confirmLabel: t("Make") });
  if (!name) return;
  const club: ClubNow = {
    name, week: weekStart(Date.now()), mode: c.mode,
    maps: maps.map((m) => ({ beatmap: m.onlineId!, set: setOf(m).id! })),
    titles: maps.map((m) => `${setOf(m).title} [${m.version}]`),
  };
  keep("club", club);
  await copyClub();
}

export async function copyClub(): Promise<void> {
  const c = kept("club");
  if (!c) return;
  await navigator.clipboard.writeText(writeClub(c)).then(() => toast(t("Code copied. Everyone in the club pastes it into osu!mate."), { kind: "success", timeout: 5000 }), () => toast(t("Couldn't access the clipboard"), { kind: "danger" }));
}

/** Takes a pasted club code in; false when there's none in it. */
export function takeClub(text: string): boolean {
  const c = readClub(text);
  if (!c) return false;
  const titles = c.maps.map((m) => {
    const x = store.snap?.maps.find((y) => y.onlineId === m.beatmap);
    return x ? `${store.snap!.sets[x.set].title} [${x.version}]` : "";
  });
  keep("club", { ...c, titles });
  scores.clear();
  askedAt = 0;
  toast(t("Club challenge “{name}” is on the Friends page.", { name: c.name }), { kind: "success" });
  return true;
}

const key = (user: number, beatmap: number, mode: number): string => `${user}/${beatmap}/${mode}`;

/** Asks osu! for everyone's scores and the names of maps that aren't here. */
export async function loadClub(force: boolean, draw: () => void): Promise<void> {
  const c = kept("club");
  const me = historyNow()?.player;
  if (!c || busy || (!force && Date.now() - askedAt < 5 * 60_000) || !(await needOnline())) return;
  busy = true;
  draw();
  try {
    if (c.titles.some((x) => !x)) {
      const titles = [...c.titles];
      for (const [i, m] of c.maps.entries()) if (!titles[i]) titles[i] = await api.osuBeatmap(m.beatmap).then((o) => `${o.title} [${o.version}]`);
      keep("club", { ...c, titles });
    }
    const people = [...(me?.id ? [me.id] : []), ...kept("friends").map((f) => f.id)];
    for (const id of people) {
      for (const m of c.maps) scores.set(key(id, m.beatmap, c.mode), await api.osuUserScore(m.beatmap, id, RULESET[c.mode]));
      draw();
    }
    askedAt = Date.now();
  } catch (e) {
    toast(asApiError(e).message, { kind: "danger" });
  } finally {
    busy = false;
    draw();
  }
}

export function clubHtml(): string {
  const c = kept("club");
  const make = `<button class="btn btn-primary btn-sm" type="button" data-club="make">${icon("plus")}<span>${c ? t("New challenge") : t("Make one")}</span></button>`;
  if (!c) return `<div class="empty-state">${icon("flag")}<div class="empty-title">${t("No club challenge yet")}</div><div class="empty-sub">${t("Three maps for everyone in your club. Make a challenge and send its code around, or paste one you got.")}</div>${make}</div>`;
  const me = historyNow()?.player;
  const people = [...(me?.id ? [{ id: me.id, name: me.name ?? t("You") }] : []), ...kept("friends")];
  const table = rankClub(people.map((p) => ({ name: p.name, scores: c.maps.map((m) => scores.get(key(p.id, m.beatmap, c.mode)) ?? null) })));
  const old = c.week < weekStart(Date.now());
  return `<div class="tr-sec-head"><div><h2 class="section-title">${esc(c.name)}</h2><p class="bt-hint">${old ? t("From an earlier week. Make a new one, or go on with it.") : t("This week's three maps. Best scores on osu! count; the most points lead.")}</p></div>
      <div class="club-tools"><button class="btn btn-sm" type="button" data-club="copy">${icon("copy")}<span>${t("Copy the code")}</span></button>${make}</div></div>
    <div class="club-maps">${c.maps.map((m, i) => `<button class="club-map" type="button" data-beatmap="${m.beatmap}"><img src="https://assets.ppy.sh/beatmaps/${m.set}/covers/card.jpg" alt="" loading="lazy" /><span>${esc(c.titles[i] || t("Beatmap {n}", { n: m.beatmap }))}</span></button>`).join("")}</div>
    <div class="player-strengths"><table><thead><tr><th></th>${c.maps.map((_, i) => `<th>${t("Map {n}", { n: i + 1 })}</th>`).join("")}<th>${t("Points")}</th></tr></thead><tbody>${table.map((p, i) => `<tr${p.name === me?.name ? ' class="is-you"' : ""}><th scope="row"><span class="num">${i + 1}</span> ${esc(p.name)}</th>${p.scores.map((s) => (s ? `<td><b class="num">${num(s.score)}</b><small class="num">${pct(s.acc)}${s.mods.filter((x) => x !== "CL").length ? ` ${esc(s.mods.filter((x) => x !== "CL").join(""))}` : ""}</small></td>` : `<td class="ps-none">–</td>`)).join("")}<td><b class="num">${p.points}</b></td></tr>`).join("")}</tbody></table></div>
    ${people.length < 2 ? `<p class="bt-hint">${t("Add the others as friends to see them here.")}</p>` : ""}${busy ? `<p class="bt-hint">${t("Asking osu!…")}</p>` : ""}`;
}

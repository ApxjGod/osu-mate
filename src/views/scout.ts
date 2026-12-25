/* scout.ts — a pool's Scout tab: an opponent from osu! beside you, by mod, and which of the pool's
 * maps their top plays and yours speak for. */
import { api, asApiError } from "../lib/api";
import { needOnline } from "../lib/consent";
import { esc, num, pct, stars } from "../lib/format";
import { historyNow } from "../lib/history";
import { rowsOf } from "../lib/insights";
import { mapIndexOf } from "../lib/history";
import { kindInfo, kindOfSlot, slotChart, type Pool } from "../lib/pools";
import { advise, kindOf, scout, type ScoutPlay } from "../lib/scout";
import { chartStars } from "./pool-picker";
import { store } from "../lib/store";
import type { Friend } from "../lib/types";
import { toast } from "../ui/controls";
import { icon } from "../ui/icons";
import { t } from "../lib/i18n";

const RULESET = ["osu", "taiko", "fruits", "mania"] as const;
let them: { f: Friend; mode: number } | null = null;

/** Your top plays, as osu! lists them. */
function yours(mode: number): ScoutPlay[] {
  const h = historyNow();
  if (!h || !store.snap) return [];
  return rowsOf(h, mode, store.snap.maps, store.snap.sets, mapIndexOf)
    .filter((r) => r.play.top !== undefined && r.play.pp)
    .map((r) => ({ beatmap: r.play.beatmapId, sr: r.sr, acc: r.play.acc, pp: r.play.pp!, mods: r.play.mods ?? [] }));
}
const theirs = (f: Friend): ScoutPlay[] => f.best.map((s) => ({ beatmap: s.beatmapId, sr: s.sr, acc: s.acc, pp: s.pp ?? 0, mods: s.mods }));

export function scoutHtml(p: Pool): string {
  const mode = p.mode;
  const form = `<form class="scout-form"><label class="br-search">${icon("user")}<input name="who" maxlength="30" autocomplete="off" spellcheck="false" placeholder="${t("Opponent's osu! name")}" aria-label="${t("Opponent's osu! name")}" value="${esc(them?.f.name ?? "")}" /></label><button class="btn btn-primary btn-sm" type="submit">${icon("search")}<span>${t("Scout")}</span></button></form>`;
  if (!them || them.mode !== mode)
    return `${form}<div class="empty-state pool-empty">${icon("radar")}<div class="empty-title">${t("Who are you up against?")}</div><div class="empty-sub">${t("Their top plays beside yours: what they're good at, and which of this pool's maps to pick or ban.")}</div></div>`;
  const you = yours(mode);
  const opp = theirs(them.f);
  if (!opp.length) return `${form}<div class="bt-hint">${t("They have no top plays in this ruleset.")}</div>`;
  const a = scout(you);
  const b = scout(opp);
  const mods = ["NM", "HD", "HR", "DT", "FM"].filter((m) => a.some((l) => l.mod === m) || b.some((l) => l.mod === m));
  const cell = (list: typeof a, m: string) => {
    const l = list.find((x) => x.mod === m);
    return l ? `<td><b class="num">${stars(l.sr)}★</b><small class="num">${pct(l.acc, 1)} · ${num(Math.round(l.pp))}pp · ${num(l.n)}×</small></td>` : `<td class="ps-none">–</td>`;
  };
  const slots = p.slots.flatMap((s) => {
    const c = slotChart(s);
    const k = kindOfSlot(p, s.slot);
    const sr = c && k ? chartStars(c, []) : null;
    return c && k && sr !== null ? [{ slot: s.slot, sr, kind: kindOf(k.mods), beatmap: c.beatmapId, title: c.title, color: kindInfo(k.code).color, tb: k.code === "TB" }] : [];
  });
  // a tiebreaker is neither picked nor banned
  const tips = you.length ? advise(you, opp, slots.filter((s) => !s.tb)) : [];
  const words = { pick: t("Pick"), ban: t("Ban"), even: t("Even") };
  return `${form}
    <div class="player-strengths"><table><thead><tr><th></th>${mods.map((m) => `<th><span class="slot-code" style="--k:${kindInfo(m).color}">${m === "FM" ? t("Mixed") : m}</span></th>`).join("")}</tr></thead><tbody>
      <tr><th scope="row">${t("You")}</th>${mods.map((m) => cell(a, m)).join("")}</tr>
      <tr><th scope="row">${esc(them.f.name)}${them.f.rank ? ` <small class="num">#${num(them.f.rank)}</small>` : ""}</th>${mods.map((m) => cell(b, m)).join("")}</tr></tbody></table></div>
    <p class="bt-hint">${t("Stars of the harder half of each one's top plays, before the mods, with the accuracy and how many there are.")}</p>
    ${tips.length ? `<h2 class="section-title">${t("Pick and ban")}</h2><div class="scout-tips">${tips.map((x) => {
      const s = slots.find((y) => y.slot === x.slot)!;
      return `<div class="scout-tip is-${x.say}"><span class="slot-code" style="--k:${s.color}">${esc(x.slot)}</span><span class="scout-name">${esc(s.title)}</span><b>${words[x.say]}</b></div>`;
    }).join("")}</div><p class="bt-hint">${t("An estimate from top plays, best for you first. It doesn't know who has practised the pool.")}</p>` : `<p class="bt-hint">${you.length ? t("Fill the pool's slots to see what to pick and ban.") : t("osu!mate needs your top plays for this. Log in with osu! and sync your scores.")}</p>`}`;
}

export async function scoutPlayer(form: HTMLFormElement, p: Pool, done: () => void): Promise<void> {
  const who = form.querySelector("input")!.value.trim();
  if (!who || !(await needOnline())) return;
  const btn = form.querySelector("button")!;
  btn.disabled = true;
  const mode = p.mode;
  try {
    them = { f: await api.osuFriend(who, RULESET[mode]), mode };
    done();
  } catch (e) {
    toast(asApiError(e).message, { kind: "danger" });
  } finally {
    btn.disabled = false;
  }
}


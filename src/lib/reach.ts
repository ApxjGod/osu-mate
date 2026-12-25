/* reach.ts — osu!mate outside its window: the system's notifications, the tray icon, posts to the
 * player's own Discord channel, and the phone page. All of it off until switched on in Settings
 * (notifications only come while osu!mate isn't the window in front). */
import { api, asApiError, osuCoverUrl } from "./api";
import { coachMode, coachNow } from "./coach";
import { isWeb } from "./web-rows";
import { num, pct, stars } from "./format";
import { historyEvents, historyNow, mapIndexOf } from "./history";
import { modKey } from "./insights";
import { keep, kept } from "./kept";
import { playMods, sessionStart } from "./live";
import { changes, standingOf } from "./standing";
import { events, store } from "./store";
import type { Play } from "./types";
import { toast } from "../ui/controls";
import { t, tn } from "./i18n";

/** A notification, when it's wanted and osu!mate isn't being looked at. */
export function tell(text: string): void {
  if (store.prefs.notifications && !document.hasFocus()) void api.notify("osu!mate", text).catch((e) => console.warn("[notify]", asApiError(e).message));
}

function nameOf(p: Play): { title: string; version: string; set?: number; sr?: number } {
  const snap = store.snap;
  const m = snap?.maps[mapIndexOf(p.map) ?? -1];
  if (m) return { title: `${snap!.sets[m.set].artist} - ${snap!.sets[m.set].title}`, version: m.version, set: snap!.sets[m.set].onlineId, sr: m.sr };
  const o = p.beatmap !== undefined ? historyNow()?.beatmaps[p.beatmap] : undefined;
  return { title: o ? `${o.artist} - ${o.title}` : t("a map"), version: o?.version ?? "", sr: o?.sr };
}

/** the post a new top play makes */
export function postOf(p: Play): { title: string; text: string; url?: string; image?: string } {
  const n = nameOf(p);
  return {
    title: `${n.title}${n.version ? ` [${n.version}]` : ""}`,
    text: [`**${num(Math.round(p.pp ?? 0))}pp** · ${pct(p.acc)} · ${modKey(p)}${n.sr ? ` · ${stars(n.sr)}★` : ""}`, t("Number {n} in the top plays", { n: num(p.top ?? 0) })].join("\n"),
    url: p.beatmapId ? `https://osu.ppy.sh/beatmaps/${p.beatmapId}` : undefined,
    image: n.set ? osuCoverUrl(n.set) : undefined,
  };
}

/** Against what stood here last time: a word when it got worse, a post when it got better. */
function compare(): void {
  const h = historyNow();
  if (!h?.syncedAt) return;
  const all = { ...kept("standing") };
  let changed = false;
  (["osu", "taiko", "fruits", "mania"] as const).forEach((key, mode) => {
    const now = standingOf(h.plays, mode, h.stats[key], h.syncedAt!);
    if (now.pp === null && !now.top.length) return;
    const before = all[key];
    if (before && before.at >= now.at) return;
    all[key] = now;
    changed = true;
    if (!before) return;
    const c = changes(before, now, h.plays, mode);
    if (mode === coachMode()) {
      const said: string[] = [];
      if (c.rank) said.push(t("Your rank went from #{from} to #{to}.", { from: num(c.rank.from), to: num(c.rank.to) }));
      if (c.pp) said.push(t("Your pp went from {from} to {to}.", { from: num(Math.round(c.pp.from)), to: num(Math.round(c.pp.to)) }));
      if (c.lost.length) said.push(tn(c.lost.length, "{n} of your top plays is gone.", "{n} of your top plays are gone."));
      if (said.length) {
        toast(said.join(" "), { timeout: 9000 });
        tell(said.join(" "));
      }
    }
    const hook = store.prefs.webhook;
    if (hook?.on && hook.url) {
      const least = hook.top || 100;
      void (async () => {
        for (const p of c.fresh.filter((p) => p.top! <= least).slice(0, 5)) await api.discordPost(hook.url, postOf(p));
      })().catch((e) => toast(t("Couldn't post to Discord: {error}", { error: asApiError(e).message }), { kind: "danger", timeout: 6000 }));
    }
  });
  if (changed) keep("standing", all);
}

// ── phone ─────────────────────────────────────────────────────────────────

let phoneTimer = 0;
/** What the phone page shows, in the UI's words. */
async function phoneState(): Promise<unknown> {
  const live = await api.livePlays(Date.now() - 86_400_000).catch(() => []);
  const from = sessionStart(live.map((p) => ({ date: p.date })));
  const session = live.filter((p) => p.date >= from - 1);
  const c = coachNow();
  const daily = c?.daily;
  const set = daily && (isWeb(daily.map) ? daily.map.web : store.snap!.sets[daily.map.set]);
  const parts: unknown[] = [];
  parts.push(session.length
    ? { title: t("This session"), stats: [[t("Plays"), num(session.length)], [t("Accuracy"), pct(session.reduce((s, p) => s + p.accuracy, 0) / session.length)]], rows: session.slice(0, 8).map((p) => ({ title: p.title ?? "?", sub: [p.version, playMods(p)].filter(Boolean).join(" · "), end: pct(p.accuracy) })) }
    : { title: t("This session"), hint: t("Nothing played yet") });
  if (daily && set) parts.push({ title: t("Today's challenge"), rows: [{ title: set.title, sub: `${daily.map.version} · ${stars(daily.map.sr)}★`, end: pct(daily.acc, 0) }] });
  const later = kept("later").slice(0, 10);
  if (later.length) parts.push({ title: t("Play later"), rows: later.map((x) => ({ title: x.title, sub: `${x.artist} · ${x.version}`, end: `${stars(x.sr)}★` })) });
  const s = historyNow()?.stats[(["osu", "taiko", "fruits", "mania"] as const)[coachMode()]];
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  return { title: historyNow()?.player?.name ?? "osu!mate", sub: s?.pp ? `${num(Math.round(s.pp))}pp${s.rank ? ` · #${num(s.rank)}` : ""}` : "", accent, parts };
}

export function feedPhone(on: boolean): void {
  clearInterval(phoneTimer);
  if (!on) return;
  const send = () => void phoneState().then((s) => api.setPhone(s)).catch((e) => console.warn("[phone]", asApiError(e).message));
  send();
  phoneTimer = window.setInterval(send, 5000);
}

// ── start ─────────────────────────────────────────────────────────────────

export const syncTray = (): Promise<void> => api.setTray(store.prefs.tray === true, t("Open osu!mate"), t("Quit"));

export function initReach(): void {
  if (store.prefs.tray) void syncTray().catch((e) => console.warn("[tray]", asApiError(e).message));
  events.on("prefs", (p) => "tray" in p && void syncTray().catch((e) => toast(asApiError(e).message, { kind: "danger" })));
  historyEvents.on("history", compare);
  // the window may have been reloaded while the page was on
  void api.phonePage().then((p) => p && feedPhone(true)).catch(() => {});
}

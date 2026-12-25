/* skin-compare.ts — two of your skins side by side on the same osu! map at the same moment, with the
 * mix (views/skin-mixer.ts) among them. */
import { thumbUrl } from "../lib/api";
import { loadChart } from "../lib/charts";
import { displayArtist, displayTitle, esc } from "../lib/format";
import { currentSkin, loadSkin, loadSkinList, MIX_ID } from "../lib/skin/skins";
import { SongClock } from "../lib/song-clock";
import { setPrefs, store } from "../lib/store";
import type { ChartData, SkinEntry, SkinList } from "../lib/types";
import { player } from "../player";
import { closeAnimated, createSelect, toast } from "../ui/controls";
import { icon } from "../ui/icons";
import { OsuPlayfield } from "../ui/osu/playfield";
import { createOsuRenderer } from "../ui/osu/renderers";
import { t } from "../lib/i18n";
import { randomMap } from "./skin-tryout";

let open: (() => void) | null = null;

/** `used`: one of them was picked for the playfield. */
export async function openSkinCompare(used?: () => void): Promise<void> {
  const list: SkinList | null = await loadSkinList().catch(() => null);
  const all: SkinEntry[] = [...(store.prefs.skinMix ? [{ id: MIX_ID, name: t("Your mix"), creator: "", kind: "legacy" as const, protected: false }] : []), ...(list?.skins ?? [])];
  if (!list || all.length < 2) return void toast(t("There's nothing to compare: osu!lazer has only one skin."));
  open?.();
  const first = currentSkin(list, 0).id;
  const ids = [first, (all.find((s) => s.id !== first && s.kind === "legacy") ?? all.find((s) => s.id !== first)!).id];
  const el = document.createElement("div");
  el.className = "modal-backdrop dialog-backdrop skin-try skin-vs";
  const side = (i: number) => `<div class="skin-vs-side" data-side="${i}"><div class="skin-vs-pick"></div><div class="skin-try-stage"><img class="skin-try-bg" alt="" /><canvas aria-label="${t("Playfield")}"></canvas></div><button class="btn btn-sm" type="button" data-use="${i}">${icon("check")}<span>${t("Use this one")}</span></button></div>`;
  el.innerHTML = `<section class="modal-panel skin-vs-panel" role="dialog" aria-modal="true" aria-label="${t("Compare skins")}" tabindex="-1">
      <header class="skin-try-head"><div class="skin-try-who"><h2>${t("Compare skins")}</h2><span class="skin-try-sub"></span></div>
        <button class="btn btn-sm" type="button" data-act="map">${icon("shuffle")}<span>${t("Another map")}</span></button>
        <button class="icon-btn" type="button" data-act="play" aria-label="${t("Play or pause")}" data-tip="${t("Play or pause")}">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button>
        <button class="icon-btn" type="button" data-act="close" aria-label="${t("Close")}">${icon("x")}</button></header>
      <div class="skin-vs-two">${side(0)}${side(1)}</div></section>`;
  const before = player.session();
  const clock = new SongClock();
  const fields: (OsuPlayfield | null)[] = [null, null];
  const jobs = [0, 0];
  let data: ChartData | null = null;
  let mapIdx = -1;
  let raf = 0;
  let closed = false;

  const build = async (i: number) => {
    const entry = all.find((s) => s.id === ids[i]);
    if (!data || !entry) return;
    const job = ++jobs[i];
    const d = data;
    try {
      const renderer = await createOsuRenderer(await loadSkin(entry, list), list, d);
      if (closed || job !== jobs[i] || d !== data) return;
      if (fields[i]?.data === d) fields[i]!.setRenderer(renderer);
      else fields[i] = new OsuPlayfield(el.querySelectorAll("canvas")[i], d, renderer);
    } catch (e) {
      console.warn("[skin] compare", entry.name, e);
      if (job === jobs[i]) toast(t("{name} couldn't be read.", { name: entry.name }), { kind: "danger" });
    }
  };
  const track = () => {
    const snap = store.snap;
    const now = player.now;
    if (!snap || !now) return;
    const m = snap.maps[now.map];
    if (m.mode !== 0) return nextMap();
    if (now.map === mapIdx) return;
    mapIdx = now.map;
    data = null;
    fields[0] = fields[1] = null;
    const set = snap.sets[m.set];
    el.querySelector(".skin-try-sub")!.innerHTML = esc(`${displayArtist(set, store.prefs.unicode)} — ${displayTitle(set, store.prefs.unicode)} [${m.version}]`);
    const art = m.bg ?? set.bg;
    el.querySelectorAll<HTMLImageElement>(".skin-try-bg").forEach((b) => {
      b.hidden = !art;
      if (art) b.src = thumbUrl(art, 1280);
    });
    loadChart(m.id).then((d) => {
      if (closed || mapIdx !== now.map) return;
      data = d;
      void build(0);
      void build(1);
    }, () => !closed && nextMap());
  };
  const nextMap = () => {
    const mi = randomMap();
    if (mi === null) return void toast(t("Your library has no osu! maps to try it on."));
    const m = store.snap!.maps[mi];
    const at = m.preview && m.preview > 0 && m.preview < m.length ? m.preview : m.length * 0.25;
    player.playSet(m.set, mi, [m.set], { at: Math.max(0, at - 1500) / 1000 });
  };
  for (const i of [0, 1]) {
    const sel = createSelect<string>(all.map((s) => ({ value: s.id, label: s.name })), ids[i], (v) => {
      ids[i] = v;
      void build(i);
    }, {});
    el.querySelectorAll(".skin-vs-pick")[i].appendChild(sel.el);
  }
  const frame = () => {
    const a = player.audio;
    const ms = clock.read(a.currentTime * 1000, performance.now(), a.playbackRate || 1, player.playing);
    for (const f of fields) f?.draw(ms, player.rate);
    raf = requestAnimationFrame(frame);
  };
  const playing = () => el.classList.toggle("playing", player.playing);
  const offs = [player.bus.on("track", track), player.bus.on("state", (on) => {
    playing();
    if (!on && player.audio.ended) nextMap();
  })];
  const close = () => {
    if (closed) return;
    closed = true;
    open = null;
    cancelAnimationFrame(raf);
    offs.forEach((f) => f());
    window.removeEventListener("keydown", onKey, true);
    player.resume(before);
    closeAnimated(el);
  };
  const onKey = (e: KeyboardEvent) => {
    if (document.querySelector(".menu, .popover")) return;
    if (e.key === "Escape") close();
    else if (e.key === " " && !(e.target as Element).closest?.("button, input")) player.toggle();
    else if (e.key === "Tab" || e.key === "Enter" || (e.target as Element).closest?.("button, input")) return;
    else return e.stopImmediatePropagation();
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener("keydown", onKey, true);
  el.addEventListener("click", (e) => {
    const target = e.target as Element;
    const act = target.closest<HTMLElement>("[data-act]")?.dataset.act;
    const use = target.closest<HTMLElement>("[data-use]")?.dataset.use;
    if (e.target === el || act === "close") close();
    else if (act === "map") nextMap();
    else if (act === "play") player.toggle();
    else if (use !== undefined) {
      const id = ids[+use];
      // picking lazer's own skin means following lazer
      setPrefs({ playfieldSkin: id === list.selected ? null : id });
      used?.();
      toast(t("The playfield uses {name} now.", { name: all.find((s) => s.id === id)!.name }), { kind: "success" });
      close();
    }
  });
  document.body.appendChild(el);
  open = close;
  el.querySelector<HTMLElement>(".skin-vs-panel")!.focus({ preventScroll: true });
  playing();
  if (player.now && store.snap?.maps[player.now.map]?.mode === 0) {
    track();
    if (!player.playing) player.toggle();
  } else nextMap();
  raf = requestAnimationFrame(frame);
}

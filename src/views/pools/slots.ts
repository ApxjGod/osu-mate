/* slots.ts: the Slots tab: how hard each slot is as bars, and what's in it, kind by kind. The exact stars and pp with
 * a slot's mods come a moment later. */
import { api, osuMapUrl } from "../../lib/api";
import { openUrl } from "@tauri-apps/plugin-opener";
import { bpm, duration, esc, fixed, num, srChip } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { importSets, importTarget } from "../../lib/importing";
import { clearPoolSlot, kindInfo, kindOfSlot, modText, type Pool, poolById, type PoolKind, poolSlot, type PoolSlot, rateOf, setPoolSlot, setPoolSlotNote, slotChart, slotCodes, slotMapIdx, type SlotNumbers, slotNumbers, swapPoolSlots } from "../../lib/pools";
import { ppText } from "../../lib/pp";
import { store } from "../../lib/store";
import { player } from "../../player";
import { type MenuEntry, openMenu, toast, uiPrompt } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { openSet } from "../actions";
import { asksSomething, codesOf, heldShare, isKind, pickFor, starsIn } from "./fit";
import { openSlotPicker } from "./picker";
import { barHeights } from "./showcase";
import { artHtml, codeTag, pictureOf, starSpan } from "./words";

type Spot = Element | { x: number; y: number };
const MANIA = 3;

export function slotsHtml(pool: Pool): string {
  const codes = slotCodes(pool.categories);
  const empty = codes.length - pool.slots.length;
  return `
    <div class="panel pool-curve" role="group" aria-label="${t("How hard each slot is")}">
      ${codes.map((code, i) => `<button type="button" data-jump="${esc(code)}" style="--k:${kindInfo(kindOfSlot(pool, code)!.code).color};--i:${i}"><output class="num"></output><i></i><span>${esc(code)}</span></button>`).join("")}
    </div>
    ${empty ? `
      <div class="pool-fill"><span>${tn(empty, "{n} slot is still empty.", "{n} slots are still empty.")}</span>
        <button class="btn btn-sm" type="button" data-do="fill" data-tip="${t("Takes maps of your library that suit each slot. Your own picks stay.")}">${icon("shuffle")}<span>${t("Fill them for me")}</span></button></div>` : ""}
    ${pool.categories.map((kind) => kindHtml(pool, kind)).join("")}`;
}

function kindHtml(pool: Pool, kind: PoolKind): string {
  const { name } = kindInfo(kind.code);
  return `
    <section class="pool-kind" data-kind="${esc(kind.code)}">
      <header>${codeTag(kind.code)}<h2>${esc(name)}</h2>${kind.mods.map((mod) => `<span class="mod-tag">${mod}</span>`).join("")}<span class="pool-span num"></span></header>
      ${codesOf(kind).map((code) => slotHtml(pool, kind, code)).join("")}
    </section>`;
}

function slotHtml(pool: Pool, kind: PoolKind, code: string): string {
  const slot = poolSlot(pool, code);
  if (!slot) {
    return `<button class="slot empty" type="button" data-slot="${esc(code)}">${codeTag(code)}<span class="slot-plus">${icon("plus")}</span><span>${t("Pick a map")}</span><small>${t("or drop one here from the library")}</small></button>`;
  }
  const chart = slotChart(slot);
  const more = `<button class="icon-btn sm" type="button" data-do="more" aria-label="${t("More")}">${icon("more-vert")}</button>`;
  const note = slot.note ? `<p>${esc(slot.note)}</p>` : "";
  if (!chart) {
    const known = slot.onlineId ? t("osu! beatmap {id}", { id: slot.onlineId }) : slot.md5;
    return `<div class="slot gone" data-slot="${esc(code)}" draggable="true">${codeTag(code)}${artHtml("")}<span class="slot-song"><b>${t("Not in your library any more")}</b><span>${esc(known)}</span></span><span class="slot-end">${more}</span>${note}</div>`;
  }
  const { mode, length, objects, category, mapIdx, title, artist, version, creator } = chart;
  const rate = rateOf(kind.mods);
  const facts = [duration(length / rate), `${bpm(chart.bpm * rate)} BPM`, mode === MANIA && objects && `LN ${Math.round(heldShare(chart) * 100)}%`, mode === MANIA && esc(category)];
  const odd = asksSomething(pool, kind.code) && !isKind(kind.code, chart);
  const own = mapIdx !== undefined;
  const button = own
    ? `<button class="icon-btn sm slot-play" type="button" data-do="play">${icon("play", "ic-play")}${icon("pause", "ic-pause")}</button>`
    : `<button class="icon-btn sm" type="button" data-do="get" aria-label="${t("Download the set")}" data-tip="${t("Download the set")}">${icon("download")}</button>`;
  return `
    <div class="slot" data-slot="${esc(code)}"${own ? ` data-map="${mapIdx}"` : ""} role="button" tabindex="0" draggable="true">
      ${codeTag(code)}${artHtml(pictureOf(chart, 160))}
      <span class="slot-song"><b>${esc(title)}${own ? "" : `<small>${t("not in your library")}</small>`}</b><span>${[artist, version, creator].map(esc).join(" · ")}</span></span>
      <span class="slot-facts num">${odd ? `<span class="warn" data-tip="${t("This isn't much like {kind}", { kind: esc(kindInfo(kind.code).name.toLowerCase()) })}">${icon("alert")}</span>` : ""}${facts.filter(Boolean).join(" · ")}</span>
      <span class="slot-stars">${srChip(starsIn(pool, code)!)}</span>
      <span class="slot-pp num"></span>
      <span class="slot-end">${button}${more}</span>${note}
    </div>`;
}

/** What's worked out about a pool that's on the page. */
export class Numbers {
  private readonly exact = new Map<string, SlotNumbers>();

  /** `stands`: whether the page still shows this pool. */
  constructor(private readonly root: HTMLElement, private readonly pool: Pool, stands: () => boolean) {
    this.draw();
    for (const slot of pool.slots) {
      const [chart, kind] = [slotChart(slot), kindOfSlot(pool, slot.slot)];
      if (chart && kind) void slotNumbers(chart.ppId, kind.mods).then((numbers) => {
        if (!numbers || !stands()) return;
        this.exact.set(slot.slot, numbers);
        this.draw();
      });
    }
  }

  private stars(code: string): number | null {
    return this.exact.get(code)?.stars ?? starsIn(this.pool, code);
  }
  /** How hard the pool is, from the easiest to the hardest slot. */
  span(codes = slotCodes(this.pool.categories)): string {
    return starSpan(codes.map((code) => this.stars(code)).filter((stars) => stars !== null));
  }

  private draw(): void {
    const codes = slotCodes(this.pool.categories);
    const stars = codes.map((code) => this.stars(code));
    const heights = barHeights(stars);
    this.root.querySelectorAll<HTMLElement>("[data-jump]").forEach((bar, i) => {
      const known = stars[i];
      bar.classList.toggle("none", known === null);
      bar.style.setProperty("--h", heights[i].toFixed(3));
      bar.querySelector("output")!.textContent = known === null ? "" : fixed(known, 2);
      bar.setAttribute("aria-label", known === null ? t("{slot}: empty", { slot: codes[i] }) : `${codes[i]}: ${fixed(known, 2)}★`);
    });
    for (const part of this.root.querySelectorAll<HTMLElement>(".pool-kind")) {
      part.querySelector(".pool-span")!.textContent = this.span(codesOf(this.pool.categories.find(({ code }) => code === part.dataset.kind)!));
    }
    for (const [code, { stars: exact, max }] of this.exact) {
      const row = this.root.querySelector(`.slot[data-slot="${code}"]`);
      if (!row?.querySelector(".slot-pp:empty")) continue;
      row.querySelector(".slot-stars")!.innerHTML = srChip(exact);
      const mods = modText(kindOfSlot(this.pool, code)!.mods);
      row.querySelector(".slot-pp")!.innerHTML = `${mods ? `<small>${mods}</small>` : ""}<b>${ppText(max)}</b>pp`;
    }
    this.root.dispatchEvent(new Event("numbers"));
  }
}

/** How long all of it is, at the speeds it's played at. */
export const poolLength = (pool: Pool): number => pool.slots.reduce((sum, slot) => sum + (slotChart(slot)?.length ?? 0) / rateOf(kindOfSlot(pool, slot.slot)?.mods ?? []), 0);

// ── what's done with them ──

/** The library's maps in the order of the slots. */
const ownMaps = (pool: Pool): number[] => slotCodes(pool.categories).flatMap((code) => slotMapIdx(poolSlot(pool, code)) ?? []);
export function playPool(pool: Pool, first = ownMaps(pool)[0]): void {
  const { maps } = store.snap!;
  if (first === undefined) return void toast(t("None of its maps are in your library yet."));
  player.playSet(maps[first].set, first, ownMaps(pool).map((place) => maps[place].set));
}

/** Puts a fitting map of the library into every empty slot, one after the other, as each says what the next should be. */
export async function fillPool(id: string): Promise<void> {
  const filled: string[] = [];
  let missed = 0;
  for (const code of slotCodes(poolById(id)?.categories ?? [])) {
    const pool = poolById(id);
    if (!pool || poolSlot(pool, code)) continue;
    const place = pickFor(pool, code);
    if (place === undefined) missed++;
    else {
      await setPoolSlot(id, code, place);
      if (!poolSlot(poolById(id)!, code)) return;
      filled.push(code);
    }
  }
  if (!filled.length) return void toast(t("Your library has nothing that suits the empty slots."));
  const said = tn(filled.length, "{n} slot filled", "{n} slots filled");
  toast(missed ? `${said}. ${tn(missed, "{n} slot has no fitting map.", "{n} slots have no fitting map.")}` : said, {
    kind: "success", timeout: 9000,
    action: { label: t("Undo"), run: async () => {
      for (const code of filled) await clearPoolSlot(id, code);
    } },
  });
}

export async function download({ online }: PoolSlot): Promise<void> {
  if (!online?.setId) return;
  if (importTarget() === "lazer") {
    const lazer = await api.lazerImportStatus().catch(() => null);
    if (!lazer?.ready) {
      const why = lazer?.reason === "running" ? t("Close osu!lazer to add sets") : lazer?.message ?? t("osu!lazer can't take sets right now");
      return void toast(why, { kind: "danger", timeout: 3500 });
    }
  }
  const begun = importSets([{ id: online.setId, title: `${online.artist} - ${online.title}` }]);
  if (begun !== "none") toast(begun === "queued" ? t("Added after the import that's running") : t("Downloading {title}…", { title: online.title }), { timeout: 2600 });
}

export function openSlot(pool: Pool, code: string): void {
  const slot = poolSlot(pool, code);
  const place = slotMapIdx(slot);
  const online = slot?.online;
  if (place !== undefined) openSet(store.snap!.maps[place].set, place);
  else if (online?.setId) void openUrl(osuMapUrl(online.setId, online.beatmapId, online.mode));
  else openSlotPicker(pool.id, code);
}

export function slotMenu(at: Spot, pool: Pool, code: string): void {
  const slot = poolSlot(pool, code);
  if (!slot) return openSlotPicker(pool.id, code);
  const place = slotMapIdx(slot);
  const there: MenuEntry[] = place !== undefined ? [
    { label: t("Play"), icon: "play", action: () => playPool(pool, place) },
    { label: t("Open beatmap set"), icon: "library", action: () => openSlot(pool, code) },
  ] : slot.online?.setId ? [
    { label: t("Download the set"), icon: "download", action: () => void download(slot) },
    { label: t("Open on osu!"), icon: "external", action: () => openSlot(pool, code) },
  ] : [];
  openMenu(at, [
    ...there,
    { label: t("Another map like it…"), icon: "similar", action: () => openSlotPicker(pool.id, code) },
    { label: t("Move to…"), icon: "arrow-right", action: () => void setTimeout(() => moveMenu(at, pool, code)) },
    { label: slot.note ? t("Change the note…") : t("Add a note…"), icon: "tag", action: () => void writeNote(pool, slot) },
    "sep",
    { label: t("Take out of the pool"), icon: "x", danger: true, action: () => void clearPoolSlot(pool.id, code) },
  ], { minWidth: 220 });
}

function moveMenu(at: Spot, pool: Pool, code: string): void {
  const others = slotCodes(pool.categories).filter((one) => one !== code);
  openMenu(at, [{ group: t("Move {slot} to", { slot: code }) }, ...others.map((one): MenuEntry => {
    const there = poolSlot(pool, one);
    const title = slotChart(there)?.title;
    return { label: one, hint: !there ? t("empty") : title ? t("swap with {title}", { title }) : t("swap"), action: () => void swapPoolSlots(pool.id, code, one) };
  })], { minWidth: 240 });
}

async function writeNote({ id }: Pool, { slot, note }: PoolSlot): Promise<void> {
  const written = await uiPrompt("", { title: t("Note for {slot}", { slot }), value: note, placeholder: t("Why this map? What's hard in it?"), confirmLabel: t("Save"), maxLength: 2000, canBeEmpty: true });
  if (written !== null) void setPoolSlotNote(id, slot, written);
}

export const filledText = (pool: Pool): string => t("{n} of {total} slots", { n: num(pool.slots.length), total: num(slotCodes(pool.categories).length) });

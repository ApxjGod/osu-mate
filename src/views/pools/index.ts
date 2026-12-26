/* index.ts: the Tournament page, and a pool in four tabs: its slots, its matches, its players, and an opponent beside
 * the player. Maps are dragged from slot to slot, or into one from the library. */
import { DRAG_TYPE } from "../../lib/collections";
import { duration, esc } from "../../lib/format";
import { mapIndexOf } from "../../lib/history";
import { t } from "../../lib/i18n";
import { matchById, matchesOf, matchList } from "../../lib/matches";
import { deletePool, fitsPool, type Pool, poolById, poolList, poolRuleset, poolSlot, setPoolSlot, swapPoolSlots, updatePool } from "../../lib/pools";
import { go } from "../../lib/router";
import { events, store } from "../../lib/store";
import { player } from "../../player";
import { wireCovers } from "../../ui/cards";
import { attachSegIndicator, openMenu, toast, uiConfirm, uiPrompt } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { openOverlayDialog } from "../stream/scoreboard";
import { overlayEvents } from "../stream/server";
import { scoutHtml, scoutPlayer } from "../scout";
import { openKindsDialog } from "./kinds";
import { listHtml, matchRows } from "./list";
import { openMatchDialog } from "./match-dialog";
import { playersHtml } from "./players";
import { shareMenu } from "./share";
import { download, filledText, fillPool, Numbers, openSlot, playPool, poolLength, slotMenu, slotsHtml } from "./slots";
import { emptyHtml } from "./words";

export type PoolTab = "slots" | "matches" | "players" | "scout";

/** what a slot that's dragged carries: its name */
const SLOT = "application/x-osu-mate-slot";

export class PoolsView {
  readonly el = document.createElement("section");
  private readonly offs: (() => void)[];
  private filling = false;
  /** the slots as they were drawn last: only another one comes in anew */
  private before = new Map<string, string>();

  constructor(private readonly id?: string, private tab: PoolTab = "slots") {
    this.el.className = "view pools-view";
    wireCovers(this.el);
    const draw = (): void => this.draw();
    this.offs = [
      poolList.bus.on("changed", draw), matchList.bus.on("changed", draw), overlayEvents.on("change", draw), events.on("library", draw),
      events.on("prefs", (changed) => "unicode" in changed && this.draw()),
      player.bus.on("state", () => this.sync()), player.bus.on("track", () => this.sync()),
    ];
    this.el.addEventListener("click", ({ target }) => this.click(target as Element));
    this.el.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || !(event.target as Element).matches(".slot[role=button]")) return;
      event.preventDefault();
      this.click(event.target as Element);
    });
    this.el.addEventListener("submit", (event) => {
      event.preventDefault();
      const { pool } = this;
      if (pool) void scoutPlayer(event.target as HTMLFormElement, pool, () => this.tab === "scout" && this.draw());
    });
    this.el.addEventListener("contextmenu", (event) => {
      const code = (event.target as Element).closest<HTMLElement>(".slot:not(.empty)")?.dataset.slot;
      if (!code || !this.pool) return;
      event.preventDefault();
      slotMenu({ x: event.clientX, y: event.clientY }, this.pool, code);
    });
    this.dragging();
    if (poolList.loaded) this.draw();
    else void poolList.load();
  }
  destroy(): void {
    for (const off of this.offs) off();
    this.el.remove();
  }

  private get pool(): Pool | undefined {
    return this.id ? poolById(this.id) : undefined;
  }

  // ── the page ──

  private draw(): void {
    const { pool } = this;
    if (!store.snap) return;
    if (!pool) this.el.innerHTML = listHtml();
    else {
      this.el.innerHTML = this.poolHtml(pool);
      attachSegIndicator(this.el.querySelector(".seg-tabs")!);
      if (this.tab === "slots") this.drawSlots(pool);
      else this.about(pool, "");
    }
    this.sync();
  }

  private poolHtml(pool: Pool): string {
    const count = matchesOf(pool.id).length;
    const tabs: [PoolTab, string][] = [["slots", t("Slots")], ["matches", `${t("Matches")}${count ? ` <small class="num">${count}</small>` : ""}`], ["players", t("Players")], ["scout", t("Scout")]];
    const content = { slots: slotsHtml, matches: matchesHtml, players: playersHtml, scout: scoutHtml }[this.tab];
    return `
      <header class="view-head">
        <div class="view-head-text">
          <button class="pool-back" type="button" data-do="back">${icon("chevron-left")}${t("Tournament")}</button>
          <h1 class="view-title">${esc(pool.name)}</h1><p class="view-sub num"></p>
        </div>
        <div class="view-tools">
          <button class="btn btn-sm" type="button" data-do="play-all">${icon("play")}<span>${t("Play all")}</span></button>
          <button class="btn btn-sm" type="button" data-do="share">${icon("external")}<span>${t("Share")}</span></button>
          <button class="icon-btn" type="button" data-do="pool" aria-label="${t("More")}" data-tip="${t("More")}">${icon("more-vert")}</button>
        </div>
      </header>
      <div class="seg-tabs" role="tablist" aria-label="${t("Pool")}">${tabs.map(([tab, name]) => `<button type="button" role="tab" data-tab="${tab}" class="${tab === this.tab ? "active" : ""}" aria-selected="${tab === this.tab}">${name}</button>`).join("")}</div>
      <div class="pool-body">${content(pool)}</div>`;
  }

  private about(pool: Pool, span: string): void {
    const length = poolLength(pool);
    this.el.querySelector(".view-sub")!.textContent = [poolRuleset(pool), filledText(pool), span, length && t("{time} altogether", { time: duration(length) })].filter(Boolean).join(" · ");
  }

  private drawSlots(pool: Pool): void {
    const body = this.el.querySelector<HTMLElement>(".pool-body")!;
    const numbers = new Numbers(body, pool, () => body.isConnected);
    const about = (): void => this.about(pool, numbers.span());
    body.addEventListener("numbers", about);
    about();
    const now = new Map(pool.slots.map(({ slot, map, onlineId }) => [slot, map ?? `${onlineId}`]));
    if (this.before.size || this.filling) for (const [code, map] of now) if (this.before.get(code) !== map) this.slot(code)?.classList.add("landed");
    this.before = now;
    const fill = this.el.querySelector<HTMLButtonElement>("[data-do=fill]");
    if (fill) fill.disabled = this.filling;
  }

  private slot(code: string): HTMLElement | null {
    return this.el.querySelector(`.slot[data-slot="${code}"]`);
  }

  /** Marks the slot whose map plays. */
  private sync(): void {
    for (const row of this.el.querySelectorAll<HTMLElement>(".slot[data-map]")) {
      const map = store.snap?.maps[Number(row.dataset.map)];
      const plays = !!map && player.isCurrent(map.set) && player.playing;
      const button = row.querySelector(".slot-play")!;
      button.classList.toggle("playing", plays);
      button.setAttribute("aria-label", plays ? t("Pause") : t("Play"));
    }
  }

  // ── what's done ──

  private click(target: Element): void {
    const at = target.closest<HTMLElement>("[data-do], [data-tab], [data-match], [data-pool], [data-jump], [data-slot]");
    if (!at) return;
    const { do: what, tab, match, pool: id, jump, slot } = at.dataset;
    if (id) return go({ name: "pools", id });
    if (match) return go({ name: "pools", id: matchById(match)!.poolId, match });
    if (what === "overlay") return openOverlayDialog();
    if (what === "back") return go({ name: "pools" });
    if (what === "new-pool") return void openKindsDialog().then((made) => made && go({ name: "pools", id: made }));
    const { pool } = this;
    if (!pool) return;
    if (tab) {
      this.tab = tab as PoolTab;
      return go({ name: "pools", id: pool.id, tab: this.tab }, { replace: true });
    }
    if (jump) return this.jump(jump);
    if (slot) return openSlot(pool, slot);
    const code = at.closest<HTMLElement>(".slot")?.dataset.slot ?? "";
    const actions: Record<string, () => void> = {
      play: () => playPool(pool, Number(at.closest<HTMLElement>(".slot")!.dataset.map)),
      get: () => void download(poolSlot(pool, code)!),
      more: () => slotMenu(at, pool, code),
      "play-all": () => playPool(pool),
      share: () => openMenu(at, shareMenu(pool), { minWidth: 240 }),
      pool: () => this.menu(at, pool),
      fill: () => void this.fill(pool.id),
      "new-match": () => void openMatchDialog(pool.id).then((made) => made && go({ name: "pools", id: pool.id, match: made })),
    };
    actions[what!]?.();
  }

  private jump(code: string): void {
    const row = this.slot(code);
    row?.scrollIntoView({ block: "center", behavior: "smooth" });
    row?.animate([{ background: "var(--accent-soft)" }, { background: "var(--accent-soft)", offset: 0.4 }, {}], 1200);
  }

  private async fill(id: string): Promise<void> {
    if (this.filling) return;
    this.filling = true;
    await fillPool(id);
    this.filling = false;
    const button = this.el.querySelector<HTMLButtonElement>("[data-do=fill]");
    if (button) button.disabled = false;
  }

  private menu(at: Element, pool: Pool): void {
    openMenu(at, [
      { label: t("Rename…"), icon: "tag", action: async () => {
        const name = await uiPrompt("", { title: t("Rename pool"), value: pool.name, confirmLabel: t("Rename") });
        if (name) void updatePool(pool.id, { name });
      } },
      { label: t("Kinds of slot…"), icon: "sliders", action: () => void openKindsDialog(pool) },
      "sep",
      { label: t("Delete pool…"), icon: "trash", danger: true, action: async () => {
        const sure = await uiConfirm(t("Its matches go too. The maps stay in your library."), { title: t("Delete {pool}?", { pool: pool.name }), confirmLabel: t("Delete"), danger: true });
        if (!sure) return;
        await deletePool(pool.id);
        go({ name: "pools" }, { replace: true });
      } },
    ], { minWidth: 220 });
  }

  // ── dragging ──

  private dragging(): void {
    const over = (event: Event): HTMLElement | null => (event.target as Element).closest?.<HTMLElement>(".slot") ?? null;
    const mark = (row: HTMLElement | null): void => {
      for (const old of this.el.querySelectorAll(".slot.over")) if (old !== row) old.classList.remove("over");
      row?.classList.add("over");
    };
    this.el.addEventListener("dragstart", (event) => {
      const row = over(event);
      if (!row?.draggable || !event.dataTransfer) return;
      event.dataTransfer.setData(SLOT, row.dataset.slot!);
      event.dataTransfer.effectAllowed = "move";
      row.classList.add("dragged");
    });
    this.el.addEventListener("dragend", () => {
      this.el.querySelector(".slot.dragged")?.classList.remove("dragged");
      mark(null);
    });
    this.el.addEventListener("dragover", (event) => {
      const row = over(event);
      const slot = event.dataTransfer?.types.includes(SLOT);
      mark(row);
      if (!row || !(slot || event.dataTransfer?.types.includes(DRAG_TYPE))) return mark(null);
      event.preventDefault();
      event.dataTransfer!.dropEffect = slot ? "move" : "copy";
    });
    this.el.addEventListener("dragleave", ({ relatedTarget }) => !this.el.contains(relatedTarget as Node) && mark(null));
    this.el.addEventListener("drop", (event) => {
      const [row, { pool }] = [over(event), this];
      mark(null);
      if (!row || !pool || !event.dataTransfer) return;
      event.preventDefault();
      const code = row.dataset.slot!;
      const from = event.dataTransfer.getData(SLOT);
      if (from) return void (from !== code && swapPoolSlots(pool.id, from, code));
      const maps = JSON.parse(event.dataTransfer.getData(DRAG_TYPE) || "[]") as string[];
      const fitting = maps.map(mapIndexOf).find((place) => place !== undefined && fitsPool(pool, place));
      if (fitting !== undefined) void setPoolSlot(pool.id, code, fitting);
      else if (maps.length) toast(t("This pool is only for {ruleset}.", { ruleset: poolRuleset(pool) }), { kind: "danger" });
    });
  }
}

function matchesHtml(pool: Pool): string {
  const list = matchesOf(pool.id);
  const add = `<button class="btn btn-sm" type="button" data-do="new-match">${icon("plus")}<span>${t("New match")}</span></button>`;
  return list.length ? `<div class="pool-add">${add}</div>${matchRows(list)}` : emptyHtml("calendar", t("No matches yet"), t("Say who plays and when. As soon as their room at osu! is open, the games come in by themselves."), add);
}

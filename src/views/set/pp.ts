/* pp.ts: what a difficulty is worth in pp: at most, at some accuracies, and for a play with as many of each judgement
 * as the player types in or drags to in the graph (pp-graph.ts). src-tauri/src/pp.rs does the sums as osu! would.
 * Double Time and Half Time are the player's speed; the other mods are picked here, and stay for the ruleset. */
import { api, asApiError } from "../../lib/api";
import { esc, fixed, num, pct, srChip, statusLabel } from "../../lib/format";
import { t } from "../../lib/i18n";
import { givesPp, graphReach, noCounts, PP_MOD_NAMES, PP_STEPS, type PpAsk, ppAsk, type PpKind, ppKinds, ppLimit, type PpMod, ppModsFor, ppShownFirst, ppTakesCombo, ppText } from "../../lib/pp";
import { Emitter, store } from "../../lib/store";
import type { MapRow, PpSheet } from "../../lib/types";
import { player } from "../../player";
import { icon } from "../../ui/icons";
import { PpGraph } from "./pp-graph";

const picked = new Map<number, PpMod[]>();
const lines = new Map<number, PpKind[]>();
const modEvents = new Emitter<{ mods: number }>();

const modsOf = (mode: number): PpMod[] => picked.get(mode) ?? [];
const isSpeed = (mod: PpMod): boolean => mod === "DT" || mod === "HT";
function pick(mode: number, mods: PpMod[]): void {
  if (`${mods}` === `${modsOf(mode)}`) return;
  picked.set(mode, mods);
  modEvents.emit("mods", mode);
}
/** Takes over what's picked in osu!. */
export const pickPpMods = (mode: number, mods: readonly string[]): void => pick(mode, ppModsFor(mode).filter((mod) => !isSpeed(mod) && mods.includes(mod)));

export class PpPanel {
  readonly el = document.createElement("div");
  private readonly map: MapRow;
  private readonly graph: PpGraph;
  private readonly offs: (() => void)[];
  private counts = noCounts();
  private combo: number | null = null;
  private sheet: PpSheet | null = null;
  private asking = false;
  /** something has changed since it was asked */
  private stale = false;
  private gone = false;

  constructor(index: number) {
    const map = (this.map = store.snap!.maps[index]);
    const { mode, status } = map;
    if (!lines.has(mode)) lines.set(mode, ppShownFirst(mode));
    const field = (name: string, label: string, colour = ""): string => `
      <div class="pp-count"${colour ? ` style="--c:${colour}"` : ""}>
        ${colour ? `<button type="button" data-line="${name}">${label}</button>` : `<span>${label}</span>`}
        <input type="number" min="0" step="1" placeholder="0" data-count="${name}" aria-label="${label}"><i class="num"></i>
      </div>`;
    const clear = t("Back to a perfect play");
    this.el.className = "pp";
    this.el.innerHTML = `
      <div class="pp-top">
        <div class="pp-worth"><b class="num">–</b><span class="num"></span></div>
        <div class="pp-mods" role="group" aria-label="Mods"></div>
      </div>
      <div class="pp-steps num"></div>
      <div class="pp-counts">${ppKinds(mode).map(({ kind, label, color }) => field(kind, label, color)).join("")}${ppTakesCombo(mode) ? field("combo", t("Combo")) : ""}<button class="icon-btn" type="button" data-clear data-tip="${clear}" aria-label="${clear}">${icon("x")}</button></div>
      ${givesPp(status) ? "" : `<p class="chart-note">${t("osu! gives no pp on {status} maps; this is what a play would be worth if it were ranked.", { status: esc(statusLabel(status)) })}</p>`}`;
    this.graph = new PpGraph(ppKinds(mode), (kind, count) => this.setCount(kind, count));
    this.el.querySelector(".pp-steps")!.after(this.graph.el);
    this.el.addEventListener("click", ({ target }) => this.click(target as Element));
    this.el.addEventListener("input", ({ target }) => this.typed(target as HTMLInputElement));
    this.el.addEventListener("focusout", () => this.drawCounts());
    const again = (): void => {
      this.drawMods();
      void this.ask();
    };
    this.offs = [player.bus.on("rate", again), modEvents.on("mods", (of) => of === mode && again())];
    again();
  }

  destroy(): void {
    this.gone = true;
    for (const off of this.offs) off();
    this.el.remove();
  }

  /** One question at a time; if something changes meanwhile there's another one after it. */
  private async ask(): Promise<void> {
    this.stale = true;
    if (this.asking) return;
    this.asking = true;
    while (this.stale && !this.gone) {
      this.stale = false;
      const { map: { mode, id }, sheet } = this;
      const shown = sheet ? lines.get(mode)! : [];
      const reach = sheet ? graphReach(Math.min(...shown.map((kind) => ppLimit(kind, sheet.total, sheet.tiny))), Math.max(...shown.map((kind) => this.counts[kind]))) : 1;
      const asked = ppAsk(mode, this.counts, this.combo, shown, reach);
      try {
        const answer = await api.getPp(id, modsOf(mode), player.rate, asked.plays);
        if (this.gone) return;
        // how many there can be of each is only known now, and with it how far the lines go
        if (!sheet) this.stale = true;
        this.sheet = answer;
        this.draw(answer, asked, reach);
      } catch (error) {
        if (this.gone) return;
        this.el.querySelector(".pp-worth b")!.textContent = "–";
        this.el.querySelector(".pp-worth span")!.textContent = asApiError(error).message;
      }
    }
    this.asking = false;
  }

  // ── what's shown ──

  private drawMods(): void {
    const { rate } = player;
    const on = modsOf(this.map.mode);
    this.el.querySelector(".pp-mods")!.innerHTML = ppModsFor(this.map.mode).map((mod) => {
      const active = mod === "DT" ? rate > 1 : mod === "HT" ? rate < 1 : on.includes(mod);
      return `<button class="chip-toggle${active ? " active" : ""}" type="button" data-mod="${mod}" aria-pressed="${active}" data-tip="${PP_MOD_NAMES[mod]}${active && isSpeed(mod) ? ` · ${fixed(rate, 2)}×` : ""}">${mod}</button>`;
    }).join("");
  }

  private draw(sheet: PpSheet, asked: PpAsk, reach: number): void {
    const { plays, max, stars } = sheet;
    const play = plays[asked.play];
    const perfect = this.combo === null && !Object.values(this.counts).some(Boolean);
    this.el.querySelector(".pp-worth b")!.innerHTML = `${ppText(play.pp)}<small>pp</small>`;
    this.el.querySelector(".pp-worth span")!.innerHTML = `${srChip(stars)} ${perfect ? t("Most you can get") : `${pct(play.acc)} · ${t("{pp} pp at most", { pp: ppText(max) })}`}`;
    this.el.querySelector(".pp-steps")!.innerHTML = PP_STEPS.map((acc, i) => `<div><i>${pct(acc / 100, 0)}</i><b>${ppText(plays[asked.steps[i]].pp)}</b></div>`).join("");
    this.el.querySelector<HTMLElement>("[data-clear]")!.hidden = perfect;
    const shown = lines.get(this.map.mode)!;
    for (const { kind, label } of ppKinds(this.map.mode)) {
      const button = this.el.querySelector<HTMLElement>(`[data-line="${kind}"]`)!;
      const line = asked.lines.find((one) => one.kind === kind);
      const cost = line ? play.pp - plays[line.next].pp : 0;
      const text = cost > 0.005 ? `−${fixed(cost, cost < 10 ? 2 : 1)}` : "";
      const on = shown.includes(kind);
      button.setAttribute("aria-pressed", `${on}`);
      button.dataset.tip = on ? t("Hide this line") : t("Show this line");
      const place = button.parentElement!.querySelector<HTMLElement>("i")!;
      place.textContent = text;
      place.dataset.tip = text && t("One more {judgement}: {pp} pp", { judgement: label, pp: text });
    }
    this.drawCounts();
    this.graph.draw({ reach, max, play: play.pp, counts: this.counts, lines: asked.lines.map(({ kind, xs, at }) => ({ kind, points: xs.map((x, i): [number, number] => [x, plays[at[i]].pp]) })) });
  }

  /** As they are, but not where somebody's typing. */
  private drawCounts(): void {
    const { sheet } = this;
    for (const input of this.el.querySelectorAll<HTMLInputElement>("[data-count]")) {
      const kind = input.dataset.count as PpKind | "combo";
      const count = kind === "combo" ? this.combo : this.counts[kind] || null;
      if (kind === "combo" && sheet) input.placeholder = num(sheet.maxCombo);
      if (input !== document.activeElement) input.value = count === null ? "" : `${count}`;
    }
  }

  // ── what's changed ──

  private setCount(kind: PpKind, count: number): void {
    const { sheet } = this;
    const within = Math.min(sheet ? ppLimit(kind, sheet.total, sheet.tiny) : 0, Math.max(0, Math.round(count) || 0));
    if (this.counts[kind] === within) return;
    this.counts[kind] = within;
    this.drawCounts();
    void this.ask();
  }
  private typed({ dataset: { count: kind }, value }: HTMLInputElement): void {
    if (!kind) return;
    if (kind !== "combo") return this.setCount(kind as PpKind, +value);
    this.combo = value.trim() === "" ? null : Math.min(this.sheet?.maxCombo ?? 0, Math.max(0, Math.round(+value) || 0));
    void this.ask();
  }

  private click(target: Element): void {
    const { mode } = this.map;
    const { mod, line, clear } = target.closest<HTMLElement>("button")?.dataset ?? {};
    if (mod === "DT" || mod === "HT") {
      const fast = mod === "DT";
      player.setRate((fast ? player.rate > 1 : player.rate < 1) ? 1 : fast ? 1.5 : 0.75);
    } else if (mod) {
      const on = modsOf(mode);
      // they can't be on together
      const other = mod === "EZ" ? "HR" : mod === "HR" ? "EZ" : "";
      pick(mode, ppModsFor(mode).filter((one) => (one === mod ? !on.includes(one) : on.includes(one) && one !== other)));
    } else if (line) {
      const shown = lines.get(mode)!;
      const next = ppKinds(mode).map(({ kind }) => kind).filter((kind) => shown.includes(kind) !== (kind === line));
      if (!next.length) return;
      lines.set(mode, next);
      void this.ask();
    } else if (clear !== undefined) {
      this.counts = noCounts();
      this.combo = null;
      void this.ask();
    }
  }
}

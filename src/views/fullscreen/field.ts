/* field.ts: the playfield: the difficulty that plays, played by nobody or as in a replay, and everything about
 * it beside. */
import { loadChart } from "../../lib/charts";
import { esc, fixed, keysOrMode, srChip, stars } from "../../lib/format";
import { hitsounds } from "../../lib/hitsounds";
import { t } from "../../lib/i18n";
import { activeMods, adjustDifficulty, chartMods, chartModsKey, starsKnown } from "../../lib/mods";
import { scrollSpeed } from "../../lib/scroll";
import { loadSkinSounds } from "../../lib/skin/skins";
import { SongClock } from "../../lib/song-clock";
import { store } from "../../lib/store";
import type { MapRow } from "../../lib/types";
import { player } from "../../player";
import { openMenu, reduceMotion } from "../../ui/controls";
import { type Field, openField } from "../../ui/fields";
import { icon } from "../../ui/icons";
import { pressEach } from "../../ui/press";
import { starsAtRate } from "../../ui/rate";
import { Look } from "./look";
import { ModPick } from "./mods";
import { Numbers } from "./numbers";
import { Practice } from "./practice";
import { Replays } from "./replay";
import { SkinPick } from "./skins";
import { Timeline } from "./timeline";

const MANIA = 3;

/** The difficulty that plays. */
export function playingMap(): MapRow | null {
  return (player.now && store.snap?.maps[player.now.map]) ?? null;
}
/** Those of its beatmap set that have a playfield, as places in the snapshot. */
function playable(): number[] {
  const { snap } = store;
  if (!snap || !player.now) return [];
  return snap.sets[player.now.set].maps.filter((i) => snap.maps[i].mode in [0, 1, 2, 3] && !snap.maps[i].hidden);
}

const PAGES = { live: t("Live"), play: t("Practice"), look: t("Look") };
type Page = keyof typeof PAGES;

export class FieldView {
  static readonly stage = `
    <div class="fs-stage">
      <canvas aria-label="${t("Playfield")}"></canvas>
      <div class="fs-combo num" aria-hidden="true"></div>
      <div class="fs-empty" hidden></div>
    </div>`;
  static readonly side = `
    <aside class="fs-side" aria-label="${t("About the playfield")}">
      <button class="fs-diff" type="button" aria-label="${t("Difficulty")}"></button>
      ${Replays.picker}
      <div class="seg-pill fs-pages" role="tablist">
        ${Object.entries(PAGES)
          .map(([page, name]) => `<button type="button" role="tab" data-page="${page}">${name}</button>`)
          .join("")}
      </div>
      <div class="fs-page" data-on="live">${Numbers.html}${Replays.panel}</div>
      <div class="fs-page" data-on="play">${Practice.html}${ModPick.html}</div>
      <div class="fs-page" data-on="look">${SkinPick.html}${Look.html}</div>
    </aside>`;

  readonly practice: Practice;
  readonly replays: Replays;
  readonly look: Look;
  private readonly timeline: Timeline;
  private readonly skins: SkinPick;
  private readonly mods: ModPick;
  private readonly numbers: Numbers;
  private readonly clock = new SongClock();
  private field: Field | null = null;
  /** the chart that's shown or on its way: a difficulty with the mods that change it */
  private wanted = "";
  private skinJob = 0;
  private combo = 0;
  private active = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly kick: () => void,
  ) {
    const seek = (ms: number): void => {
      player.audio.currentTime = Math.max(0, ms) / 1000;
      kick();
    };
    this.timeline = new Timeline(root, { seek, pick: (section) => this.practice.practise(section) });
    this.practice = new Practice(root, { part: (section) => this.timeline.setPart(section), kick });
    this.replays = new Replays(root, { field: () => this.field, misses: (times) => this.timeline.setMisses(times), kick });
    this.look = new Look(root, kick);
    this.skins = new SkinPick(root, () => void this.dress());
    this.mods = new ModPick(root);
    this.numbers = new Numbers(root);
    this.turn("live");
    this.part(".fs-stage").addEventListener(
      "wheel",
      (event) => {
        if (!this.field) return;
        event.preventDefault();
        // about as far as the notes would scroll
        seek(player.audio.currentTime * 1000 - (event.deltaY * scrollSpeed().ms * player.rate) / 900);
      },
      { passive: false },
    );
  }

  private part<T extends HTMLElement>(selector: string): T {
    return this.root.querySelector<T>(selector)!;
  }

  /** Whether it's what is shown. */
  setActive(on: boolean): void {
    this.active = on;
    if (on) this.track();
    this.sound();
  }

  private sound(): void {
    const on = this.active && !!this.field;
    hitsounds.setActive(on);
    this.practice.setActive(on);
  }

  get mode(): number | null {
    return this.field?.data.mode ?? null;
  }

  // ── which chart ────────────────────────────────────────────────────────────

  /** Something else plays, or with other mods. */
  track(): void {
    const map = playingMap();
    if (!map) return;
    this.rate();
    if (!this.active) return;
    const mods = chartMods(player.mods, map.mode);
    const wanted = `${map.id}+${chartModsKey(mods)}`;
    if (wanted === this.wanted) return this.field?.setMods(activeMods(player.mods, map.mode));
    const same = !!this.field && this.wanted.startsWith(`${map.id}+`);
    this.wanted = wanted;
    // with other mods, the old chart stays until the new one is there
    if (!same) this.clear(map);
    if (!playable().includes(player.now!.map)) return this.otherRuleset();
    if (!same) this.say(`<span class="fs-wait"></span><p>${t("Loading the chart…")}</p>`);
    void this.open(map, wanted, same, mods);
  }

  private clear(map: MapRow | null): void {
    this.field = null;
    hitsounds.clear();
    this.numbers.show(null);
    this.timeline.show(null);
    this.practice.show(map?.id ?? "", null);
    this.replays.show(map);
    this.skins.show(map);
    this.look.show(null);
    this.sound();
  }

  private async open(map: MapRow, wanted: string, same: boolean, mods: ReturnType<typeof chartMods>): Promise<void> {
    try {
      const [chart, skin] = await Promise.all([loadChart(map.id, mods), this.skins.load()]);
      const field = await openField(this.part<HTMLCanvasElement>(".fs-stage canvas"), chart, skin, this.skins.list);
      if (wanted !== this.wanted) return;
      field.setMods(activeMods(player.mods, map.mode));
      this.field = field;
      this.say(null);
      this.numbers.show(chart);
      this.timeline.show(chart);
      this.practice.show(map.id, chart);
      this.replays.show(map);
      this.look.show(chart.mode === MANIA);
      this.rate();
      this.sound();
      this.kick();
      // another one may have been picked meanwhile
      if (skin.entry.id !== this.skins.entry.id) void this.dress();
      else if (!same) void this.loadSounds();
    } catch (error) {
      if (wanted !== this.wanted) return;
      console.warn("[playfield]", error);
      // it can be tried again
      this.wanted = "";
      this.clear(map);
      this.say(`${icon("alert")}<p>${t("Couldn't read this chart.")}</p>`);
    }
  }

  /** Puts on the skin that's picked now. */
  private async dress(): Promise<void> {
    const { field } = this;
    if (!field) return;
    const job = ++this.skinJob;
    const skin = await this.skins.load();
    const wear = await field.wear(skin, this.skins.list);
    if (job !== this.skinJob || field !== this.field) return;
    wear();
    this.kick();
    void this.loadSounds();
  }

  private async loadSounds(): Promise<void> {
    const { field, wanted } = this;
    const { entry, list } = this.skins;
    const skin = await loadSkinSounds(entry, list).catch((error: unknown) => {
      console.warn("[hitsounds]", entry.name, error);
      return null;
    });
    if (!skin || !field || wanted !== this.wanted) return;
    await hitsounds.load(wanted.slice(0, wanted.lastIndexOf("+")), skin, entry.id);
    if (this.field) this.look.show(this.mode === MANIA);
  }

  // ── what's said about it ───────────────────────────────────────────────────

  /** Says something where the playfield would be; null to show that again. */
  private say(message: string | null, alone = false): void {
    const box = this.part(".fs-empty");
    box.hidden = message === null;
    box.innerHTML = message ?? "";
    this.root.classList.toggle("no-field", message !== null);
    this.root.classList.toggle("no-side", alone);
  }

  private otherRuleset(): void {
    const { maps } = store.snap!;
    const picks = playable().map((i) => `<button class="fs-other" type="button" data-map="${i}">${srChip(maps[i].sr)}<span>${esc(maps[i].version)}</span><i>${esc(keysOrMode(maps[i]))}</i></button>`);
    const about = picks.length ? t("This difficulty is for another ruleset. Pick one of the set's difficulties it shows:") : t("This set has no difficulty it shows.");
    this.say(`${icon("lanes-duo")}<h3>${t("The playfield shows {rulesets}", { rulesets: t("osu!, osu!taiko, osu!catch and osu!mania") })}</h3><p>${about}</p>${picks.join("")}`, true);
  }

  /** The speed or the mods are different. */
  rate(): void {
    const map = playingMap();
    if (!map) return;
    this.mods.show(map.mode);
    this.practice.render();
    this.renderMap(map);
  }

  private renderMap(map: MapRow): void {
    const { mods, rate } = player;
    const chart = this.wanted.startsWith(`${map.id}+`) ? this.field?.data : undefined;
    const sr = !starsKnown(mods, map.mode) ? undefined : chart ? starsAtRate(map.sr, chart.stars) : rate === 1 ? map.sr : undefined;
    const { cs, ar, od, hp } = adjustDifficulty(map, mods, map.mode, rate);
    const facts = map.mode === 0 || map.mode === 2 ? { CS: cs, AR: ar, OD: od, HP: hp } : { OD: od, HP: hp };
    const text = [keysOrMode(map), ...Object.entries(facts).map(([name, value]) => `${name} ${fixed(value, 1)}`)].join(" · ");
    this.part(".fs-diff").innerHTML = `
      ${sr === undefined ? "" : srChip(sr, "lg", icon("star-fill"))}
      <span><b>${esc(map.version)}</b><small class="num">${esc(text)}</small></span>
      ${playable().length > 1 ? icon("chevron-down") : ""}`;
  }

  private difficulties(anchor: HTMLElement): void {
    const { maps } = store.snap!;
    const rows = playable().map((i) => {
      const { version, sr } = maps[i];
      return { label: `${version} · ${t("{sr} stars", { sr: stars(sr) })} · ${keysOrMode(maps[i])}`, checked: i === player.now?.map, action: () => player.selectMap(i) };
    });
    if (rows.length > 1) openMenu(anchor, [{ group: t("Difficulties") }, ...rows], { minWidth: 300 });
  }

  // ── as it plays ────────────────────────────────────────────────────────────

  /** `alone`: only the playfield itself. */
  draw(alone: boolean): void {
    const { field } = this;
    const { audio, rate, playing } = player;
    if (!field) return;
    const ms = this.clock.read(audio.currentTime * 1000, performance.now(), audio.playbackRate || 1, playing);
    this.practice.frame(ms);
    field.draw(ms, rate);
    if (alone) return;
    this.replays.frame(ms);
    this.count(this.replays.comboAt(ms) ?? field.combo().at(ms));
    this.numbers.draw(ms, rate);
    this.timeline.draw(ms);
  }

  private count(combo: number): void {
    if (combo === this.combo) return;
    const box = this.part(".fs-combo");
    box.textContent = combo ? `${combo}×` : "";
    if (!reduceMotion()) {
      if (combo > this.combo) box.animate({ scale: ["1.14", "1"] }, { duration: 140, easing: "ease-out" });
      else if (this.combo >= 20 && !combo) this.dropCombo(box);
    }
    this.combo = combo;
  }

  /** The combo that was lost falls away. */
  private dropCombo(box: HTMLElement): void {
    const lost = document.createElement("div");
    lost.className = "fs-combo num lost";
    lost.textContent = `${this.combo}×`;
    box.after(lost);
    void lost.animate({ translate: ["0", "0 34px"], opacity: [0.9, 0], rotate: ["0deg", "-6deg"] }, { duration: 460, easing: "ease-in" }).finished.finally(() => lost.remove());
  }

  /** How often the song's clock was behind since this was last asked. */
  clockBack(): number {
    const { backSteps } = this.clock;
    this.clock.backSteps = 0;
    return backSteps;
  }

  private turn(page: Page): void {
    this.root.dataset.page = page;
    pressEach(this.part(".fs-pages"), "page", (name) => name === page);
  }

  click(target: Element): boolean {
    const page = target.closest<HTMLElement>("[data-page]");
    const map = target.closest<HTMLElement>("[data-map]");
    const difficulty = target.closest<HTMLElement>(".fs-diff");
    if (page && page !== this.root) this.turn(page.dataset.page as Page);
    else if (map) player.selectMap(Number(map.dataset.map));
    else if (difficulty) this.difficulties(difficulty);
    else return [this.practice, this.replays, this.skins, this.look, this.mods].some((part) => part.click(target));
    return true;
  }
}

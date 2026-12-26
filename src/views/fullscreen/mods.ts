/* mods.ts: the mods and the speed it's played with. */
import { esc } from "../../lib/format";
import { t } from "../../lib/i18n";
import { activeMods, MOD_NAMES, modEffect, modsFor, starsKnown, toggleMod, type Mod } from "../../lib/mods";
import { player } from "../../player";
import { pressEach } from "../../ui/press";
import { rateClick, rateControlHtml, syncRateControl } from "../../ui/rate";

export class ModPick {
  static readonly html = `
    <div class="fs-set fs-modlist">
      <h4>Mods</h4>
      <div class="fs-chips" role="group" aria-label="Mods"></div>
      <p class="fs-hint"></p>
    </div>
    <div class="fs-set fs-speed">
      <h4>${t("Rate")}</h4>
      <div class="fs-chips">${rateControlHtml()}</div>
    </div>`;

  private readonly el: HTMLElement;
  private readonly speed: HTMLElement;
  private mode = -1;

  constructor(root: HTMLElement) {
    this.el = root.querySelector(".fs-modlist")!;
    this.speed = root.querySelector(".fs-speed")!;
  }

  show(mode: number): void {
    if (mode !== this.mode) {
      this.mode = mode;
      const button = (mod: Mod): string =>
        `<button class="chip-toggle fs-mod" type="button" data-mod="${mod}" aria-label="${esc(MOD_NAMES[mod])}" data-tip="${esc(`${MOD_NAMES[mod]} · ${modEffect(mod, mode)}`)}">${mod}</button>`;
      this.el.querySelector(".fs-chips")!.innerHTML = modsFor(mode).map(button).join("");
    }
    const on = activeMods(player.mods, mode);
    pressEach(this.el, "mod", (mod) => (on as string[]).includes(mod));
    const notes = on.length ? [`<button class="fs-link" type="button" data-mod="">${t("no mods")}</button>`] : [];
    if (!starsKnown(on, mode)) notes.push(t("no star rating with them"));
    this.el.querySelector(".fs-hint")!.innerHTML = notes.join(" · ");
    syncRateControl(this.speed);
  }

  click(target: Element): boolean {
    const mod = target.closest<HTMLElement>("[data-mod]")?.dataset.mod;
    if (mod !== undefined) {
      player.setMods(mod ? toggleMod(player.mods, mod as Mod, this.mode) : []);
      return true;
    }
    return this.speed.contains(target) && rateClick(target);
  }
}

/* skins.ts: which skin the playfield wears. It's osu!lazer's until you pick another, and a ruleset, or its fast
 * or slow maps, can have one of its own. */
import { esc, MODE_LABEL } from "../../lib/format";
import { t } from "../../lib/i18n";
import { currentSkin, type LoadedSkin, loadSkin, loadSkinList, MIX_ID, NO_SKINS, skinKind } from "../../lib/skin/skins";
import { setPrefs, store } from "../../lib/store";
import type { MapRow, SkinEntry, SkinList } from "../../lib/types";
import { type MenuEntry, openMenu } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { openSkinCompare } from "../skin-compare";
import { openSkinMixer } from "../skin-mixer";

/** The maps that can have a skin of their own (prefs modeSkins), and what they're called. */
interface Group {
  key: string;
  /** in the menu */
  label: string;
  /** beside the skin's name */
  note: string;
}

function groupsOf(map: MapRow): Group[] {
  const ruleset = MODE_LABEL[map.mode as 0] ?? "";
  const groups: Group[] = [{ key: String(map.mode), label: t("Only for {ruleset}", { ruleset }), note: t("only for {ruleset}", { ruleset }) }];
  const kind = skinKind(map);
  if (!kind) return groups;
  const fast = kind.endsWith("high");
  // the narrower one goes first
  groups.unshift({ key: kind, label: fast ? t("Only for AR 9.5 and up") : t("Only for AR below 8"), note: fast ? t("only for high AR") : t("only for low AR") });
  return groups;
}

export class SkinPick {
  static readonly html = `
    <div class="fs-set fs-skins">
      <h4>Skin</h4>
      <button class="fs-pick" type="button" data-skin="menu" aria-label="Skin">${icon("sliders")}<span><b></b></span>${icon("chevron-down")}</button>
      <p class="fs-hint"></p>
    </div>`;

  private readonly el: HTMLElement;
  private map: MapRow | null = null;
  list: SkinList = NO_SKINS;

  constructor(
    root: HTMLElement,
    private readonly changed: () => void,
  ) {
    this.el = root.querySelector(".fs-skins")!;
  }

  show(map: MapRow | null): void {
    this.map = map;
    this.render();
  }

  get entry(): SkinEntry {
    return currentSkin(this.list, this.map?.mode, skinKind(this.map ?? undefined));
  }

  /** The skin with its files; without them if they can't be read. */
  async load(): Promise<LoadedSkin> {
    this.list = await loadSkinList().catch(() => this.list);
    this.render();
    const { entry } = this;
    return loadSkin(entry, this.list).catch((error: unknown) => {
      console.warn("[skin]", entry.name, error);
      return { entry, chain: [], own: null };
    });
  }

  private get groups(): Group[] {
    return this.map ? groupsOf(this.map) : [];
  }

  private render(): void {
    const { entry, list } = this;
    const lazers = list.skins.find(({ id }) => id === list.selected);
    const own = this.groups.find(({ key }) => store.prefs.modeSkins[key]);
    const notes = [own && esc(own.note)];
    if (lazers && entry.id !== lazers.id) notes.push(`<button class="fs-link" type="button" data-skin="lazer">${t("back to lazer's {name}", { name: esc(lazers.name) })}</button>`);
    else if (lazers && !own) notes.push(t("from lazer"));
    this.el.querySelector("b")!.textContent = entry.name;
    this.el.querySelector(".fs-hint")!.innerHTML = notes.filter(Boolean).join(" · ");
  }

  /** Wears another one; null for osu!lazer's. */
  private pick(id: string | null): void {
    const own = this.groups.find(({ key }) => store.prefs.modeSkins[key]);
    if (own) this.own(own.key, id);
    else {
      setPrefs({ playfieldSkin: id === this.list.selected ? null : id });
      this.use();
    }
  }

  /** Gives a group of maps its own; null for none. */
  private own(key: string, id: string | null): void {
    const { [key]: _, ...others } = store.prefs.modeSkins;
    setPrefs({ modeSkins: id === null ? others : { ...others, [key]: id } });
    this.use();
  }

  private use(): void {
    this.render();
    this.changed();
  }

  click(target: Element): boolean {
    const button = target.closest<HTMLElement>("[data-skin]");
    if (button?.dataset.skin === "menu") this.menu(button);
    else if (button) this.pick(null);
    return !!button;
  }

  private menu(anchor: HTMLElement): void {
    const { skins, selected } = this.list;
    if (!skins.length) {
      openMenu(anchor, [{ group: "Skins" }, { label: t("The skins from lazer are here after an import"), disabled: true }], { minWidth: 300 });
      return;
    }
    const now = this.entry.id;
    const row = ({ id, name }: SkinEntry): MenuEntry => ({ label: name, hint: id === selected ? t("in lazer") : undefined, checked: id === now, action: () => this.pick(id) });
    const wearMix = (): void => this.pick(MIX_ID);
    const entries: MenuEntry[] = [
      { group: t("osu!lazer skins") },
      ...skins.filter((skin) => skin.protected).map(row),
      ...skins.filter((skin) => !skin.protected).map(row),
      "sep",
      ...(store.prefs.skinMix ? [{ label: t("Your mix"), checked: now === MIX_ID, action: wearMix }] : []),
      { label: t("Mix a skin…"), icon: "sliders", action: () => void openSkinMixer(wearMix) },
      { label: t("Compare skins…"), icon: "lanes-duo", action: () => void openSkinCompare(() => this.use()) },
      "sep",
      ...this.groups.reverse().map(({ key, label }): MenuEntry => ({
        label,
        hint: t("its own skin"),
        checked: !!store.prefs.modeSkins[key],
        keepOpen: true,
        always: true,
        action: () => {
          const on = !store.prefs.modeSkins[key];
          this.own(key, on ? this.entry.id : null);
          return on;
        },
      })),
    ];
    openMenu(anchor, entries, { minWidth: 320, search: t("Search skins") });
  }
}

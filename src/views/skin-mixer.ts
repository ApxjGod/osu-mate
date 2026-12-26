/* skin-mixer.ts: a skin of your own out of those in osu!lazer (lib/skin/mix): for osu!mate's playfield, for osu!, or
 * as an .osk. */
import { api, asApiError, fileUrl } from "../lib/api";
import { esc } from "../lib/format";
import { t } from "../lib/i18n";
import { partOf, PARTS, type Part } from "../lib/skin/mix";
import { buildMix, forgetSkin, loadSkinList, MIX_ID } from "../lib/skin/skins";
import { setPrefs, store } from "../lib/store";
import { createSelect, openDialog, toast } from "../ui/controls";

type Row = "base" | Part;

/** The pictures that stand for a part; sounds have none. */
const PICTURES: Partial<Record<Part, string[]>> = { circles: ["hitcircle", "hitcircleoverlay", "approachcircle", "default-1"], cursor: ["cursor", "cursortrail"] };

/** `used`: the playfield should take the mix. */
export async function openSkinMixer(used: () => void): Promise<void> {
  const list = await loadSkinList().catch(() => null);
  const own = (list?.skins ?? []).filter((skin) => skin.kind === "legacy" && !skin.protected);
  if (own.length < 2) return void toast(t("The mixer needs at least two skins of your own in osu!lazer."));

  const names: Record<Row, string> = { base: t("Everything else"), circles: t("Circles and sliders"), cursor: t("Cursor"), sounds: t("Hit sounds") };
  const rows: Row[] = ["base", ...PARTS];
  // a skin that's gone since is as good as none chosen
  const last = (row: Row): string => own.find(({ id }) => id === store.prefs.skinMix?.[row])?.id ?? "";
  const mix: Record<Row, string> = { base: last("base") || own[0].id, circles: last("circles"), cursor: last("cursor"), sounds: last("sounds") };

  const { body, panel, close } = openDialog({
    title: t("Mix a skin"), name: "mixer", no: t("Close"),
    html: `<div class="dialog-msg">${t("Takes each part from a different skin of yours. Add it to osu!, or save it as a file.")}</div>`
      + rows.map((row) => `<div class="mixer-row" data-part="${row}"><span>${names[row]}</span><span class="mixer-pick"></span><span class="mixer-show"></span></div>`).join(""),
    yes: { label: t("Use on the playfield"), run: () => { keepMix(); used(); close(); } },
    more: `<button class="btn" type="button" data-give="osu">${t("Add to osu!")}</button><button class="btn" type="button" data-give="file">${t("Save as .osk…")}</button>`,
  });
  const cell = (row: Row, what: string): HTMLElement => body.querySelector<HTMLElement>(`[data-part="${row}"] .mixer-${what}`)!;

  async function draw(part: Part): Promise<void> {
    const from = mix[part] || mix.base;
    const files = await api.getSkinFiles(from).catch(() => []);
    // another one may have been picked meanwhile
    if (from !== (mix[part] || mix.base)) return;
    const pictures = new Map<string, string>();
    for (const [file, hash] of files) {
      const plain = file.toLowerCase().replace(/(@2x)?\.\w+$/, "");
      if (partOf(file) === part && !pictures.has(plain)) pictures.set(plain, hash);
    }
    const shown = (PICTURES[part] ?? []).map((name) => pictures.get(name)).filter((hash) => hash !== undefined);
    cell(part, "show").innerHTML = shown.map((hash) => `<img src="${esc(fileUrl(hash))}" alt="">`).join("");
  }

  const skins = own.map(({ id, name }) => ({ value: id, label: name }));
  for (const row of rows) {
    const options = row === "base" ? skins : [{ value: "", label: t("The same") }, ...skins];
    const picker = createSelect<string>(options, mix[row], (id) => {
      mix[row] = id;
      (row === "base" ? PARTS : [row]).forEach((part) => void draw(part));
    }, {});
    cell(row, "pick").append(picker.el);
  }
  PARTS.forEach((part) => void draw(part));

  function keepMix(): void {
    setPrefs({ skinMix: { ...mix } });
    forgetSkin(MIX_ID);
  }

  async function give(toOsu: boolean): Promise<void> {
    keepMix();
    const name = t("My mix");
    try {
      const { files, ini } = await buildMix({ ...mix }, name);
      const where = await api.saveSkin(t("Save the skin"), t("osu! skin"), name, files, ini, toOsu);
      if (!where) return;
      const done = toOsu ? t("The skin was sent to {osu}.", { osu: where }) : t("Saved {name}. Open it to add it to osu!.", { name: where });
      toast(done, { kind: "success", timeout: 6000 });
    } catch (error) {
      toast(asApiError(error).message, { kind: "danger", timeout: 6000 });
    }
  }
  panel.addEventListener("click", ({ target }) => {
    const to = (target as Element).closest<HTMLElement>("[data-give]")?.dataset.give;
    if (to) void give(to === "osu");
  });
}

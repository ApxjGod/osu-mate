/* skin-mixer.ts — a skin of your own from the ones in osu!lazer (lib/skin/mix): on osu!mate's
 * playfield, or saved as an .osk that osu! imports. */
import { api, asApiError, fileUrl } from "../lib/api";
import { esc } from "../lib/format";
import { partOf, PARTS, type Files, type Part } from "../lib/skin/mix";
import { buildMix, forgetSkin, loadSkinList, MIX_ID } from "../lib/skin/skins";
import { setPrefs, store } from "../lib/store";
import { closeAnimated, createSelect, toast } from "../ui/controls";
import { t } from "../lib/i18n";

const SHOWS: Record<Part, string[]> = { circles: ["hitcircle", "hitcircleoverlay", "approachcircle", "default-1"], cursor: ["cursor", "cursortrail"], sounds: [] };

/** `used`: the playfield should take the mix. */
export async function openSkinMixer(used: () => void): Promise<void> {
  const skins = (await loadSkinList().catch(() => null))?.skins.filter((s) => !s.protected && s.kind === "legacy") ?? [];
  if (skins.length < 2) return void toast(t("The mixer needs at least two skins of your own in osu!lazer."));
  const had = store.prefs.skinMix;
  const known = (id: string | undefined, or: string) => (id && skins.some((s) => s.id === id) ? id : or);
  const pick: Record<"base" | Part, string> = { base: known(had?.base, skins[0].id), circles: known(had?.circles, ""), cursor: known(had?.cursor, ""), sounds: known(had?.sounds, "") };
  const names: Record<"base" | Part, string> = { base: t("Everything else"), circles: t("Circles and sliders"), cursor: t("Cursor"), sounds: t("Hit sounds") };
  const bd = document.createElement("div");
  bd.className = "modal-backdrop dialog-backdrop mixer-backdrop";
  bd.innerHTML = `<div class="modal-panel dialog mixer" role="dialog" aria-modal="true" aria-label="${t("Mix a skin")}"><div class="dialog-title">${t("Mix a skin")}</div>
    <div class="dialog-msg">${t("Takes each part from a different skin of yours. Add it to osu!, or save it as a file.")}</div>
    ${(["base", ...PARTS] as const).map((k) => `<div class="mixer-row" data-part="${k}"><span>${names[k]}</span><span class="mixer-pick"></span><span class="mixer-show"></span></div>`).join("")}
    <div class="dialog-actions"><button class="btn btn-ghost" type="button" data-act="close">${t("Close")}</button><button class="btn" type="button" data-act="osu">${t("Add to osu!")}</button><button class="btn" type="button" data-act="save">${t("Save as .osk…")}</button><button class="btn btn-primary" type="button" data-act="use">${t("Use on the playfield")}</button></div></div>`;
  const show = async (part: Part) => {
    const at = bd.querySelector(`[data-part="${part}"] .mixer-show`)!;
    const id = pick[part] || pick.base;
    const files = await api.getSkinFiles(id).catch(() => [] as Files);
    if (id !== (pick[part] || pick.base)) return;
    const find = (n: string) => files.find(([f]) => partOf(f) === part && f.toLowerCase().replace(/(@2x)?\.\w+$/, "") === n)?.[1];
    at.innerHTML = SHOWS[part].flatMap((n) => find(n) ?? []).map((h) => `<img src="${esc(fileUrl(h))}" alt="" />`).join("");
  };
  for (const k of ["base", ...PARTS] as const) {
    const options = [...(k === "base" ? [] : [{ value: "", label: t("The same") }]), ...skins.map((s) => ({ value: s.id, label: s.name }))];
    const sel = createSelect<string>(options, pick[k], (v) => {
      pick[k] = v;
      for (const p of k === "base" ? PARTS : [k]) void show(p);
    }, {});
    bd.querySelector(`[data-part="${k}"] .mixer-pick`)!.appendChild(sel.el);
  }
  for (const p of PARTS) void show(p);
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    closeAnimated(bd);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || document.querySelector(".menu, .popover")) return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);
  bd.addEventListener("click", (e) => {
    if (e.target === bd) return close();
    const act = (e.target as Element).closest<HTMLElement>("[data-act]")?.dataset.act;
    if (act === "close") return close();
    if (!act) return;
    setPrefs({ skinMix: { ...pick } });
    forgetSkin(MIX_ID);
    if (act === "use") {
      used();
      return close();
    }
    const name = t("My mix");
    void buildMix({ ...pick }, name)
      .then((m) => api.saveSkin(t("Save the skin"), t("osu! skin"), name, m.files, m.ini, act === "osu"))
      .then((saved) => saved && toast(act === "osu" ? t("The skin was sent to {osu}.", { osu: saved }) : t("Saved {name}. Open it to add it to osu!.", { name: saved }), { kind: "success", timeout: 6000 }))
      .catch((err) => toast(asApiError(err).message, { kind: "danger", timeout: 6000 }));
  });
  document.body.appendChild(bd);
}

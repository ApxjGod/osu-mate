/* skin-get.ts — a community skin into osu!, or as a file into Downloads. One at a time per skin;
 * every button for it ([data-skin-get]) shows how far it is. */
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, asApiError, onSkinProgress, type SkinFile } from "../lib/api";
import { needOnline } from "../lib/consent";
import { esc } from "../lib/format";
import { t } from "../lib/i18n";
import { toast } from "./controls";
import { icon } from "./icons";

/** A slug from another site than osuskins.org is that site and where the skin is on it. */
export const isElsewhere = (slug: string): boolean => slug.includes("/");
export const skinSite = (slug: string): string => (isElsewhere(slug) ? slug.split("/")[0] : "osuskins.org");
export const skinPage = (slug: string): string => (isElsewhere(slug) ? `https://${slug.split("/").map(encodeURIComponent).join("/")}` : `https://osuskins.org/skin/${encodeURIComponent(slug)}`);

/** A skin file on this PC that's being tried. */
export const isFile = (slug: string): boolean => slug.startsWith("file:");

/** Opens a page in the browser, and says so when that doesn't work. */
export const openPage = (url: string): void => void openUrl(url).catch((e) => toast(asApiError(e).message, { kind: "danger" }));

/** skins on their way: percent, or null while the size isn't known */
const coming = new Map<string, number | null>();
let listening = false;

const label = (slug: string): string => {
  if (isElsewhere(slug)) return `${icon("external")}<span>${t("Get it on its page")}</span>`;
  if (!coming.has(slug)) return `${icon("download")}<span>${t("Add to osu!")}</span>`;
  const pct = coming.get(slug);
  return `<span class="num">${pct === null || pct === undefined ? t("Getting it…") : `${pct}%`}</span>`;
};

export const skinButton = (slug: string, cls = ""): string =>
  `<button class="btn btn-sm${cls}" type="button" data-skin-get="${esc(slug)}"${coming.has(slug) ? " disabled" : ""}>${label(slug)}</button>`;

export function syncSkinButtons(slug: string): void {
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-skin-get]")) {
    if (b.dataset.skinGet !== slug) continue;
    b.disabled = coming.has(slug);
    b.innerHTML = label(slug);
  }
}

export async function getSkin(s: { slug: string; name: string }, toOsu: boolean): Promise<void> {
  if (coming.has(s.slug) || !(isFile(s.slug) || (await needOnline())) || coming.has(s.slug)) return;
  if (isElsewhere(s.slug)) return openPage(skinPage(s.slug));
  if (!listening) {
    listening = true;
    void onSkinProgress((slug, done, total) => {
      if (!coming.has(slug) || !total) return;
      const pct = Math.min(99, Math.floor((done / total) * 100));
      if (coming.get(slug) === pct) return;
      coming.set(slug, pct);
      syncSkinButtons(slug);
    });
  }
  coming.set(s.slug, null);
  syncSkinButtons(s.slug);
  try {
    const got = await api.getSkin(s.slug, s.name, toOsu);
    if (got.to === "osu") toast(t("{skin} was sent to {osu}. Pick it there in Settings › Skin.", { skin: s.name, osu: got.name }), { kind: "success", timeout: 7000 });
    else if (got.to === "file") toast(t("Saved in Downloads: {name}", { name: got.name }), { kind: "success", timeout: 6000 });
    else {
      toast(t("osu!mate can't download this one itself. Its page opens in your browser, with the links that are left."), { timeout: 8000 });
      openPage(skinPage(s.slug));
    }
  } catch (e) {
    toast(asApiError(e).message, { kind: "danger", timeout: 6000 });
  } finally {
    coming.delete(s.slug);
    syncSkinButtons(s.slug);
  }
}

/** Has the player pick a skin file to try. */
export async function pickSkinFile(): Promise<SkinFile | null> {
  try {
    return await api.openSkinFile(t("Try a skin file"), t("osu! skin"));
  } catch (e) {
    toast(asApiError(e).message, { kind: "danger", timeout: 6000 });
    return null;
  }
}

/** A skin file from this PC into osu!. */
export async function addSkinFile(): Promise<void> {
  try {
    const osu = await api.addSkinFile(t("Add a skin file to osu!"), t("osu! skin"));
    if (osu) toast(t("The skin was sent to {osu}.", { osu }), { kind: "success" });
  } catch (e) {
    toast(asApiError(e).message, { kind: "danger", timeout: 6000 });
  }
}

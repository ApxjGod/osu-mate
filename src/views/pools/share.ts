/* share.ts: a pool for others: as a table, as a file, as a picture, or as the RPRO bot wants it. */
import { getVersion } from "@tauri-apps/api/app";
import { api, asApiError } from "../../lib/api";
import { t, tn } from "../../lib/i18n";
import { exportRows, fileName, toCsv, toJson, toTsv } from "../../lib/pool-export";
import { type Pool, rproFits, rproText } from "../../lib/pools";
import { type MenuEntry, toast } from "../../ui/controls";
import { starsIn } from "./fit";
import { drawShowcase, pngOf } from "./showcase";

const good = (message: string): void => void toast(message, { kind: "success", timeout: 2600 });

/** Does it, or says what went wrong. */
async function attempt(failed: string, doing: () => Promise<void>): Promise<void> {
  try {
    await doing();
  } catch (error) {
    toast(`${failed} ${asApiError(error).message}`, { kind: "danger" });
  }
}
export const copyText = (text: string, done: string): Promise<void> => attempt(t("Couldn't copy it."), async () => {
  await navigator.clipboard.writeText(text);
  good(done);
});

const rowsOf = (pool: Pool) => exportRows(pool, (slot) => starsIn(pool, slot) ?? undefined);

async function save(pool: Pool, kind: "csv" | "json" | "png", data: Uint8Array, title: string, filter: string): Promise<void> {
  const file = await api.saveFile(kind, fileName(pool.name, kind), data, title, filter);
  if (file) good(t("Saved as {file}", { file }));
}
const saveTable = (pool: Pool, kind: "csv" | "json"): Promise<void> => attempt(t("Couldn't save the file."), async () => {
  const rows = await rowsOf(pool);
  const version = await getVersion().catch(() => "");
  const text = kind === "csv" ? toCsv(rows) : toJson(pool, rows, `osu!mate ${version}`.trim());
  await save(pool, kind, new TextEncoder().encode(text), t("Save the pool"), kind === "csv" ? t("CSV table") : "JSON");
});
const showcase = (pool: Pool, use: (picture: Blob) => Promise<void>): Promise<void> =>
  attempt(t("Couldn't make the picture."), async () => use(await pngOf(await drawShowcase(pool, await rowsOf(pool)))));

async function copyForBot(pool: Pool): Promise<void> {
  const { text, left } = rproText(pool);
  if (!text) return void toast(t("No slot has a map from osu! yet."), { kind: "danger" });
  const count = text.split("\n").length;
  await copyText(text, left.length
    ? t("{maps} copied, without {slots}: osu! doesn't have those.", { maps: tn(count, "{n} map", "{n} maps"), slots: left.join(", ") })
    : tn(count, "Copied {n} map for the RPRO bot", "Copied {n} maps for the RPRO bot"));
}

export const shareMenu = (pool: Pool): MenuEntry[] => [
  { group: t("As a picture") },
  { label: t("Copy the picture"), icon: "copy", action: () => void showcase(pool, async (picture) => {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": picture })]);
    good(t("Picture copied"));
  }) },
  { label: t("Save the picture…"), icon: "download", action: () => void showcase(pool, async (picture) => save(pool, "png", new Uint8Array(await picture.arrayBuffer()), t("Save the picture"), t("PNG picture"))) },
  { group: t("As a table") },
  { label: t("Copy for a sheet"), icon: "copy", hint: "Sheets, Excel", action: () => void rowsOf(pool).then((rows) => copyText(toTsv(rows), t("Copied. Paste it into a sheet."))) },
  { label: t("Save as CSV…"), icon: "download", action: () => void saveTable(pool, "csv") },
  { label: t("Save as JSON…"), icon: "download", action: () => void saveTable(pool, "json") },
  ...(rproFits(pool) ? [{ group: t("For a bot") }, { label: t("Copy for the RPRO bot"), icon: "copy" as const, hint: t("a line per slot"), action: () => void copyForBot(pool) }] : []),
];

/* changelog.ts: what's new. After an update it shows what came since the last start, from Settings every version. */
import { CHANGELOG, linesOf, type ChangelogEntry } from "../lib/changelog";
import { date, esc } from "../lib/format";
import { t, tn } from "../lib/i18n";
import { openDialog } from "../ui/controls";

/** `entries`: the newest first; `updated`: it opens by itself after an update */
export function openChangelog(entries: ChangelogEntry[] = CHANGELOG, updated = false): void {
  if (!entries.length) return;
  const all = entries.length === CHANGELOG.length;
  const versionHtml = (entry: ChangelogEntry, i: number): string => {
    const lines = linesOf(entry);
    return `<details class="version"${updated || i === 0 ? " open" : ""}>
      <summary><b class="num">${esc(entry.version)}</b><span>${date(Date.parse(entry.date))}</span><small>${tn(lines.length, "{n} change", "{n} changes")}</small></summary>
      <ul>${lines.map((line, k) => `<li style="--k:${Math.min(k, 12)}">${esc(line)}</li>`).join("")}</ul>
    </details>`;
  };
  const { body, close } = openDialog({
    name: "changelog",
    title: updated ? t("New in osu!mate {version}", { version: entries[0].version }) : t("Changelog"),
    html: entries.map(versionHtml).join(""),
    more: updated && !all ? `<button class="btn btn-ghost" type="button" data-all>${t("All versions")}</button>` : "",
    no: updated ? t("Got it") : t("Done"),
  });
  body.parentElement!.querySelector("[data-all]")?.addEventListener("click", () => {
    close();
    openChangelog();
  });
}

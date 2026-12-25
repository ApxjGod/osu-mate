/* note.ts — your own words on a difficulty: a note and tags, kept in osu!mate only. */
import { esc } from "../lib/format";
import { keep, kept, type Note } from "../lib/kept";
import { closeAnimated } from "../ui/controls";
import { t } from "../lib/i18n";
import { readTags } from "../lib/tags";


/** What a note looks like under a difficulty's name. */
export const noteHtml = (n: Note | undefined): string =>
  n ? `<div class="diff-note">${n.tags.map((x) => `<span class="note-tag">${esc(x)}</span>`).join("")}${n.text ? `<span>${esc(n.text)}</span>` : ""}</div>` : "";

export function editNote(mapId: string, name: string): void {
  const had = kept("notes")[mapId];
  const bd = document.createElement("div");
  bd.className = "modal-backdrop dialog-backdrop";
  bd.innerHTML = `<form class="modal-panel dialog note-dialog" role="dialog" aria-modal="true" aria-label="${t("Note and tags")}">
    <div class="dialog-title">${t("Note and tags")}</div><div class="dialog-msg">${esc(name)}</div>
    <textarea class="dialog-input" rows="4" maxlength="1000" placeholder="${t("Slow start, then watch the stream at 1:20")}" aria-label="${t("Note")}">${esc(had?.text)}</textarea>
    <input class="dialog-input" type="text" maxlength="200" spellcheck="false" autocomplete="off" placeholder="${t("Tags, separated by commas")}" aria-label="${t("Tags, separated by commas")}" value="${esc(had?.tags.join(", "))}" />
    <div class="dialog-actions">${had ? `<button class="btn btn-ghost" type="button" data-act="drop">${t("Remove")}</button>` : ""}<button class="btn btn-ghost" type="button" data-act="cancel">${t("Cancel")}</button><button class="btn btn-primary" type="submit">${t("Save")}</button></div></form>`;
  document.body.appendChild(bd);
  const text = bd.querySelector("textarea")!;
  const tags = bd.querySelector<HTMLInputElement>("input")!;
  setTimeout(() => text.focus(), 30);
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    closeAnimated(bd);
  };
  const put = (n: Note | null) => {
    const all = { ...kept("notes") };
    if (n) all[mapId] = n;
    else delete all[mapId];
    keep("notes", all);
    close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);
  bd.addEventListener("pointerdown", (e) => e.target === bd && close());
  bd.querySelector("form")!.addEventListener("submit", (e) => {
    e.preventDefault();
    const n = { text: text.value.trim(), tags: readTags(tags.value), at: Date.now() };
    put(n.text || n.tags.length ? n : null);
  });
  bd.querySelector('[data-act="cancel"]')!.addEventListener("click", close);
  bd.querySelector('[data-act="drop"]')?.addEventListener("click", () => put(null));
}

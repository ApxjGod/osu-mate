/* note.ts: one's own words about a difficulty. They stay in osu!mate. */
import { esc } from "../lib/format";
import { t } from "../lib/i18n";
import { keep, kept, type Note } from "../lib/kept";
import { readTags } from "../lib/tags";
import { openDialog } from "../ui/controls";

/** how many of one's tags are offered */
const OFFERED = 10;

const tagHtml = (tag: string): string => `<span class="note-tag">${esc(tag)}</span>`;
/** What stands under a difficulty's name. */
export function noteHtml(note: Note | undefined): string {
  if (!note) return "";
  return `<div class="diff-note">${note.tags.map(tagHtml).join("")}${note.text ? `<span>${esc(note.text)}</span>` : ""}</div>`;
}

/** The tags used so far, the most used first. */
function usedTags(): string[] {
  const uses = new Map<string, number>();
  for (const { tags } of Object.values(kept("notes"))) for (const tag of tags) uses.set(tag, (uses.get(tag) ?? 0) + 1);
  return [...uses].sort((a, b) => b[1] - a[1]).map(([tag]) => tag);
}

function put(map: string, note: Note | null): void {
  const { [map]: _, ...others } = kept("notes");
  keep("notes", note ? { ...others, [map]: note } : others);
}

export function editNote(map: string, name: string): void {
  const old = kept("notes")[map];
  const offered = usedTags().slice(0, OFFERED);
  const { body, panel, close } = openDialog({
    name: "note-dialog", title: t("Note and tags"),
    html: `<div class="dialog-msg">${esc(name)}</div>
      <textarea class="dialog-input" rows="4" maxlength="1000" placeholder="${t("Slow start, then watch the stream at 1:20")}" aria-label="${t("Note")}">${esc(old?.text ?? "")}</textarea>
      <input class="dialog-input" type="text" maxlength="200" spellcheck="false" autocomplete="off" placeholder="${t("Tags, separated by commas")}" aria-label="${t("Tags, separated by commas")}" value="${esc(old?.tags.join(", ") ?? "")}">
      <div class="note-offers">${offered.map((tag) => `<button class="chip-toggle" type="button" data-tag="${esc(tag)}">${esc(tag)}</button>`).join("")}</div>`,
    more: old ? `<button class="btn btn-ghost" type="button" data-drop>${t("Remove")}</button>` : "",
    yes: {
      label: t("Save"),
      run: () => {
        const note = { text: text.value.trim(), tags: readTags(tags.value), at: Date.now() };
        put(map, note.text || note.tags.length ? note : null);
        close();
      },
    },
  });
  const text = body.querySelector("textarea")!;
  const tags = body.querySelector("input")!;
  const mark = (): void => {
    const now = readTags(tags.value);
    for (const chip of body.querySelectorAll<HTMLElement>("[data-tag]")) chip.classList.toggle("active", now.includes(chip.dataset.tag!));
  };
  mark();
  text.focus();
  tags.addEventListener("input", mark);
  panel.addEventListener("click", ({ target }) => {
    const button = (target as Element).closest<HTMLElement>("button");
    if (button?.dataset.drop !== undefined) {
      put(map, null);
      close();
    } else if (button?.dataset.tag) {
      const now = readTags(tags.value);
      const tag = button.dataset.tag;
      tags.value = (now.includes(tag) ? now.filter((other) => other !== tag) : [...now, tag]).join(", ");
      mark();
    }
  });
}

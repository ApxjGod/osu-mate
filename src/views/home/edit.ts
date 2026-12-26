/* edit.ts: the dialog in which one says what's on Home. What's changed shows behind it at once. */
import { t } from "../../lib/i18n";
import { keep, kept } from "../../lib/kept";
import { closeAnimated } from "../../ui/controls";
import { icon } from "../../ui/icons";
import { type HomeRow, layoutOf, type PlacedRow } from "./rows";

export const rowName = (row: HomeRow): string => ({
  tiles: t("Where you left off, session and goals"), played: t("Recently played"), picks: t("Quick picks"), added: t("Recently added"),
  collections: t("Collections"), most: t("Most played"), again: t("Haven't played in a while"),
})[row];
export const homeLayout = (): PlacedRow[] => layoutOf(kept("home"));

export function editHome(changed: () => void): void {
  let rows = homeLayout();
  const el = document.createElement("div");
  el.className = "modal-backdrop dialog-backdrop";
  el.innerHTML = `
    <div class="modal-panel dialog" role="dialog" aria-modal="true" aria-label="${t("Edit Home")}">
      <div class="dialog-title">${t("Edit Home")}</div>
      <div class="home-edit"></div>
      <div class="dialog-actions"><button class="btn btn-ghost" type="button" data-do="reset">${t("Reset")}</button><button class="btn btn-primary" type="button" data-do="close">${t("Done")}</button></div>
    </div>`;
  const list = el.querySelector(".home-edit")!;
  const draw = (): void => {
    const move = (i: number, by: number, label: string): string =>
      `<button class="icon-btn sm" type="button" data-move="${i}" data-by="${by}" aria-label="${label}"${rows[i + by] ? "" : " disabled"}>${icon("chevron-down", by < 0 ? "up" : "")}</button>`;
    list.innerHTML = rows.map(({ row, on }, i) => `
      <div><label><input type="checkbox" role="switch" data-row="${i}"${on ? " checked" : ""}><span>${rowName(row)}</span></label>${move(i, -1, t("Move up"))}${move(i, 1, t("Move down"))}</div>`).join("");
  };
  const save = (next: PlacedRow[]): void => {
    rows = next;
    keep("home", rows.map(({ row, on }) => (on ? row : `-${row}`)));
    draw();
    changed();
  };
  const close = (): void => {
    document.removeEventListener("keydown", escape, true);
    closeAnimated(el);
  };
  const escape = (event: KeyboardEvent): void => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };
  document.addEventListener("keydown", escape, true);
  el.addEventListener("change", ({ target }) => {
    const { dataset, checked } = target as HTMLInputElement;
    save(rows.map((row, i) => (i === Number(dataset.row) ? { ...row, on: checked } : row)));
    list.querySelector<HTMLElement>(`[data-row="${dataset.row}"]`)?.focus();
  });
  el.addEventListener("click", ({ target }) => {
    const { do: action, move, by } = (target as Element).closest<HTMLElement>("[data-do], [data-move]")?.dataset ?? {};
    if (target === el || action === "close") close();
    else if (action === "reset") save(layoutOf([]));
    else if (move) {
      const to = Number(move) + Number(by);
      const next = [...rows];
      next.splice(to, 0, ...next.splice(Number(move), 1));
      save(next);
      // the keyboard goes along with it
      const buttons = [...list.querySelectorAll<HTMLButtonElement>(`[data-move="${to}"]:not(:disabled)`)];
      (buttons.find((button) => button.dataset.by === by) ?? buttons[0])?.focus();
    }
  });
  draw();
  document.body.append(el);
  list.querySelector("input")?.focus();
}

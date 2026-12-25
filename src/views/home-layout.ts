/* home-layout.ts — which rows the Home page has, and in what order. Kept as one list: a row's name,
 * with "-" in front when it's hidden. */
import { layoutOf, type HomeRow } from "../lib/home-rows";
import { keep, kept } from "../lib/kept";
import { closeAnimated } from "../ui/controls";
import { icon } from "../ui/icons";
import { t } from "../lib/i18n";

const rowName = (r: HomeRow): string =>
  ({ tiles: t("Where you left off, session and goals"), played: t("Recently played"), picks: t("Quick picks"), added: t("Recently added"), collections: t("Collections"), most: t("Most played"), again: t("Haven't played in a while") })[r];

export const homeLayout = (): { row: HomeRow; on: boolean }[] => layoutOf(kept("home"));

export function editHome(done: () => void): void {
  let rows = homeLayout();
  const bd = document.createElement("div");
  bd.className = "modal-backdrop dialog-backdrop";
  bd.innerHTML = `<div class="modal-panel dialog home-edit" role="dialog" aria-modal="true" aria-label="${t("Edit Home")}"><div class="dialog-title">${t("Edit Home")}</div><div class="home-edit-rows"></div>
    <div class="dialog-actions"><button class="btn btn-ghost" type="button" data-act="reset">${t("Reset")}</button><button class="btn btn-primary" type="button" data-act="done">${t("Done")}</button></div></div>`;
  const list = bd.querySelector(".home-edit-rows")!;
  const draw = () => {
    list.innerHTML = rows
      .map(({ row, on }, i) => `<div class="home-edit-row"><input type="checkbox" role="switch" data-row="${i}" aria-label="${rowName(row)}" ${on ? "checked" : ""} /><span>${rowName(row)}</span>
        <button class="icon-btn sm" type="button" data-move="${i}" data-by="-1" aria-label="${t("Move up")}" ${i ? "" : "disabled"}>${icon("chevron-down", "up")}</button>
        <button class="icon-btn sm" type="button" data-move="${i}" data-by="1" aria-label="${t("Move down")}" ${i < rows.length - 1 ? "" : "disabled"}>${icon("chevron-down")}</button></div>`)
      .join("");
  };
  const save = () => {
    keep("home", rows.map((r) => (r.on ? r.row : `-${r.row}`)));
    done();
  };
  const close = () => {
    document.removeEventListener("keydown", onKey, true);
    closeAnimated(bd);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    e.preventDefault();
    e.stopPropagation();
    close();
  };
  document.addEventListener("keydown", onKey, true);
  bd.addEventListener("change", (e) => {
    const i = Number((e.target as HTMLInputElement).dataset.row);
    rows[i] = { ...rows[i], on: (e.target as HTMLInputElement).checked };
    save();
  });
  bd.addEventListener("click", (e) => {
    const el = e.target as Element;
    if (el === bd || el.closest('[data-act="done"]')) return close();
    if (el.closest('[data-act="reset"]')) {
      rows = layoutOf([]);
      draw();
      return save();
    }
    const move = el.closest<HTMLElement>("[data-move]");
    if (!move) return;
    const i = +move.dataset.move!;
    const j = i + +move.dataset.by!;
    if (j < 0 || j >= rows.length) return;
    [rows[i], rows[j]] = [rows[j], rows[i]];
    draw();
    // the same row's button again, so it can be moved on with the keyboard
    (list.querySelector<HTMLButtonElement>(`[data-move="${j}"][data-by="${move.dataset.by}"]:not(:disabled)`) ?? list.querySelector<HTMLButtonElement>(`[data-move="${j}"]:not(:disabled)`))?.focus();
    save();
  });
  draw();
  document.body.appendChild(bd);
  bd.querySelector<HTMLElement>("input")?.focus();
}

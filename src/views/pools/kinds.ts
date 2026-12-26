/* kinds.ts: the dialog for a new pool, or for the kinds of slot of one there is: how many of each, with which mods. */
import { esc } from "../../lib/format";
import { t, tn } from "../../lib/i18n";
import { createPool, kindInfo, type Pool, type PoolKind, presetKinds, slotCodes, updatePool } from "../../lib/pools";
import { store } from "../../lib/store";
import { attachSegIndicator, openDialog, uiConfirm } from "../../ui/controls";
import { icon } from "../../ui/icons";

const MANIA = 3;
const RULESETS = ["osu!", "osu!taiko", "osu!catch", "osu!mania"];
const MOST_SLOTS = 16;
const MOST_KINDS = 12;
/** in osu!mania only those that change how hard it is */
const modsOf = (mode: number): string[] => (mode === MANIA ? ["EZ", "NF", "HT", "DT"] : ["EZ", "NF", "HT", "HR", "DT", "HD", "FL"]);
/** can't be on together */
const AGAINST: Record<string, string> = { EZ: "HR", HR: "EZ", HT: "DT", DT: "HT" };

/** The key counts the library has most of. */
function usualKeys(): number[] {
  const count: Record<number, number> = {};
  for (const { mode, cs } of store.snap?.maps ?? []) if (mode === MANIA) count[Math.round(cs)] = (count[Math.round(cs)] ?? 0) + 1;
  const keys = Object.keys(count).map(Number).sort((a, b) => count[b] - count[a]).slice(0, 6);
  return keys.length ? keys : [4, 7];
}

function kindHtml({ code, count, mods }: PoolKind, place: number, mode: number, only: boolean): string {
  const { name, color } = kindInfo(code);
  const step = (by: number, label: string, art: "plus" | "minus", off: boolean): string => `<button class="icon-btn sm" type="button" data-step="${by}" aria-label="${label}"${off ? " disabled" : ""}>${icon(art)}</button>`;
  return `
    <div class="kind-row" data-kind="${place}" style="--k:${color}">
      <input class="dialog-input" type="text" maxlength="4" spellcheck="false" autocomplete="off" value="${esc(code)}" aria-label="${t("Short name")}">
      <span class="kind-name">${name === code ? "" : esc(name)}</span>
      <span class="stepper">${step(-1, t("Fewer"), "minus", count <= 1)}<b class="num">${count}</b>${step(1, t("More"), "plus", count >= MOST_SLOTS)}</span>
      <span class="kind-mods">${modsOf(mode).map((mod) => `<button class="chip-toggle${mods.includes(mod) ? " active" : ""}" type="button" data-mod="${mod}" aria-pressed="${mods.includes(mod)}">${mod}</button>`).join("")}</span>
      <button class="icon-btn sm" type="button" data-do="remove" data-tip="${t("Remove this kind")}" aria-label="${t("Remove this kind")}"${only ? " disabled" : ""}>${icon("x")}</button>
    </div>`;
}

/** The pool's id once it's made or saved, null if it was left. */
export function openKindsDialog(pool?: Pool): Promise<string | null> {
  const keys = usualKeys();
  const chosen = { mode: pool?.mode ?? MANIA, keys: pool ? pool.keys ?? null : keys[0] };
  let kinds: PoolKind[] = structuredClone(pool?.categories ?? presetKinds(chosen.mode));
  /** nothing changed yet: another ruleset brings its own kinds */
  let fresh = !pool;

  return new Promise((resolve) => {
    let made: string | null = null;
    const { body, panel, yes, close } = openDialog({
      title: pool ? t("Slots of {pool}", { pool: pool.name }) : t("New pool"), name: "kinds-dialog",
      yes: { label: pool ? t("Save") : t("Make"), run: () => void save() },
      more: `<span class="kinds-count num"></span>`, closed: () => resolve(made),
      html: `
        ${pool ? "" : `
          <input class="dialog-input" name="pool" type="text" spellcheck="false" autocomplete="off" maxlength="100" placeholder="${t("Name, for example the tournament's")}" aria-label="${t("Name")}">
          <div class="kinds-rules">
            <div class="seg-pill" role="group" aria-label="${t("Ruleset")}">${RULESETS.map((name, mode) => `<button type="button" data-mode="${mode}">${name}</button>`).join("")}</div>
            <div class="seg-pill" role="group" aria-label="${t("Keys")}" data-keys-row>${keys.map((count) => `<button type="button" data-keys="${count}">${count}K</button>`).join("")}</div>
          </div>`}
        <div class="label-caps">${t("Kinds of slot")}</div>
        <div class="kind-rows"></div>
        <div class="kinds-strip" aria-hidden="true"></div>
        <button class="btn btn-ghost btn-sm" type="button" data-do="add">${icon("plus")}<span>${t("Add a kind")}</span></button>`,
    });
    const list = body.querySelector<HTMLElement>(".kind-rows")!;
    const name = body.querySelector<HTMLInputElement>("[name=pool]");

    /** What depends on the kinds, apart from their fields. */
    const count = (): void => {
      const codes = kinds.map(({ code }) => code);
      yes!.disabled = codes.includes("") || new Set(codes).size < codes.length || name?.value.trim() === "";
      panel.querySelector(".kinds-count")!.textContent = tn(slotCodes(kinds).length, "{n} slot", "{n} slots");
      body.querySelector(".kinds-strip")!.innerHTML = kinds.map((kind) => `<i style="--k:${kindInfo(kind.code).color};flex-grow:${kind.count}"></i>`).join("");
    };
    const draw = (): void => {
      list.innerHTML = kinds.map((kind, place) => kindHtml(kind, place, chosen.mode, kinds.length === 1)).join("");
      for (const button of body.querySelectorAll<HTMLElement>("[data-mode], [data-keys]")) {
        const { mode, keys: of } = button.dataset;
        button.classList.toggle("active", mode === `${chosen.mode}` || of === `${chosen.keys}`);
      }
      const row = body.querySelector<HTMLElement>("[data-keys-row]");
      if (row) row.hidden = chosen.mode !== MANIA;
      count();
    };

    const save = async (): Promise<void> => {
      yes!.disabled = true;
      if (pool) {
        const left = slotCodes(kinds);
        const lost = pool.slots.map(({ slot }) => slot).filter((code) => !left.includes(code));
        const sure = !lost.length || await uiConfirm(t("The maps in {slots} leave the pool.", { slots: lost.join(", ") }), {
          title: tn(lost.length, "{n} filled slot goes", "{n} filled slots go"), confirmLabel: t("Save"), danger: true,
        });
        if (!sure) return count();
        await updatePool(pool.id, { categories: kinds });
        made = pool.id;
      } else {
        made = await createPool(name!.value.trim(), chosen.mode, chosen.mode === MANIA ? chosen.keys : null, kinds) ?? null;
        if (!made) return count();
      }
      close();
    };

    body.addEventListener("input", ({ target }) => {
      const field = target as HTMLInputElement;
      const row = field.closest<HTMLElement>(".kind-row");
      if (row) {
        const code = field.value.toUpperCase().replace(/[^A-Z]/g, "");
        if (field.value !== code) field.value = code;
        kinds[Number(row.dataset.kind)].code = code;
        fresh = false;
        const info = kindInfo(code);
        row.style.setProperty("--k", info.color);
        row.querySelector(".kind-name")!.textContent = info.name === code ? "" : info.name;
      }
      count();
    });
    body.addEventListener("click", ({ target }) => {
      const button = (target as Element).closest<HTMLButtonElement>("button");
      if (!button) return;
      const { mode, keys: of, step, mod, do: what } = button.dataset;
      const place = Number(button.closest<HTMLElement>(".kind-row")?.dataset.kind);
      const kind = kinds[place];
      if (of) chosen.keys = Number(of);
      else if (mode) {
        chosen.mode = Number(mode);
        if (fresh) kinds = presetKinds(chosen.mode);
        else for (const one of kinds) one.mods = one.mods.filter((had) => modsOf(chosen.mode).includes(had));
      } else {
        fresh = false;
        if (step) kind.count += Number(step);
        else if (mod) kind.mods = kind.mods.includes(mod) ? kind.mods.filter((had) => had !== mod) : [...kind.mods.filter((had) => had !== AGAINST[mod]), mod];
        else if (what === "remove") kinds.splice(place, 1);
        else if (what === "add" && kinds.length < MOST_KINDS) kinds.push({ code: "", count: 1, mods: [] });
      }
      draw();
      // it's a new button now, but the same one for the keyboard
      if (what === "add") list.querySelector<HTMLInputElement>(".kind-row:last-child input")?.focus();
      else if (step || mod) list.children[place].querySelector<HTMLElement>(step ? `[data-step="${step}"]` : `[data-mod="${mod}"]`)?.focus();
    });

    draw();
    const rulesets = body.querySelector<HTMLElement>(".seg-pill");
    if (rulesets) attachSegIndicator(rulesets);
    setTimeout(() => (name ?? list.querySelector("input"))?.focus(), 30);
  });
}

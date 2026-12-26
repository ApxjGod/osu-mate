/* add.ts: "Add to pool…" of a difficulty: first the pool, then the slot. */
import { num } from "../../lib/format";
import { t } from "../../lib/i18n";
import { fitsPool, poolById, pools, poolSlot, setPoolSlot, slotChart, slotCodes, slotMapIdx } from "../../lib/pools";
import { type MenuEntry, openMenu } from "../../ui/controls";
import { openKindsDialog } from "./kinds";

type Spot = Parameters<typeof openMenu>[0];
/** A menu can only open once the one before it is gone. */
const then = (at: Spot, entries: MenuEntry[], width: number): void => void setTimeout(() => openMenu(at, entries, { minWidth: width }));

export function poolPicker(at: Spot, map: number): void {
  const fitting = pools().filter((pool) => fitsPool(pool, map)).map((pool): MenuEntry => {
    const has = pool.slots.find((slot) => slotMapIdx(slot) === map);
    return { label: pool.name, icon: "flag", checked: !!has, hint: has?.slot ?? `${num(pool.slots.length)}/${num(slotCodes(pool.categories).length)}`, action: () => slotsOf(at, pool.id, map) };
  });
  then(at, [
    ...(fitting.length ? [{ group: t("Add to pool") }, ...fitting, "sep" as const] : []),
    { label: t("New pool…"), icon: "plus", action: async () => {
      const made = await openKindsDialog();
      if (made) slotsOf(at, made, map);
    } },
  ], 220);
}

function slotsOf(at: Spot, id: string, map: number): void {
  const pool = poolById(id);
  if (!pool) return;
  then(at, [{ group: pool.name }, ...slotCodes(pool.categories).map((code): MenuEntry => {
    const slot = poolSlot(pool, code);
    const here = !!slot && slotMapIdx(slot) === map;
    return { label: code, hint: slot ? slotChart(slot)?.title ?? t("not in the library") : t("empty"), checked: here, disabled: here, action: () => void setPoolSlot(id, code, map) };
  })], 240);
}

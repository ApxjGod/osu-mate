/* The controls every page uses. */
import { watchPointer } from "./pointer";
import { watchRanges } from "./range";
import { watchTips } from "./tips";

export { closeAnimated, reduceMotion } from "./closing";
export { uiConfirm, uiPrompt } from "./dialog";
export { closeMenus, openMenu, type MenuEntry, type MenuItem } from "./menu";
export { updateRange } from "./range";
export { attachSegIndicator } from "./segments";
export { type Dialog, openDialog } from "./window";
export { createSelect, type SelectHandle, type SelectOption } from "./select";
export { toast } from "./toast";

export function initControls(): void {
  watchTips();
  watchRanges();
  watchPointer();
}

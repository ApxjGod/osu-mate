/* care-data.ts: what the library takes on disk (src-tauri/src/care.rs), asked for once and shared by
 * Library care and the delete window. */
import { api } from "./api";
import { events } from "./store";
import type { CareReport } from "./types";

let asked: Promise<CareReport> | null = null;
events.on("library", () => (asked = null));

/** The report; `anew` has it made again. */
export function careReport(anew = false): Promise<CareReport> {
  if (asked && !anew) return asked;
  const asking = (asked = api.libraryCare());
  // a failed one isn't kept
  asking.catch(() => asked === asking && (asked = null));
  return asking;
}

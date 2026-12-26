/* content-art.ts: whose picture colours the app: the page's, if it has one; else that of the song that plays;
 * else one that's there so there's any at all. */
import { setContentArt } from "./theme";

const wanted: { page?: string | null; song: string | null; resting: string | null } = { song: null, resting: null };

function want(change: Partial<typeof wanted>): void {
  Object.assign(wanted, change);
  const { page, song, resting } = wanted;
  setContentArt(page === undefined ? (song ?? resting) : page);
}

/** For a page; null: none at all, undefined: it's not the page's any more. */
export const claimContentArt = (page: string | null | undefined): void => want({ page });
export const setSongArt = (song: string | null): void => want({ song });
export function setRestingArt(resting: string | null): void {
  if (resting !== wanted.resting) want({ resting });
}

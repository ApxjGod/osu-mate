/* twitch-chat.ts — reading a Twitch chat: channel names, lines, osu! links in them, the limits. */
/** "#name", "twitch.tv/name" → "name"; null: no channel's name */
export function channelOf(text: string): string | null {
  const m = /^(?:https?:\/\/)?(?:www\.|m\.)?(?:twitch\.tv\/)?[@#]?([a-z0-9_]{3,25})\/?$/i.exec(text.trim());
  return m ? m[1].toLowerCase() : null;
}

/** A chat line: who said what in which channel. */
export function readLine(line: string): { from: string; text: string } | null {
  const m = /^(?:@\S+ )?:([a-z0-9_]{1,30})!\S+ PRIVMSG #\S+ :(.*)$/i.exec(line);
  return m && { from: m[1], text: m[2] };
}

/** The first difficulty somebody links to. */
export function askedFor(text: string): number | null {
  const m = /osu\.ppy\.sh\/(?:beatmapsets\/\d{1,10}\/?#(?:osu|taiko|fruits|mania)\/|beatmaps\/|b\/)(\d{1,10})/i.exec(text);
  return m ? Number(m[1]) : null;
}

export interface Limits {
  min: number;
  max: number;
  /** 0: any length */
  minutes: number;
}
export const within = (l: Limits, m: { sr: number; length: number }): boolean => m.sr >= l.min && (l.max <= 0 || m.sr <= l.max + 0.005) && (l.minutes <= 0 || m.length <= l.minutes * 60_000);

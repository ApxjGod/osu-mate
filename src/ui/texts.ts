/* texts.ts: texts that are written again and again while a song plays. The page is only touched for those that
 * are different this time. */

export class Texts {
  private readonly shown = new Map<string, { at: Element | null; text?: string }>();

  /** They go in the elements inside `root` that have a data-live with their name. */
  constructor(private readonly root: ParentNode) {}

  private write(name: string, text: string, how: "textContent" | "innerHTML"): void {
    let field = this.shown.get(name);
    if (!field) this.shown.set(name, (field = { at: this.root.querySelector(`[data-live="${name}"]`) }));
    if (!field.at || field.text === text) return;
    field.text = text;
    field.at[how] = text;
  }

  set(texts: Record<string, string>): void {
    for (const name in texts) this.write(name, texts[name], "textContent");
  }

  /** The same with markup. */
  html(name: string, markup: string): void {
    this.write(name, markup, "innerHTML");
  }
}

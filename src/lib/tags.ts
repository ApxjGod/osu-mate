/** What someone typed as tags: "Reading, #tech; AIM" → ["reading", "tech", "aim"] */
export const readTags = (s: string): string[] => [...new Set(s.toLowerCase().split(/[,;\n]+/).map((x) => x.trim().replace(/^#/, "").slice(0, 24)).filter(Boolean))].slice(0, 8);

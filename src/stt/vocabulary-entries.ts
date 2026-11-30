// Vocabulary storage keeps the native line format: `term` or `term = heard, heard`.
export type VocabularyEntry = { term: string; heard: string[] };

const list = (text: string) =>
  text
    .split(",")
    .map((alias) => alias.trim())
    .filter(Boolean);
const same = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: "accent" }) === 0;

export const parseVocabulary = (text: string): VocabularyEntry[] =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [term, heard = ""] = line.split(/=(.*)/s);
      return { term: term.trim(), heard: list(heard) };
    });

export const vocabularyLine = ({ term, heard }: VocabularyEntry) =>
  heard.length ? `${term} = ${heard.join(", ")}` : term;

/** The list with the term added, or merged into an existing same term; null when it cannot be added. */
export function addVocabulary(
  entries: VocabularyEntry[],
  term: string,
  heard: string,
  limits: { entries: number; line: number },
): VocabularyEntry[] | null {
  const next = { term: term.trim(), heard: list(heard) };
  // A term cannot hold "=": everything after it is read as misheard forms.
  if (!next.term || next.term.includes("=")) return null;
  const index = entries.findIndex((entry) => same(entry.term, next.term));
  if (index < 0) {
    if (entries.length >= limits.entries) return null;
    return vocabularyLine(next).length <= limits.line
      ? [...entries, next]
      : null;
  }
  const old = entries[index];
  const merged = {
    term: old.term,
    heard: [
      ...old.heard,
      ...next.heard.filter((alias) => !old.heard.some((h) => same(h, alias))),
    ],
  };
  return vocabularyLine(merged).length <= limits.line
    ? entries.map((entry, i) => (i === index ? merged : entry))
    : null;
}

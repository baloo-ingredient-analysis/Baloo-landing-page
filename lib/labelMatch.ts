// Is a freshly read label the same one behind a stored analysis? Two shops can sell different products
// under one name ("Tomato Soup"), so a name alone must never decide. Pure, portable.
//
// Compares words and their order across entries, not entry by entry: the model may split an entry or
// turn its words around ("Colour: Caramel" / "Caramel Colour"). Any real difference means "not the same". A
// wrong "no" costs one analysis; a wrong "yes" could hide an allergen. A label in another language
// never matches the stored English names, so it is analysed again.

import { normalizeName } from "./canonical";

// Words that say what an ingredient does or join a phrase, never what it is.
const NOISE = new Set(
  ("and or of from with in the a added contains " +
    "emulsifier stabiliser stabilizer thickener sweetener preservative antioxidant humectant colour color " +
    "acidity regulator raising gelling agent")
    .split(" "),
);

type Word = { word: string; entry: number };

function labelWords(list: string[]): Word[] {
  return list
    .flatMap((name, entry) =>
      normalizeName(name.replace(/\d+(?:[.,]\d+)?\s*%/g, " "))
        .split(" ")
        .map((w) => (w.length > 3 ? w.replace(/(?<=[sxo]|ch|sh)es$|(?<!s)s$/, "") : w))
        .filter((w) => w && !NOISE.has(w))
        .map((word) => ({ word, entry })),
    )
    .sort((x, y) => (x.word < y.word ? -1 : x.word > y.word ? 1 : x.entry - y.entry));
}

export function sameLabel(a: string[], b: string[]): boolean {
  // normalizeName drops other alphabets, so such a word would go unnoticed.
  // A lone Greek letter ("β-carotene") is fine.
  const unreadable = (name: string) => !normalizeName(name) || /(?:(?!\p{Script=Latin})\p{L}){2}/u.test(name);
  if ([...a, ...b].some(unreadable)) return false;
  const x = labelWords(a);
  const y = labelWords(b);
  if (!x.length || x.length !== y.length || x.some((w, i) => w.word !== y[i].word)) return false;
  // Same words. Label order is quantity order, so no word may change place with one of another entry.
  const places = x.map((w, i) => [w.entry, y[i].entry]).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  return places.every((p, i) => i === 0 || p[1] >= places[i - 1][1]);
}

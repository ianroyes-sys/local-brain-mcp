// Mechanical checks used by loc.js and the benchmark. No model involved: plain string comparison.

// Normalize for comparison: case, markdown punctuation, smart quotes, dashes, whitespace.
export const norm = (s) => (s || "").toLowerCase().replace(/[*_`>#|\[\]]/g, " ").replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/[–—]/g, "-").replace(/\s+/g, " ").trim();

// Numbers in a string, commas removed ("1,840" -> "1840", "$2.99" -> "2.99").
export const nums = (s) => (String(s || "").match(/\d[\d,.]*\d|\d/g) || []).map((n) => n.replace(/,/g, "").replace(/\.$/, ""));

// null when the quote is a verbatim (normalized) substring of the source, otherwise the reason it failed.
export function verifyQuote(quote, src) {
  const q = norm(quote);
  if (q.length < 8) return "quote too short";
  if (!norm(src).includes(q)) return "quote not found in source";
  return null;
}

// Ground-truth match for the benchmark: expected may be a string or a list of acceptable strings.
export function containsExpected(text, expected) {
  const t = norm(text);
  return [].concat(expected).some((e) => t.includes(norm(e)));
}

const STOP = new Set(("the and for with what how why who are was were is its it this that from into about your you can does did has have had will " +
  "not but per each than then they them their there here our out off all any one two via also only just yes based uses used use").split(" "));

// Strict support check for free-text (paraphrased) answers: every number and every content word must appear in the source.
// Returns the unsupported tokens; an empty list means the answer passes.
export function unsupportedTokens(answer, src) {
  const s = norm(src);
  const srcNums = new Set(nums(src));
  const missingNums = [...new Set(nums(answer))].filter((n) => !srcNums.has(n));
  const words = [...new Set(norm(answer).replace(/\d[\d,.]*/g, " ").split(/[^a-z0-9'+.-]+/).map((w) => w.replace(/^[.'-]+|[.'-]+$/g, ""))
    .filter((w) => w.length > 2 && !STOP.has(w)))];
  const missingWords = words.filter((w) => !s.includes(w));
  return { numbers: missingNums, words: missingWords };
}

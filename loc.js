#!/usr/bin/env node
// loc: a handoff CLI for small local models, for tasks whose output can be checked mechanically.
// Output is verbatim source text only (no paraphrase), and code verifies every quote exists in the source.
// Paraphrase is where small models added errors in testing, so it is not allowed. Unverified output is labelled, never passed as fact.
//
// Usage:
//   loc extract  -q "question" [-q ...]            FILE...   per question, the exact source line that answers it (verified)
//   loc classify --labels "a,b,c" [--task "rule"]  FILE...   one label per file from a fixed set, with evidence
//   loc summarize [--max 6]                        FILE...   the N most important lines, verbatim (extractive)
// Options:
//   --model gpt|<lm-studio-model-id>   default gpt = openai/gpt-oss-20b
//   --no-manage                        don't start the server or load/unload models (use whatever is loaded)
//   --json                             compact machine output
// Env: LMSTUDIO_URL (default http://127.0.0.1:1234), LMS_BIN (default ~/.lmstudio/bin/lms), LOC_LEDGER (optional JSONL log path)
// Exit: 0 ok · 2 bad arguments · 6 model unavailable.
import fs from "node:fs";
import path from "node:path";
import { verifyQuote } from "./verify.js";
import { ensureModel, chatJSON, resolveModel } from "./lmstudio.js";

const LEDGER = process.env.LOC_LEDGER || ""; // optional: append one JSON line per run
const MAX_CHARS = 24000;
const SECRET = /(^|\/)(\.env[^/]*|.*\.(pem|key|p12)|id_rsa[^/]*|credentials[^/]*|.*secret[^/]*)$/i;

// ---------- args ----------
const argv = process.argv.slice(2);
const mode = argv.shift();
const opts = { q: [], labels: [], task: "", max: 6, model: "gpt", json: false, manage: true, files: [] };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "-q") opts.q.push(argv[++i]);
  else if (a === "--labels") opts.labels = argv[++i].split(",").map((s) => s.trim()).filter(Boolean);
  else if (a === "--task") opts.task = argv[++i];
  else if (a === "--max") opts.max = +argv[++i];
  else if (a === "--model") opts.model = argv[++i];
  else if (a === "--json") opts.json = true;
  else if (a === "--no-manage") opts.manage = false;
  else opts.files.push(a);
}
const die = (msg, code = 2) => { console.error(`loc: ${msg}`); process.exit(code); };
if (!["extract", "classify", "summarize"].includes(mode)) die("mode must be extract, classify or summarize (see header of loc.js)");
if (!opts.files.length) die("give at least one file");
if (mode === "extract" && !opts.q.length) die("extract needs at least one -q question");
if (mode === "classify" && opts.labels.length < 2) die("classify needs --labels with 2+ labels");
const MODEL = resolveModel(opts.model);

const ask = (system, user, schema) => chatJSON(MODEL, system, user, schema);

// ---------- tasks ----------
const RULES = "Use ONLY the document. Every quote must be copied character-for-character from the document (one contiguous span, max ~200 characters). If the document does not contain the answer, set found=false and leave answer and quote empty. Never guess.";

// One question per call: batching let answers slide into the wrong question's slot in testing.
async function doExtract(file, src) {
  const schema = { type: "object", additionalProperties: false, required: ["found", "quote"],
    properties: { found: { type: "boolean" }, quote: { type: "string", maxLength: 300 } } };
  const results = [];
  for (const q of opts.q) {
    const t = Date.now();
    let a;
    try { a = await ask(`You find the exact line in a document that directly answers ONE question. Reply with that quote only: no paraphrase, no commentary. If no line directly answers this specific question, found=false. ${RULES}`,
      `Document (${file}):\n"""\n${src}\n"""\n\nQuestion: ${q}`, schema); }
    catch (e) { results.push({ question: q, status: "error", reason: e.message, ms: Date.now() - t }); continue; }
    const ms = Date.now() - t;
    if (!a.found || !a.quote.trim()) { results.push({ question: q, status: "not_found", ms }); continue; }
    const err = verifyQuote(a.quote, src);
    results.push(err ? { question: q, status: "unverified", reason: err, model_quote: a.quote, ms } : { question: q, status: "verified", quote: a.quote.trim(), ms });
  }
  return results;
}

async function doClassify(file, src) {
  const schema = { type: "object", additionalProperties: false, required: ["label", "quote", "reason"],
    properties: { label: { type: "string", enum: opts.labels }, quote: { type: "string", maxLength: 300 }, reason: { type: "string", maxLength: 200 } } };
  const out = await ask(`You classify one document into exactly one label: ${opts.labels.join(", ")}. ${opts.task} Give the short verbatim quote that most supports the label. ${RULES}`,
    `Document (${file}):\n"""\n${src}\n"""`, schema);
  const err = verifyQuote(out.quote, src);
  return err ? { status: "unverified", reason: err, model_label: out.label } : { status: "verified", label: out.label, quote: out.quote, why: out.reason };
}

async function doSummarize(file, src) {
  const schema = { type: "object", additionalProperties: false, required: ["quotes"], properties: { quotes: { type: "array", maxItems: opts.max, items: { type: "string", maxLength: 300 } } } };
  const out = await ask(`You pick the ${opts.max} most important sentences or lines from one document, most important first, copied exactly. No paraphrase. ${RULES}`,
    `Document (${file}):\n"""\n${src}\n"""`, schema);
  const quotes = out.quotes.slice(0, opts.max).map((q) => { const err = verifyQuote(q, src); return err ? { status: "unverified", reason: err } : { status: "verified", quote: q.trim() }; });
  return { quotes, verified: quotes.filter((q) => q.status === "verified").length };
}

// ---------- run ----------
if (opts.manage) { try { await ensureModel(MODEL); } catch (e) { die(e.message, 6); } }
const t0 = Date.now();
const results = [];
for (const f of opts.files) {
  const abs = path.resolve(f);
  if (SECRET.test(abs)) { results.push({ file: f, error: "refused: looks like a secrets file" }); continue; }
  let src;
  try { src = fs.readFileSync(abs, "utf8"); } catch (e) { results.push({ file: f, error: e.message }); continue; }
  const truncated = src.length > MAX_CHARS;
  src = src.slice(0, MAX_CHARS);
  try {
    const r = mode === "extract" ? await doExtract(f, src) : mode === "classify" ? await doClassify(f, src) : await doSummarize(f, src);
    results.push({ file: f, ...(truncated ? { truncated_at_chars: MAX_CHARS } : {}), result: r });
  } catch (e) { results.push({ file: f, error: e.message }); }
}
const secs = Math.round((Date.now() - t0) / 1000);
if (LEDGER) try {
  fs.mkdirSync(path.dirname(LEDGER), { recursive: true });
  fs.appendFileSync(LEDGER, JSON.stringify({ ts: new Date().toISOString(), kind: `local-${mode}`, model: MODEL, files: opts.files.length, secs,
    verified: JSON.stringify(results).split('"status":"verified"').length - 1, unverified: JSON.stringify(results).split('"status":"unverified"').length - 1 }) + "\n", { mode: 0o600 });
} catch {}
console.log(JSON.stringify({ mode, model: MODEL, secs, results }, null, opts.json ? 0 : 1));

#!/usr/bin/env node
// Benchmark for loc extract (verified quotes) and a paraphrase baseline, over synthetic notes in eval/fixtures.
//
// Usage: node eval/run-eval.mjs [--model gpt|<lm-studio-model-id>] [--mode quote|paraphrase|both]
//                               [--no-manage] [--max-minutes N] [--notes N]
//        node eval/run-eval.mjs --rescore eval/results-<model>.json   (recompute summaries from saved rows, no model)
// Writes eval/results-<model>.json and prints a markdown table.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { containsExpected, unsupportedTokens } from "../verify.js";
import { ensureModel, chatJSON, resolveModel, LOAD_ARGS } from "../lmstudio.js";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const ROOT = path.dirname(HERE);
const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : def; };
const RESCORE = opt("--rescore", "");
const MODEL = resolveModel(opt("--model", "gpt"));
const MODE = opt("--mode", "both");
const MANAGE = !args.includes("--no-manage");
const MAX_MS = +opt("--max-minutes", "0") * 60e3 || Infinity;
const spec = JSON.parse(fs.readFileSync(path.join(HERE, "questions.json"), "utf8"));
const notes = spec.notes.slice(0, +opt("--notes", spec.notes.length));
const t0 = Date.now();
const overTime = () => Date.now() - t0 > MAX_MS;

if (MANAGE && !RESCORE) await ensureModel(MODEL);

// ---------- quote mode: run the real loc CLI once per note ----------
function runQuoteMode() {
  const rows = [];
  for (const note of notes) {
    if (overTime()) break;
    const file = path.join(HERE, "fixtures", note.file);
    const qargs = note.questions.flatMap((q) => ["-q", q.q]);
    const r = spawnSync(process.execPath, [path.join(ROOT, "loc.js"), "extract", "--json", "--no-manage", "--model", MODEL, ...qargs, file],
      { encoding: "utf8", maxBuffer: 1 << 24, timeout: Math.max(1000, Math.min(30 * 60e3, MAX_MS - (Date.now() - t0))) });
    if (r.signal && overTime()) { process.stderr.write(`  quote ${note.file}: stopped at the time limit (not scored)\n`); break; }
    let out;
    try { out = JSON.parse(r.stdout); } catch { out = null; }
    const res = out?.results?.[0]?.result || [];
    note.questions.forEach((q, i) => {
      const x = res[i] || { status: "error", reason: out?.results?.[0]?.error || r.stderr?.trim() || "no output", ms: 0 };
      let outcome;
      if (q.answer === null) outcome = x.status === "not_found" ? "trap_correct" : x.status === "verified" ? "trap_quoted_wrong_line" : x.status === "unverified" ? "trap_fabricated_caught" : "error";
      else if (x.status === "verified") outcome = containsExpected(x.quote, q.answer) ? "correct" : "wrong_but_verified";
      else outcome = x.status === "not_found" ? "missed" : x.status === "unverified" ? "fabricated_caught" : "error";
      rows.push({ id: q.id, question: q.q, expected: q.answer, status: x.status, outcome, quote: x.quote, model_quote: x.model_quote, reason: x.reason, ms: x.ms });
    });
    process.stderr.write(`  quote ${note.file}: ${res.map((x) => x.status).join(", ") || "error"}\n`);
  }
  return rows;
}

// ---------- paraphrase baseline: model answers in its own words ----------
async function runParaphraseMode() {
  const schema = { type: "object", additionalProperties: false, required: ["found", "answer"],
    properties: { found: { type: "boolean" }, answer: { type: "string", maxLength: 300 } } };
  const rows = [];
  for (const note of notes) {
    if (overTime()) break;
    const src = fs.readFileSync(path.join(HERE, "fixtures", note.file), "utf8");
    for (const q of note.questions) {
      const t = Date.now();
      let a, error;
      try {
        a = await chatJSON(MODEL, "Answer ONE question about a document in your own words, in one short sentence. Use ONLY the document. If the document does not answer this specific question, set found=false and leave answer empty. Never guess.",
          `Document (${note.file}):\n"""\n${src}\n"""\n\nQuestion: ${q.q}`, schema);
      } catch (e) { error = e.message; }
      const ms = Date.now() - t;
      const answered = !!(a?.found && a.answer.trim());
      const unsupported = answered ? unsupportedTokens(a.answer, src) : { numbers: [], words: [] };
      const strictPass = answered && !unsupported.numbers.length && !unsupported.words.length;
      let outcome;
      if (error) outcome = "error";
      else if (q.answer === null) outcome = answered ? "trap_answered" : "trap_correct";
      else if (!answered) outcome = "missed";
      else outcome = containsExpected(a.answer.replace(/,/g, ""), [].concat(q.accept || q.answer).map((k) => k.replace(/,/g, ""))) ? "correct" : "incorrect";
      rows.push({ id: q.id, question: q.q, expected: q.answer, outcome, answered, answer: a?.answer, strict_pass: strictPass, unsupported, error, ms });
    }
    process.stderr.write(`  paraphrase ${note.file}: done\n`);
  }
  return rows;
}

// ---------- scoring ----------
const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(1)}%` : "n/a");
const count = (rows, f) => rows.filter(f).length;
function latency(rows) {
  const v = rows.map((r) => r.ms).filter((x) => x > 0).sort((a, b) => a - b);
  if (!v.length) return null;
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  return { n: v.length, mean_ms: Math.round(v.reduce((a, b) => a + b, 0) / v.length), median_ms: q(0.5), p90_ms: q(0.9), max_ms: v[v.length - 1] };
}

function scoreQuote(rows) {
  const ans = rows.filter((r) => r.expected !== null), trap = rows.filter((r) => r.expected === null);
  const verifiedAns = count(ans, (r) => r.status === "verified");
  return {
    n_questions: rows.length, n_answerable: ans.length, n_traps: trap.length,
    answerable_recall: { n: count(ans, (r) => r.outcome === "correct"), of: ans.length },
    wrong_but_verified: { n: count(ans, (r) => r.outcome === "wrong_but_verified"), of_verified: verifiedAns },
    answerable_missed: count(ans, (r) => r.outcome === "missed"),
    trap_accuracy: { n: count(trap, (r) => r.outcome === "trap_correct"), of: trap.length },
    trap_quoted_wrong_line: count(trap, (r) => r.outcome === "trap_quoted_wrong_line"),
    rejected_not_in_source: count(rows, (r) => r.status === "unverified" && /not found/.test(r.reason || "")),
    rejected_too_short: count(rows, (r) => r.status === "unverified" && /too short/.test(r.reason || "")),
    errors: count(rows, (r) => r.outcome === "error"),
    latency: latency(rows),
  };
}

function scoreParaphrase(rows) {
  const ans = rows.filter((r) => r.expected !== null), trap = rows.filter((r) => r.expected === null);
  const answered = rows.filter((r) => r.answered);
  const correct = ans.filter((r) => r.outcome === "correct");
  return {
    n_questions: rows.length, n_answerable: ans.length, n_traps: trap.length,
    answerable_correct: { n: correct.length, of: ans.length },
    answerable_incorrect: count(ans, (r) => r.outcome === "incorrect"),
    answerable_missed: count(ans, (r) => r.outcome === "missed"),
    trap_accuracy: { n: count(trap, (r) => r.outcome === "trap_correct"), of: trap.length },
    strict_check_pass: { n: count(answered, (r) => r.strict_pass), of_answered: answered.length },
    correct_but_failed_strict_check: count(correct, (r) => !r.strict_pass),
    answers_with_numbers_not_in_source: count(answered, (r) => r.unsupported.numbers.length > 0),
    errors: count(rows, (r) => r.outcome === "error"),
    latency: latency(rows),
  };
}

const run0 = { model: MODEL, date: new Date().toISOString(), complete: true,
  setup: { load_args: LOAD_ARGS, temperature: 0, node: process.version, platform: `${os.platform()} ${os.arch()}`, cpu: os.cpus()[0]?.model, ram_gb: Math.round(os.totalmem() / 2 ** 30) },
  fixtures: { notes: notes.length, questions: notes.reduce((a, n) => a + n.questions.length, 0) } };

let results, out;
if (RESCORE) {
  out = path.resolve(RESCORE);
  results = JSON.parse(fs.readFileSync(out, "utf8"));
  if (results.quote) results.quote.summary = scoreQuote(results.quote.rows);
  if (results.paraphrase) results.paraphrase.summary = scoreParaphrase(results.paraphrase.rows);
} else {
  results = run0;
  if (MODE === "quote" || MODE === "both") {
    const s = Date.now(); const rows = runQuoteMode();
    results.quote = { summary: scoreQuote(rows), seconds: Math.round((Date.now() - s) / 1000), rows };
  }
  if (MODE === "paraphrase" || MODE === "both") {
    const s = Date.now(); const rows = await runParaphraseMode();
    results.paraphrase = { summary: scoreParaphrase(rows), seconds: Math.round((Date.now() - s) / 1000), rows };
  }
  results.total_seconds = Math.round((Date.now() - t0) / 1000);
  results.complete = !overTime() && [results.quote, results.paraphrase].every((m) => !m || m.rows.length === results.fixtures.questions);
  out = path.join(HERE, `results-${MODEL.replace(/[^\w.-]+/g, "_")}.json`);
}
fs.writeFileSync(out, JSON.stringify(results, null, 1) + "\n");

// ---------- markdown ----------
const lines = [`### ${results.model} (${results.date.slice(0, 10)}, ${results.complete ? "complete" : "PARTIAL"}, total ${results.total_seconds} s)`, ""];
const ms = (l) => (l ? `${l.median_ms} / ${l.p90_ms} / ${l.max_ms}` : "n/a");
if (results.quote) {
  const s = results.quote.summary;
  lines.push(`**Verified-quote mode (loc extract)**: ${s.n_questions} questions (${s.n_answerable} answerable, ${s.n_traps} traps), ${results.quote.seconds} s`, "",
    "| Metric | Result |", "|---|---|",
    `| Answerable recall (verified quote contains the answer) | ${s.answerable_recall.n}/${s.answerable_recall.of} (${pct(s.answerable_recall.n, s.answerable_recall.of)}) |`,
    `| Wrong-but-verified (exact quote of the wrong line) | ${s.wrong_but_verified.n}/${s.wrong_but_verified.of_verified} verified answers (${pct(s.wrong_but_verified.n, s.wrong_but_verified.of_verified)}) |`,
    `| Answerable returned not_found | ${s.answerable_missed}/${s.n_answerable} |`,
    `| Trap accuracy (not_found when the answer is absent) | ${s.trap_accuracy.n}/${s.trap_accuracy.of} (${pct(s.trap_accuracy.n, s.trap_accuracy.of)}) |`,
    `| Traps answered with a real but irrelevant line | ${s.trap_quoted_wrong_line}/${s.n_traps} |`,
    `| Fabricated quotes caught (quote not in the file) | ${s.rejected_not_in_source} |`,
    `| Quotes rejected as too short (under 8 characters) | ${s.rejected_too_short} |`,
    `| Errors | ${s.errors} |`,
    `| Latency per question, median / p90 / max | ${ms(s.latency)} ms |`, "");
}
if (results.paraphrase) {
  const s = results.paraphrase.summary;
  lines.push(`**Paraphrase baseline (own words, strict token check)**: ${s.n_questions} questions, ${results.paraphrase.seconds} s`, "",
    "| Metric | Result |", "|---|---|",
    `| Answerable correct (answer contains the expected value) | ${s.answerable_correct.n}/${s.answerable_correct.of} (${pct(s.answerable_correct.n, s.answerable_correct.of)}) |`,
    `| Answerable incorrect | ${s.answerable_incorrect}/${s.n_answerable} |`,
    `| Answerable said not found | ${s.answerable_missed}/${s.n_answerable} |`,
    `| Trap accuracy | ${s.trap_accuracy.n}/${s.trap_accuracy.of} (${pct(s.trap_accuracy.n, s.trap_accuracy.of)}) |`,
    `| Answers passing the strict check (every number and word in source) | ${s.strict_check_pass.n}/${s.strict_check_pass.of_answered} (${pct(s.strict_check_pass.n, s.strict_check_pass.of_answered)}) |`,
    `| Correct answers that still fail the strict check | ${s.correct_but_failed_strict_check}/${s.answerable_correct.n} |`,
    `| Answers containing a number not in the source | ${s.answers_with_numbers_not_in_source}/${s.strict_check_pass.of_answered} |`,
    `| Errors | ${s.errors} |`,
    `| Latency per question, median / p90 / max | ${ms(s.latency)} ms |`, "");
}
lines.push(`Raw rows: \`${path.relative(ROOT, out)}\``);
console.log(lines.join("\n"));

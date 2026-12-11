// Quote verifier: only verbatim spans of the source pass.
import { test } from "node:test";
import assert from "node:assert/strict";
import { verifyQuote, containsExpected, unsupportedTokens, norm } from "../verify.js";

const src = "## Pricing\n- Tidepool Plus: **$2.99/month** or $19.99/year.\n- Considered a $4.99 lifetime unlock; dropped it.\nUses `WaterLogger.swift` — the “main” logger.";

test("accepts verbatim quotes, ignoring markdown, case and whitespace", () => {
  assert.equal(verifyQuote("Tidepool Plus: $2.99/month or $19.99/year.", src), null);
  assert.equal(verifyQuote("tidepool plus:   $2.99/MONTH", src), null);
  assert.equal(verifyQuote("Uses WaterLogger.swift - the \"main\" logger", src), null); // smart quotes, dash, backticks
});

test("rejects paraphrases, changed numbers and invented text", () => {
  assert.match(verifyQuote("Tidepool Plus costs $2.99 per month", src), /not found/);
  assert.match(verifyQuote("Tidepool Plus: $2.49/month", src), /not found/);
  assert.match(verifyQuote("Version 3.1.0 is on https://tidepool.app", src), /not found/);
});

test("rejects quotes too short to mean anything", () => {
  assert.match(verifyQuote("$2.99", src), /too short/);
  assert.match(verifyQuote("", src), /too short/);
});

test("rejects a quote stitched from two separate lines", () => {
  assert.match(verifyQuote("$19.99/year. Considered a $9.99 lifetime unlock", src), /not found/);
});

test("containsExpected matches any acceptable answer", () => {
  assert.equal(containsExpected("Tidepool Plus: $2.99/month or $19.99/year.", "$19.99/year"), true);
  assert.equal(containsExpected("Considered a $4.99 lifetime unlock", ["$19.99/year", "19.99"]), false);
});

test("unsupportedTokens flags numbers and words not in the source", () => {
  assert.deepEqual(unsupportedTokens("Tidepool Plus is $19.99/year", src), { numbers: [], words: [] });
  const u = unsupportedTokens("Tidepool Plus costs $24.99 annually", src);
  assert.deepEqual(u.numbers, ["24.99"]);
  assert.ok(u.words.includes("costs") && u.words.includes("annually"));
});

test("norm collapses markdown and whitespace", () => {
  assert.equal(norm("**Bold**  `code`\n> quote"), "bold code quote");
});

#!/usr/bin/env node
// Builds or refreshes the vault's semantic index using LM Studio's local embedding model.
// Incremental: only notes changed since the last run are re-embedded.
import fs from "node:fs";
import * as L from "./lib.js";

try { L.requireVault(); } catch (e) { console.error(`build-index: ${e.message}`); process.exit(1); }

const full = process.argv.includes("--full");
fs.mkdirSync(L.DATA_DIR, { recursive: true });

// One builder at a time: every client (Claude Code, Gemini CLI, LM Studio, OpenCode) shares this index.
const LOCK = L.INDEX_FILE + ".lock";
try { fs.mkdirSync(LOCK); }
catch {
  const age = Date.now() - fs.statSync(LOCK).mtimeMs;
  if (age < 15 * 60e3) { console.log("Another index build is running; skipping."); process.exit(0); }
  fs.rmSync(LOCK, { recursive: true, force: true }); fs.mkdirSync(LOCK); // stale lock from a crashed run
}
const release = () => { try { fs.rmSync(LOCK, { recursive: true, force: true }); } catch {} };
process.on("exit", release);
process.on("SIGINT", () => process.exit(130));
process.on("SIGTERM", () => process.exit(143));
const old = !full && fs.existsSync(L.INDEX_FILE) ? JSON.parse(fs.readFileSync(L.INDEX_FILE, "utf8")) : { files: {}, chunks: [] };

const files = L.walkNotes();
const keep = [], todo = [];
const live = new Set();
for (const abs of files) {
  const p = L.rel(abs), m = Math.floor(fs.statSync(abs).mtimeMs);
  live.add(p);
  if (old.files[p] === m) continue;
  todo.push([abs, p, m]);
}
const changed = new Set(todo.map((t) => t[1]));
for (const c of old.chunks) if (live.has(c.path) && !changed.has(c.path)) keep.push(c);

console.log(`${files.length} notes; ${todo.length} new or changed; ${old.chunks.length - keep.length} stale chunks dropped.`);
const files2 = Object.fromEntries(Object.entries(old.files).filter(([p]) => live.has(p) && !changed.has(p)));

const pending = [];
for (const [abs, p, m] of todo) {
  const text = fs.readFileSync(abs, "utf8");
  const title = p.replace(/\.md$/, "");
  for (const chunk of L.chunkNote(text)) pending.push({ path: p, text: `${title}\n${chunk}` });
  files2[p] = m;
}

const BATCH = 32;
const t0 = Date.now();
for (let i = 0; i < pending.length; i += BATCH) {
  const batch = pending.slice(i, i + BATCH);
  const vecs = await L.embed(batch.map((c) => c.text.slice(0, 6000)));
  batch.forEach((c, j) => keep.push({ path: c.path, text: c.text, v: Buffer.from(vecs[j].buffer).toString("base64") }));
  if ((i / BATCH) % 20 === 0) process.stdout.write(`  embedded ${Math.min(i + BATCH, pending.length)}/${pending.length}\r`);
}
const out = { built_at: new Date().toISOString(), model: L.EMBED_MODEL, files: files2, chunks: keep };
fs.writeFileSync(L.INDEX_FILE + ".tmp", JSON.stringify(out));
fs.renameSync(L.INDEX_FILE + ".tmp", L.INDEX_FILE);
console.log(`\nDone: ${keep.length} chunks from ${Object.keys(files2).length} notes in ${((Date.now() - t0) / 1000).toFixed(0)}s.`);

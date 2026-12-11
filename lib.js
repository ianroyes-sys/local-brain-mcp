// Shared helpers for the local brain tool server: vault access, embeddings, web.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import dns from "node:dns/promises";

const HERE = path.dirname(new URL(import.meta.url).pathname);

// ---------- config (all from env) ----------
export const VAULT = process.env.VAULT_DIR ? path.resolve(process.env.VAULT_DIR.replace(/^~(?=$|\/)/, os.homedir())) : null;
export const INBOX_DIR = process.env.INBOX_DIR || "10_Inbox";
export const LMSTUDIO = (process.env.LMSTUDIO_URL || "http://127.0.0.1:1234").replace(/\/+$/, "");
export const LMS_BIN = process.env.LMS_BIN || path.join(os.homedir(), ".lmstudio/bin/lms");
export const EMBED_MODEL = process.env.EMBED_MODEL || "text-embedding-nomic-embed-text-v1.5";
export const DATA_DIR = path.resolve(process.env.INDEX_DIR || path.join(HERE, "data"));
export const INDEX_FILE = path.join(DATA_DIR, "vault-index.json");
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

// Fail fast with a clear message when the vault isn't configured.
export function requireVault() {
  if (!VAULT) throw new Error("VAULT_DIR is not set. Point it at your Obsidian/markdown folder, e.g. VAULT_DIR=~/Notes.");
  if (!fs.existsSync(VAULT) || !fs.statSync(VAULT).isDirectory()) throw new Error(`VAULT_DIR does not exist or is not a folder: ${VAULT}`);
  return VAULT;
}

// Tavily key: env var first, then (macOS only) the Keychain item named by TAVILY_KEYCHAIN_SERVICE.
// Looked up lazily so nothing touches the Keychain unless a web search actually runs.
let tavilyKey;
async function getTavilyKey() {
  if (tavilyKey !== undefined) return tavilyKey;
  tavilyKey = process.env.TAVILY_API_KEY || "";
  if (!tavilyKey && process.platform === "darwin" && process.env.TAVILY_KEYCHAIN !== "0") {
    try {
      const { execFileSync } = await import("node:child_process");
      const service = process.env.TAVILY_KEYCHAIN_SERVICE || "tavily-api-key";
      tavilyKey = execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-w"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    } catch { tavilyKey = ""; }
  }
  return tavilyKey;
}

// Folders the model never reads: app internals, plugin data, version control.
const SKIP_DIRS = new Set([".obsidian", ".smart-env", ".git", ".trash", ".claude", "node_modules", ".DS_Store"]);

export function clip(text, max) {
  return text.length > max ? text.slice(0, max) + `\n…[truncated, ${text.length - max} more chars]` : text;
}

// Resolve a vault-relative path and refuse anything outside the vault or inside hidden/internal folders.
export function safeVaultPath(rel = "", root = requireVault()) {
  const abs = path.resolve(root, String(rel).replace(/^\/+/, ""));
  if (abs !== root && !abs.startsWith(root + path.sep)) throw new Error("Path is outside the vault.");
  const parts = path.relative(root, abs).split(path.sep).filter(Boolean);
  if (parts.some((p) => SKIP_DIRS.has(p) || p.startsWith("."))) throw new Error("That folder is off limits.");
  // A symlink inside the vault must not lead outside it.
  if (fs.existsSync(abs)) {
    const real = fs.realpathSync(abs), realRoot = fs.realpathSync(root);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new Error("Path is outside the vault.");
  }
  return abs;
}

export function walkNotes(dir = requireVault(), out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name) || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkNotes(p, out);
    else if (e.name.endsWith(".md")) out.push(p);
  }
  return out;
}

export const rel = (abs) => path.relative(requireVault(), abs);

// Create a NEW note in the inbox folder. Never edits or overwrites: the wx flag fails if the file exists.
export function saveInboxNote(title, content) {
  const inbox = safeVaultPath(INBOX_DIR);
  const safe = String(title).replace(/[\\/:*?"<>|#^[\]]/g, "-").replace(/\s+/g, " ").replace(/^\.+/, "").trim() || "Untitled";
  fs.mkdirSync(inbox, { recursive: true });
  const fm = `---\nsource: local-brain-mcp\ncreated: ${new Date().toISOString()}\nstatus: inbox\n---\n\n`;
  for (let n = 1; n < 1000; n++) {
    const file = path.join(inbox, n === 1 ? `${safe}.md` : `${safe} ${n}.md`);
    try { fs.writeFileSync(file, fm + content, { flag: "wx" }); return `Saved to ${rel(file)}`; }
    catch (e) { if (e.code !== "EEXIST") throw e; }
  }
  throw new Error("Too many notes with that title.");
}

// Keyword search in plain JS (no ripgrep dependency). Exact phrase first, then ranks by word coverage.
export async function keywordSearch(query, folder = "", limit = 15) {
  const root = safeVaultPath(folder);
  const phrase = query.toLowerCase().trim();
  const terms = [...new Set(phrase.split(/\s+/).filter((t) => t.length > 1))];
  const hits = [];
  for (const f of walkNotes(root)) {
    const text = fs.readFileSync(f, "utf8");
    const low = text.toLowerCase();
    const name = rel(f).toLowerCase();
    const covered = terms.filter((t) => low.includes(t) || name.includes(t)).length;
    if (!covered) continue;
    const exact = low.includes(phrase) || name.includes(phrase);
    let count = 0; for (const t of terms) count += low.split(t).length - 1;
    const score = (exact ? 1000 : 0) + (name.includes(phrase) ? 500 : 0) + covered * 100 + Math.min(count, 50);
    hits.push({ f, text, score, covered });
  }
  hits.sort((a, b) => b.score - a.score);
  return hits.slice(0, limit).map(({ f, text, covered }) => {
    const lines = [];
    text.split("\n").forEach((ln, i) => {
      if (lines.length < 3 && terms.some((t) => ln.toLowerCase().includes(t))) lines.push(`L${i + 1}: ${ln.trim().slice(0, 220)}`);
    });
    return { path: rel(f), matched_words: `${covered}/${terms.length}`, lines };
  });
}

// ---------- embeddings ----------
// Start LM Studio's local server if it's down (any model or tool may call this first).
async function ensureLmStudio() {
  try { await fetch(`${LMSTUDIO}/v1/models`, { signal: AbortSignal.timeout(2000) }); return; } catch {}
  const { execFileSync } = await import("node:child_process");
  try { execFileSync(LMS_BIN, ["server", "start"], { stdio: "ignore", timeout: 60000 }); } catch {}
}

export async function embed(texts, kind = "document") {
  await ensureLmStudio();
  const prefix = kind === "query" ? "search_query: " : "search_document: ";
  const res = await fetch(`${LMSTUDIO}/v1/embeddings`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: EMBED_MODEL, input: texts.map((t) => prefix + t) }),
  });
  if (!res.ok) throw new Error(`Embedding request failed (${res.status}). Is the LM Studio server running with ${EMBED_MODEL} available?`);
  const j = await res.json();
  return j.data.map((d) => normalize(d.embedding));
}

function normalize(v) {
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
  return Float32Array.from(v, (x) => x / n);
}

export function chunkNote(text, size = 1400, overlap = 200) {
  const body = text.replace(/^---\n[\s\S]*?\n---\n/, ""); // drop frontmatter
  const chunks = [];
  const paras = body.split(/\n(?=#{1,4} )|\n{2,}/);
  let cur = "";
  for (const p of paras) {
    if ((cur + "\n\n" + p).length > size && cur) { chunks.push(cur.trim()); cur = cur.slice(-overlap) + "\n\n" + p; }
    else cur = cur ? cur + "\n\n" + p : p;
    while (cur.length > size * 1.5) { chunks.push(cur.slice(0, size)); cur = cur.slice(size - overlap); }
  }
  if (cur.trim().length > 40) chunks.push(cur.trim());
  return chunks;
}

let cachedIndex = null, cachedMtime = 0;
export function loadIndex() {
  if (!fs.existsSync(INDEX_FILE)) return null;
  const m = fs.statSync(INDEX_FILE).mtimeMs;
  if (cachedIndex && m === cachedMtime) return cachedIndex;
  const raw = JSON.parse(fs.readFileSync(INDEX_FILE, "utf8"));
  for (const c of raw.chunks) c.vec = new Float32Array(Buffer.from(c.v, "base64").buffer.slice(0));
  cachedIndex = raw; cachedMtime = m;
  return raw;
}

// Keep the shared index fresh without anyone running a command: refresh if older than 30 min.
async function refreshIndexIfStale() {
  if (fs.existsSync(INDEX_FILE) && Date.now() - fs.statSync(INDEX_FILE).mtimeMs < 30 * 60e3) return;
  const { execFile } = await import("node:child_process");
  await new Promise((resolve) => execFile(process.execPath, [path.join(HERE, "build-index.js")],
    { timeout: 10 * 60e3 }, () => resolve()));
}

export async function semanticSearch(query, limit = 8) {
  await refreshIndexIfStale();
  const idx = loadIndex();
  if (!idx) throw new Error("No semantic index yet. Run: npm run index");
  const [q] = await embed([query], "query");
  const scored = idx.chunks.map((c) => { let s = 0; for (let i = 0; i < q.length; i++) s += q[i] * c.vec[i]; return [s, c]; });
  scored.sort((a, b) => b[0] - a[0]);
  const seen = new Set(), out = [];
  for (const [s, c] of scored) {
    if (seen.has(c.path)) continue; // one best chunk per note
    seen.add(c.path);
    out.push({ path: c.path, score: +s.toFixed(3), excerpt: c.text.slice(0, 500) });
    if (out.length >= limit) break;
  }
  return { indexed_at: idx.built_at, results: out };
}

// ---------- network safety ----------
// True for loopback, private, link-local, CGNAT, unspecified, multicast and IPv4-mapped/ULA IPv6 addresses.
export function isPrivateAddress(ip) {
  let a = String(ip).replace(/^\[|\]$/g, "").toLowerCase();
  const mapped = a.match(/^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/);
  if (mapped) a = mapped[1] || [parseInt(mapped[2], 16) >> 8, parseInt(mapped[2], 16) & 255, parseInt(mapped[3], 16) >> 8, parseInt(mapped[3], 16) & 255].join(".");
  if (net.isIPv4(a)) {
    const [x, y] = a.split(".").map(Number);
    return x === 0 || x === 10 || x === 127 || x >= 224 || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31)
      || (x === 192 && y === 168) || (x === 100 && y >= 64 && y <= 127) || (x === 198 && (y === 18 || y === 19));
  }
  if (net.isIPv6(a)) return a === "::" || a === "::1" || /^f[cd]/.test(a) || /^fe[89ab]/.test(a) || a.startsWith("ff");
  return false;
}

// Throws unless the URL is http(s) and its host (and every address it resolves to) is public.
export async function assertPublicUrl(url, lookup = (h) => dns.lookup(h, { all: true })) {
  let u;
  try { u = new URL(url); } catch { throw new Error("Invalid URL."); }
  if (!/^https?:$/.test(u.protocol)) throw new Error("Only http(s) URLs are allowed.");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("Local network addresses are blocked.");
  if (net.isIP(host)) { if (isPrivateAddress(host)) throw new Error("Local network addresses are blocked."); return u; }
  let addrs;
  try { addrs = await lookup(host); } catch { throw new Error(`Could not resolve ${host}.`); }
  if (!addrs.length || addrs.some((r) => isPrivateAddress(r.address))) throw new Error("Local network addresses are blocked.");
  return u;
}

// ---------- web ----------
const STOP = new Set("the and for with what how why who are was were is its it this that from into about your you can does did has have had will new latest best of in on to a an or by at be do vs".split(" "));
const searchCache = new Map();

// Drop results that share too few of the query's key words (search engines serve junk to scrapers).
function relevant(query, results) {
  const words = [...new Set(query.toLowerCase().split(/[^a-z0-9.+#-]+/).filter((w) => w.length > 2 && !STOP.has(w)))];
  if (!words.length) return results;
  const need = Math.max(1, Math.ceil(words.length * 0.5));
  return results.filter((r) => {
    const hay = `${r.title} ${r.snippet} ${r.url}`.toLowerCase();
    return words.filter((w) => hay.includes(w)).length >= need;
  });
}

export async function webSearch(query, limit = 8) {
  const key = `${query}|${limit}`, hit = searchCache.get(key);
  if (hit && Date.now() - hit.t < 15 * 60e3) return hit.r;
  const errors = [];
  const engines = [...((await getTavilyKey()) ? [tavilySearch] : []), ddgSearch, officialFreeSearch, bingSearch];
  for (const engine of engines) {
    try {
      const raw = await engine(query, limit + 4);
      const r = relevant(query, raw).slice(0, limit);
      if (r.length) { searchCache.set(key, { t: Date.now(), r }); return r; }
      errors.push(`${engine.name}: ${raw.length ? "only off-topic results" : "no results"}`);
    } catch (e) { errors.push(`${engine.name}: ${e.message}`); }
  }
  throw new Error("Web search found nothing relevant (" + errors.join("; ") + "). Without a TAVILY_API_KEY, full web search is limited. Try web_fetch on an official site you already know (e.g. a docs or changelog URL), or tell the user the search failed.");
}

// Optional: a free Tavily key (tavily.com) makes search reliable.
async function tavilySearch(query, limit) {
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${await getTavilyKey()}` },
    body: JSON.stringify({ query, max_results: Math.min(limit, 20), search_depth: "basic" }), signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`status ${res.status}`);
  const j = await res.json();
  return (j.results || []).map((r) => ({ title: r.title, url: r.url, snippet: (r.content || "").slice(0, 300) }));
}

// Official free APIs (no key): DuckDuckGo Instant Answers + Wikipedia search. Good for entities and facts, not news.
async function officialFreeSearch(query, limit) {
  const out = [];
  try {
    const ia = await (await fetch(`https://api.duckduckgo.com/?q=${encodeURIComponent(query)}&format=json&no_html=1&skip_disambig=1`, { signal: AbortSignal.timeout(10000) })).json();
    if (ia.AbstractURL && ia.AbstractText) out.push({ title: ia.Heading || query, url: ia.AbstractURL, snippet: ia.AbstractText.slice(0, 300) });
    for (const t of (ia.Results || [])) if (t.FirstURL) out.push({ title: t.Text?.slice(0, 80) || t.FirstURL, url: t.FirstURL, snippet: t.Text || "" });
  } catch {}
  try {
    const w = await (await fetch(`https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=${limit}&srsearch=${encodeURIComponent(query)}`, { headers: { "user-agent": "local-brain-mcp/1.0 (local assistant)" }, signal: AbortSignal.timeout(10000) })).json();
    for (const r of w.query?.search || []) out.push({ title: `${r.title} (Wikipedia)`, url: `https://en.wikipedia.org/wiki/${encodeURIComponent(r.title.replace(/ /g, "_"))}`, snippet: r.snippet.replace(/<[^>]+>/g, "").slice(0, 300) });
  } catch {}
  return out.slice(0, limit);
}

async function bingSearch(query, limit) {
  const res = await fetch(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en&count=${Math.min(limit + 4, 30)}`, { headers: { "user-agent": UA, "accept-language": "en-US,en" }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`status ${res.status}`);
  const { parseHTML } = await import("linkedom");
  const { document } = parseHTML(await res.text());
  const out = [];
  for (const li of document.querySelectorAll("li.b_algo")) {
    const a = li.querySelector("h2 a"); if (!a) continue;
    let url = a.getAttribute("href") || "";
    const u = url.match(/[?&]u=a1([^&]+)/); // Bing click-tracking links carry the target in base64
    if (u) { try { url = Buffer.from(u[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"); } catch {} }
    if (!/^https?:/.test(url)) continue;
    const snip = li.querySelector(".b_caption p, .b_lineclamp2, .b_lineclamp3, .b_lineclamp4, p");
    out.push({ title: a.textContent.trim(), url, snippet: (snip?.textContent || "").trim().slice(0, 300) });
    if (out.length >= limit) break;
  }
  return out;
}

async function ddgSearch(query, limit) {
  const res = await fetch("https://html.duckduckgo.com/html/", {
    method: "POST",
    headers: { "user-agent": UA, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ q: query, kl: "us-en" }), signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`status ${res.status}`);
  const html = await res.text();
  if (/anomaly-modal|captcha/i.test(html)) throw new Error("rate-limited");
  const { parseHTML } = await import("linkedom");
  const { document } = parseHTML(html);
  const out = [];
  for (const r of document.querySelectorAll(".result")) {
    const a = r.querySelector("a.result__a");
    if (!a || r.classList.contains("result--ad")) continue;
    let url = a.getAttribute("href") || "";
    const u = url.match(/[?&]uddg=([^&]+)/);
    if (u) url = decodeURIComponent(u[1]);
    if (url.startsWith("//")) url = "https:" + url;
    out.push({ title: a.textContent.trim(), url, snippet: r.querySelector(".result__snippet")?.textContent.trim() || "" });
    if (out.length >= limit) break;
  }
  return out;
}

// Fetch a public page as markdown. Redirects are followed by hand so every hop is checked for private addresses.
export async function fetchPage(url, maxChars = 12000) {
  let current = url, res;
  for (let hop = 0; ; hop++) {
    await assertPublicUrl(current);
    res = await fetch(current, { headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain,application/json" }, redirect: "manual", signal: AbortSignal.timeout(20000) });
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      if (hop >= 5) throw new Error("Too many redirects.");
      current = new URL(res.headers.get("location"), current).toString();
      continue;
    }
    break;
  }
  if (!res.ok) throw new Error(`Fetch failed (${res.status}).`);
  const type = res.headers.get("content-type") || "";
  const body = await res.text();
  if (!type.includes("html")) return { url: current, title: "", content: clip(body, maxChars) };
  const { parseHTML } = await import("linkedom");
  const { Readability } = await import("@mozilla/readability");
  const TurndownService = (await import("turndown")).default;
  const { document } = parseHTML(body);
  const article = new Readability(document).parse();
  const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
  td.remove(["script", "style", "noscript", "iframe"]);
  const md = article?.content ? td.turndown(article.content) : document.body?.textContent || "";
  return { url: current, title: article?.title || document.title || "", content: clip(md.replace(/\n{3,}/g, "\n\n"), maxChars) };
}

export async function youtubeTranscript(input, lang = "en") {
  const id = (input.match(/(?:v=|youtu\.be\/|shorts\/|embed\/)([\w-]{11})/) || [])[1] || (/^[\w-]{11}$/.test(input) ? input : null);
  if (!id) throw new Error("Couldn't find a YouTube video ID in that input.");
  // Ask YouTube's player API (Android client) for caption tracks.
  const pr = await fetch("https://www.youtube.com/youtubei/v1/player?prettyPrint=false", {
    method: "POST", headers: { "content-type": "application/json", "user-agent": "com.google.android.youtube/20.10.38 (Linux; U; Android 14)" },
    body: JSON.stringify({ context: { client: { clientName: "ANDROID", clientVersion: "20.10.38", androidSdkVersion: 34, hl: "en" } }, videoId: id }),
  });
  const player = await pr.json();
  const title = player?.videoDetails?.title || "";
  const tracks = player?.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
  if (!tracks.length) throw new Error(`No captions available for this video (${player?.playabilityStatus?.status || "unknown status"}).`);
  const track = tracks.find((t) => t.languageCode === lang && t.kind !== "asr") || tracks.find((t) => t.languageCode === lang) || tracks[0];
  const xml = await (await fetch(track.baseUrl.replace(/&fmt=[^&]+/, ""), { headers: { "user-agent": UA } })).text();
  const decode = (s) => s.replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(n));
  const lines = [];
  for (const m of xml.matchAll(/<(?:text|p) [^>]*?(?:start|t)="([\d.]+)"[^>]*>([\s\S]*?)<\/(?:text|p)>/g)) {
    const t = m[0].includes(' t="') ? +m[1] / 1000 : +m[1];
    const txt = decode(m[2]).trim();
    if (txt) lines.push(`[${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}] ${txt}`);
  }
  return { video_id: id, title, language: track.languageCode, auto_generated: track.kind === "asr", transcript: lines.join("\n") };
}

export async function githubSearch(query, kind = "repositories", limit = 8) {
  const headers = { "user-agent": "local-brain-mcp", accept: "application/vnd.github+json" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const url = `https://api.github.com/search/${kind}?q=${encodeURIComponent(query)}&per_page=${limit}${kind === "repositories" ? "&sort=stars" : ""}`;
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`GitHub search failed (${res.status}): ${(await res.text()).slice(0, 200)}`);
  const j = await res.json();
  if (kind === "repositories") return j.items.map((r) => ({ repo: r.full_name, stars: r.stargazers_count, updated: r.pushed_at?.slice(0, 10), description: r.description, url: r.html_url }));
  return j.items.map((i) => ({ title: i.title, state: i.state, url: i.html_url, repo: i.repository_url?.split("/repos/")[1] }));
}

export async function githubReadme(repo) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error("Use the form owner/name.");
  const headers = { "user-agent": "local-brain-mcp", accept: "application/vnd.github.raw" };
  if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${repo}/readme`, { headers });
  if (!res.ok) throw new Error(`Couldn't read that README (${res.status}).`);
  return clip(await res.text(), 15000);
}

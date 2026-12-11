#!/usr/bin/env node
// Lightweight agent: a local LM Studio model + local-brain tools, with a short prompt so a small model stays accurate.
// Usage: node ask.js "question"     one-shot
//        node ask.js                interactive chat (type 'exit' to quit)
import readline from "node:readline/promises";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const API = process.env.LMSTUDIO_URL || "http://127.0.0.1:1234";
const MODEL = process.env.AI_MODEL || "openai/gpt-oss-20b";
const MAX_STEPS = 8;
const dim = (s) => `\x1b[2m${s}\x1b[0m`;

const today = new Date().toLocaleDateString("en-US", { weekday: "long", year: "numeric", month: "long", day: "numeric" });
const SYSTEM = `You are the user's private assistant, running locally. Today is ${today}.
You can search the user's markdown notes vault (their projects, plans and notes) and the web.
- Questions about the user's projects, plans or notes: search the vault first (vault_search for names, vault_semantic_search for topics), then vault_read the best 1-3 notes.
- Questions about the outside world or anything recent: web_search once, then web_fetch the most official result. At most 3 searches before reading a page. Use the current year in queries.
- YouTube links: youtube_transcript. Software/repos: github_search then github_readme.
- If a tool errors or finds nothing, say so plainly. Never invent facts, versions, dates or numbers.
- To save something for the user, use vault_save_note (goes to their inbox). Never claim to send, post or buy anything.
Answer concisely and end with a "Sources:" line listing the note paths or URLs you actually read.`;

const client = new Client({ name: "ask", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [new URL("./server.js", import.meta.url).pathname], env: { ...process.env } }));
const tools = (await client.listTools()).tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));

const WEB_TOOLS = new Set(["web_search", "web_fetch", "youtube_transcript", "github_search", "github_readme"]);

// Flag answers that rest on no successful lookup, so a confident guess can't pass as fact.
function guard(answer, stats) {
  const notes = [];
  if (stats.webTried && !stats.grounded) notes.push("Every web lookup failed this time, so this answer comes from the model's memory and may be wrong or out of date.");
  // Any URL the model cites must have appeared in a tool result; otherwise it may be invented.
  const cited = [...new Set((answer.match(/https?:\/\/[^\s)\]>"'`,]+/g) || []).map((u) => u.replace(/[.;:]+$/, "")))];
  const unseen = cited.filter((u) => !stats.seen.includes(u.replace(/\/$/, "")));
  if (unseen.length) notes.push(`These links did not come from any page or search result I actually saw, so they may be invented: ${unseen.join(", ")}`);
  return notes.length ? notes.map((n) => `WARNING: ${n}`).join("\n") + `\n\n${answer}` : answer;
}

async function turn(messages) {
  const stats = { webTried: false, grounded: false, seen: "" };
  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await fetch(`${API}/v1/chat/completions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, messages, tools, temperature: 0.5, top_p: 0.95, max_tokens: 2500 }),
    });
    const j = await res.json();
    if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
    const msg = j.choices[0].message;
    messages.push({ role: "assistant", content: msg.content || "", ...(msg.tool_calls?.length ? { tool_calls: msg.tool_calls } : {}) });
    if (!msg.tool_calls?.length) return guard(msg.content?.trim() || "(no answer)", stats);
    for (const tc of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse(tc.function.arguments || "{}"); } catch {}
      process.stderr.write(dim(`  → ${tc.function.name} ${JSON.stringify(args).slice(0, 120)}\n`));
      let out;
      let failed = false;
      try { const r = await client.callTool({ name: tc.function.name, arguments: args }); out = r.content.map((c) => c.text).join("\n"); failed = !!r.isError; }
      catch (e) { out = `Error: ${e.message}`; failed = true; }
      if (WEB_TOOLS.has(tc.function.name)) stats.webTried = true;
      if (!failed) stats.seen += "\n" + out + "\n" + JSON.stringify(args);
      // Only reading a page/transcript/README, or a search that returned results, counts as grounding.
      if (!failed && ["web_fetch", "youtube_transcript", "github_readme", "web_search"].includes(tc.function.name) && out.trim() !== "[]") stats.grounded = true;
      messages.push({ role: "tool", tool_call_id: tc.id, content: out.slice(0, 9000) });
    }
  }
  messages.push({ role: "user", content: "Stop using tools now and answer with what you have, noting any gaps." });
  const res = await fetch(`${API}/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: MODEL, messages, temperature: 0.5, max_tokens: 2000 }) });
  return guard((await res.json()).choices[0].message.content, stats);
}

const messages = [{ role: "system", content: SYSTEM }];
const question = process.argv.slice(2).join(" ").trim();
try {
  if (question) {
    messages.push({ role: "user", content: question });
    console.log(await turn(messages));
  } else {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    console.log(dim(`Local assistant (${MODEL} + vault + web). Type 'exit' to quit, 'new' to start over.`));
    for (;;) {
      const q = (await rl.question("\n› ")).trim();
      if (!q) continue;
      if (q === "exit" || q === "quit") break;
      if (q === "new") { messages.splice(1); console.log(dim("Started a new conversation.")); continue; }
      messages.push({ role: "user", content: q });
      try { console.log("\n" + (await turn(messages))); } catch (e) { console.log(`Error: ${e.message}`); }
      if (JSON.stringify(messages).length > 90000) { messages.splice(1, messages.length - 7); console.log(dim("(trimmed older turns to stay within memory)")); }
    }
    rl.close();
  }
} finally { await client.close(); }

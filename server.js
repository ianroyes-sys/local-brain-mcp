#!/usr/bin/env node
// local-brain-mcp: an MCP (stdio) tool server that gives any model one shared tool layer over a markdown vault and the web.
// Least privilege: reads the vault (minus hidden/internal folders), writes only NEW notes into the inbox folder, never sends anything.
import fs from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as L from "./lib.js";

try { L.requireVault(); } catch (e) { console.error(`local-brain-mcp: ${e.message}`); process.exit(1); }

const server = new McpServer({ name: "local-brain", version: "1.0.0" });

const ok = (data) => ({ content: [{ type: "text", text: typeof data === "string" ? data : JSON.stringify(data, null, 1) }] });
const wrap = (fn) => async (args) => {
  try { return ok(await fn(args)); }
  catch (e) { return { isError: true, content: [{ type: "text", text: `Error: ${e.message}` }] }; }
};

server.registerTool("vault_search", {
  description: "Keyword search across the user's markdown/Obsidian vault. Use for names, exact terms, project names. Returns note paths with matching lines.",
  inputSchema: { query: z.string().describe("Words or phrase to find"), folder: z.string().optional().describe("Optional vault subfolder, e.g. 'Projects'"), limit: z.number().int().min(1).max(40).optional() },
}, wrap(({ query, folder, limit }) => L.keywordSearch(query, folder || "", limit || 15)));

server.registerTool("vault_semantic_search", {
  description: "Meaning-based search of the vault (local embeddings). Use when the exact words are unknown (e.g. 'notes about pricing my apps'). Returns the best-matching notes with excerpts.",
  inputSchema: { query: z.string(), limit: z.number().int().min(1).max(20).optional() },
}, wrap(({ query, limit }) => L.semanticSearch(query, limit || 8)));

server.registerTool("vault_read", {
  description: "Read one note from the vault by its relative path (as returned by the search tools).",
  inputSchema: { path: z.string(), max_chars: z.number().int().min(500).max(60000).optional() },
}, wrap(({ path: p, max_chars }) => {
  const abs = L.safeVaultPath(p);
  return L.clip(fs.readFileSync(abs, "utf8"), max_chars || 8000);
}));

server.registerTool("vault_list", {
  description: "List the notes and subfolders in a vault folder. Start with '' for the top level.",
  inputSchema: { folder: z.string().optional() },
}, wrap(({ folder }) => {
  const abs = L.safeVaultPath(folder || "");
  return fs.readdirSync(abs, { withFileTypes: true })
    .filter((e) => !e.name.startsWith("."))
    .map((e) => (e.isDirectory() ? e.name + "/" : e.name)).sort();
}));

server.registerTool("vault_recent", {
  description: "List notes changed in the last N days, newest first.",
  inputSchema: { days: z.number().int().min(1).max(90).optional(), limit: z.number().int().min(1).max(50).optional() },
}, wrap(({ days, limit }) => {
  const since = Date.now() - (days || 7) * 864e5;
  return L.walkNotes().map((f) => [f, fs.statSync(f).mtimeMs]).filter(([, m]) => m >= since)
    .sort((a, b) => b[1] - a[1]).slice(0, limit || 20)
    .map(([f, m]) => ({ path: L.rel(f), modified: new Date(m).toISOString().slice(0, 16) }));
}));

server.registerTool("vault_save_note", {
  description: `Save a NEW note into the vault inbox (${L.INBOX_DIR}/) for the user to review. Cannot edit or overwrite existing notes and cannot write anywhere else.`,
  inputSchema: { title: z.string().max(120), content: z.string().max(100000) },
}, wrap(({ title, content }) => L.saveInboxNote(title, content)));

server.registerTool("web_search", {
  description: "Search the web (Tavily when a key is configured, otherwise free fallbacks). Returns titles, URLs and snippets. Follow up with web_fetch to read a result.",
  inputSchema: { query: z.string(), limit: z.number().int().min(1).max(15).optional() },
}, wrap(({ query, limit }) => L.webSearch(query, limit || 8)));

server.registerTool("web_fetch", {
  description: "Read a public web page and return its main content as markdown. Local and private network addresses are refused.",
  inputSchema: { url: z.string().url(), max_chars: z.number().int().min(1000).max(40000).optional() },
}, wrap(({ url, max_chars }) => L.fetchPage(url, max_chars || 12000)));

server.registerTool("youtube_transcript", {
  description: "Get the transcript (captions) of a YouTube video with timestamps, from a URL or video ID.",
  inputSchema: { video: z.string().describe("YouTube URL or 11-character video ID"), max_chars: z.number().int().min(1000).max(60000).optional() },
}, wrap(async ({ video, max_chars }) => {
  const t = await L.youtubeTranscript(video);
  t.transcript = L.clip(t.transcript, max_chars || 25000);
  return t;
}));

server.registerTool("github_search", {
  description: "Search GitHub repositories (sorted by stars) or issues. Use github_readme to read a repo.",
  inputSchema: { query: z.string(), kind: z.enum(["repositories", "issues"]).optional(), limit: z.number().int().min(1).max(20).optional() },
}, wrap(({ query, kind, limit }) => L.githubSearch(query, kind || "repositories", limit || 8)));

server.registerTool("github_readme", {
  description: "Read the README of a GitHub repository, given as owner/name.",
  inputSchema: { repo: z.string() },
}, wrap(({ repo }) => L.githubReadme(repo)));

await server.connect(new StdioServerTransport());

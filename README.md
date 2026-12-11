# local-brain-mcp

A stdio MCP server that gives any model (Claude Code, Gemini CLI, LM Studio, OpenCode) the same least-privilege tools over a markdown/Obsidian vault and the web. It also includes `loc`, a CLI that lets small local models answer questions only with verbatim quotes, which code then checks against the source.

## Why

When several assistants work from the same notes, each one tends to get its own retrieval glue, its own web scraper and its own idea of what it may write. This repo puts one tool layer behind all of them, with the same rules everywhere. It reads the vault, writes only new notes into an inbox folder, and refuses local network addresses.

The second part comes from testing small local models (gpt-oss-20b, a Gemma 12B build) as cheap helpers. When they answered in their own words, they got facts wrong and made things up, including a version number and a GitHub URL that did not exist. `loc` removes that failure mode by construction: the model may only return an exact span of the document, and a string check rejects anything that is not in the file. The benchmark below measures how well that works and what it costs in recall.

## Features

- **Vault tools:** `vault_search` (keyword, ranked by phrase and word coverage), `vault_semantic_search` (local `nomic-embed-text-v1.5` embeddings through LM Studio), `vault_read`, `vault_list`, `vault_recent`.
- **One write tool:** `vault_save_note` creates a new note in the inbox folder (default `10_Inbox/`). It cannot edit, overwrite or delete.
- **Web tools:** `web_search` (Tavily when a key is set, otherwise DuckDuckGo HTML, DuckDuckGo Instant Answers + Wikipedia, then Bing, with off-topic results filtered out), `web_fetch` (Readability + Turndown to markdown), `youtube_transcript`, `github_search`, `github_readme`.
- **Incremental semantic index** (`build-index.js`): only changed notes are re-embedded. A lock directory stops two clients from building at once, and the index refreshes itself when it is older than 30 minutes.
- **`loc`** (`loc.js`): `extract`, `classify` and `summarize` modes that return verified verbatim quotes only.
- **`ask.js`**: a small agent loop for local models with a short system prompt. It warns when every web lookup failed and lists cited links that never appeared in a tool result.

## How it works

```mermaid
flowchart LR
  subgraph Clients
    CC[Claude Code]
    GC[Gemini CLI]
    LS[LM Studio chat]
    OC[OpenCode]
    AJ[ask.js]
  end
  CC & GC & LS & OC & AJ -- stdio MCP --> S[server.js]
  S --> L[lib.js]
  L -- read only, path-checked --> V[(Vault: markdown files)]
  L -- create-only, wx flag --> I[(VAULT/10_Inbox)]
  L -- embeddings --> E[LM Studio /v1/embeddings]
  L --> X[(data/vault-index.json)]
  L -- public addresses only --> W[Web: Tavily / DDG / Wikipedia / Bing, pages, YouTube, GitHub]

  Q[loc.js] -- one question per call, JSON schema --> M[LM Studio chat model]
  M -- quote --> VQ{verify.js: quote is a substring of the file?}
  VQ -- yes --> OK[verified]
  VQ -- no --> NO[unverified: dropped]
```

`lmstudio.js` handles the LM Studio side for `loc` and the benchmark. It starts the server if needed, unloads every other chat model (embedding models stay), and loads the requested one with a 32K context, one parallel slot and a 10-minute idle TTL. Keeping a single chat model in memory is what keeps a 24 GB machine responsive.

## Quick start

Requirements: Node 20+, [LM Studio](https://lmstudio.ai) with its `lms` CLI for semantic search and `loc` (the keyword, read and web tools work without it).

```bash
git clone https://github.com/ianroyes-sys/local-brain-mcp
cd local-brain-mcp
npm install
npm test                                   # security helpers + quote verifier, no model needed

export VAULT_DIR=~/Notes                   # required: your Obsidian or markdown folder
lms ls | grep nomic                        # nomic-embed-text-v1.5 ships with LM Studio; semantic search uses it
npm run index                              # build data/vault-index.json
```

Ask a local model something through the tools:

```bash
lms get openai/gpt-oss-20b
AI_MODEL=openai/gpt-oss-20b node ask.js "what did I decide about pricing?"
```

Verified-quote extraction:

```bash
node loc.js extract -q "What is the rollback command?" -q "Who is on call?" eval/fixtures/ferry-deploy.md
```

Configuration lives in environment variables; see `.env.example`. `VAULT_DIR` is the only required one. `INBOX_DIR` (default `10_Inbox`), `LMSTUDIO_URL` (default `http://127.0.0.1:1234`), `LMS_BIN`, `EMBED_MODEL`, `INDEX_DIR`, `TAVILY_API_KEY`, `GITHUB_TOKEN` and `AI_MODEL` are optional. On macOS, if `TAVILY_API_KEY` is unset, the server tries the Keychain item `tavily-api-key` (set `TAVILY_KEYCHAIN=0` to skip that).

## MCP client configuration

Use absolute paths. The server exits with a clear error if `VAULT_DIR` is missing.

**Claude Code**

```bash
claude mcp add local-brain --scope user -e VAULT_DIR=/absolute/path/to/vault -- node /absolute/path/to/local-brain-mcp/server.js
```

**Gemini CLI** (`~/.gemini/settings.json`) and **LM Studio** (`~/.lmstudio/mcp.json`, or Program > Install > Edit mcp.json) use the same shape:

```json
{
  "mcpServers": {
    "local-brain": {
      "command": "node",
      "args": ["/absolute/path/to/local-brain-mcp/server.js"],
      "env": { "VAULT_DIR": "/absolute/path/to/vault" }
    }
  }
}
```

LM Studio asks before each tool call unless you allow it.

**OpenCode** (`opencode.json`):

```json
{
  "mcp": {
    "local-brain": {
      "type": "local",
      "command": ["node", "/absolute/path/to/local-brain-mcp/server.js"],
      "environment": { "VAULT_DIR": "/absolute/path/to/vault" },
      "enabled": true
    }
  }
}
```

## Safety design

The server is meant to be handed to models you do not fully trust, so the limits are in code, not in the prompt.

- **Path traversal is blocked.** Every vault path goes through `safeVaultPath`. It resolves against `VAULT_DIR` and rejects anything that ends up outside it, including through `..` and through symlinks that point outside the vault (checked with `realpath`).
- **Hidden and internal folders are blocked.** Any path segment starting with `.` (`.obsidian`, `.git`, `.trash`, `.env`, and so on) is refused for reads, and skipped when walking and indexing.
- **Writes are inbox-only and create-only.** `vault_save_note` sanitizes the title (no slashes or leading dots) and writes with Node's `wx` flag, so the call fails instead of overwriting if the file exists; the server then tries `Title 2.md`, `Title 3.md`. No tool edits, moves or deletes.
- **Private network addresses are blocked for `web_fetch`.** The URL must be http(s). The host is rejected if it is `localhost`, `*.local` or `*.internal`, or if it is or resolves to a loopback, RFC 1918, link-local (including the `169.254.169.254` cloud metadata address), CGNAT, unspecified, multicast, IPv6 ULA/link-local or IPv4-mapped IPv6 address. Redirects are followed by hand, and every hop is checked again.
- **Nothing sends.** There is no tool that posts, emails, buys or submits.
- **`loc` refuses secrets-looking files** (`.env*`, `*.pem`, `*.key`, `credentials*`, `*secret*`) and caps input at 24,000 characters.

`test/security.test.js` covers the path, inbox and address checks; `test/verify.test.js` covers the quote verifier.

## Benchmark

The benchmark measures whether `loc extract` returns correct, checkable quotes, and compares it with letting the same model answer in its own words.

**Data.** `eval/fixtures/` holds 18 invented project notes (apps, an API, a newsletter, a grant, a backup script, and so on) with prices, code paths, statuses and dates. Each note also has distractor lines, such as an old price, a competitor's price, a staging limit or a deprecated command. `eval/questions.json` has 72 questions: 49 answerable and 23 traps (32%). In a trap, the answer is not in the note, but a similar-looking line often is.

**Quote mode** runs the real CLI, `loc extract`, once per note, with one model call per question. The scoring:

- **Answerable recall:** the verified quote contains the expected substring.
- **Wrong-but-verified:** the model quoted a real line that does not contain the answer.
- **Trap accuracy:** the model returned `not_found` when the answer was absent.
- **Fabricated quotes caught:** the model's quote was not in the file, so the verifier dropped it. The verifier also drops quotes under 8 characters, which are counted separately.

**Paraphrase baseline:** the same model and questions, but the model answers in one sentence of its own words. Correctness is a loose key match, for example `19.99` for "$19.99/year". A strict check then asks whether every number and content word in the answer appears in the note.

### Results: openai/gpt-oss-20b, 2026-12-11

Measured on an Apple M5 Pro with 24 GB (LM Studio, llama.cpp Metal backend, Node v24.16.0). The model was loaded with `-c 32768 --parallel 1 --ttl 600`, at temperature 0. Total runtime was 96 s, including the cold model load. Raw rows are in `eval/results-openai_gpt-oss-20b.json`.

Verified-quote mode (`loc extract`): 72 questions, 51 s.

| Metric | Result |
|---|---|
| Answerable recall (verified quote contains the answer) | 49/49 (100.0%) |
| Wrong-but-verified (exact quote of the wrong line) | 0/49 verified answers |
| Answerable returned not_found | 0/49 |
| Trap accuracy (not_found when the answer is absent) | 21/23 (91.3%) |
| Traps answered with a real but irrelevant line | 2/23 |
| Fabricated quotes caught (quote not in the file) | 0 |
| Quotes rejected as too short (under 8 characters) | 0 |
| Errors | 0 |
| Latency per question, median / p90 / max | 656 / 969 / 1562 ms |

Paraphrase baseline: 72 questions, 44 s.

| Metric | Result |
|---|---|
| Answerable correct (answer contains the expected value) | 49/49 (100.0%) |
| Trap accuracy | 21/23 (91.3%) |
| Answers passing the strict check (every number and word in source) | 39/51 (76.5%) |
| Correct answers that still fail the strict check | 11/49 |
| Answers containing a number not in the source | 1/51 |
| Errors | 0 |
| Latency per question, median / p90 / max | 611 / 830 / 1160 ms |

### Partial run: Gemma 4 12B (`huihui-gemma-4-12b-it-qat-unquantized-abliterated`), quote mode only

Same machine and load settings. The run was capped at 10 minutes and stopped after 6 of the 18 notes, so n = 24 questions (16 answerable, 8 traps). Raw rows are in `eval/results-huihui-gemma-4-12b-it-qat-unquantized-abliterated.json`.

| Metric | Result |
|---|---|
| Answerable recall | 14/16 (87.5%) |
| Wrong-but-verified | 0/14 verified answers |
| Trap accuracy | 8/8 (100.0%) |
| Quotes rejected as too short | 1 (`$24/mo`, a correct value but under the 8-character minimum) |
| Errors | 1 (truncated JSON: the model's reasoning used up the 2,500-token output budget) |
| Latency per question, median / p90 / max | 12,711 / 73,079 / 81,518 ms |

On the same 24 questions, gpt-oss-20b had a median of 695 ms per question and got 23 of 24 right (it quoted the wrong line on the Beacon revenue trap).

### What the numbers show

- **On these short, clean notes, accuracy is not the difference.** gpt-oss-20b found all 49 answers in both modes and missed the same 2 traps in both. The 100% recall reflects how easy the fixtures are. It should not be read as a general recall figure (see Known limitations).
- **The difference is what a wrong answer looks like.** Take the trap "How much total revenue did Beacon make last year?". Quote mode returned `Last year's sponsor slot was $90 per issue.`, a real line that a reader can see is not an answer. Paraphrase mode returned `$4,680`, a number that appears nowhere in the note (it equals $90 × 52). On the second trap ("What will Kiln cost on Steam?"), quote mode returned `Steam page fee: $100 (not paid yet).` and paraphrase mode returned `$100`.
- **Free-text answers cannot be checked mechanically.** 11 of the 49 correct paraphrases fail the strict check because they use words like "located", "configuration" or "five". The wrong `$100` answer passes it. A verbatim quote has a yes-or-no check, and it arrives with its own context.
- **No fabricated quotes appeared in this run.** In an earlier informal `loc` test on 12 real notes, the verifier caught and dropped 2. The failures that motivated `loc` came from earlier free-form testing of the same models on real notes and web questions: a wrong product description, an invented version number and an invented GitHub URL.

One scoring fix was made before this run. A first version scored paraphrases with the quote substrings (for example `$19.99/year`), which marked 14 correct answers such as "$19.99 per year" as wrong. The published run uses the `accept` keys in `questions.json` instead.

### Reproduce

```bash
npm install
lms get openai/gpt-oss-20b
lms unload --all                                  # the runner loads the model itself
node eval/run-eval.mjs --model gpt --mode both    # prints the tables, writes eval/results-openai_gpt-oss-20b.json
```

Options: `--mode quote|paraphrase|both`, `--model <any LM Studio model id>`, `--no-manage` (use whatever model is already loaded), `--max-minutes N` (stop and score only completed notes), `--notes N` (first N notes only). Timings depend on hardware. Exact outputs can shift slightly between LM Studio and model versions, even at temperature 0.

## Known limitations

- **Recall is mediocre on real notes, so `not_found` is not proof of absence.** The 49/49 above comes from short, clean fixtures. On longer real notes in earlier informal use, `loc` returned `not_found` for answers that were present often enough that a miss should not be trusted. The quote-only rule trades recall for trust. Use `loc` to pull checkable facts, not to conclude that something is missing.
- **Substring scoring is strict.** A verified quote counts as correct only if it contains the expected string. It can undercount a correct answer phrased differently in the note; every row is in the results JSON for auditing.
- **The fixtures are small and synthetic** (18 notes, 72 questions, written for this benchmark). They are short, clean notes, so real vaults with long, messy notes will likely score lower.
- **Gemma 12B is slow for this.** The Gemma 4 12B build used here is a thinking model that reasons before every answer. In the benchmark it took a median of 12.7 s per question (up to 82 s) against 0.66 s for gpt-oss-20b, and one answer came back as truncated JSON. `loc` defaults to gpt-oss-20b for that reason.
- **Web search is weak without a Tavily key.** DuckDuckGo often rate-limits automated requests, and Bing returns off-topic results for many queries. The Wikipedia and Instant Answer fallback handles well-known entities but not recent or detailed questions.
- **DNS rebinding is narrowed, not eliminated.** `web_fetch` resolves and checks the host, then `fetch` resolves it again. A hostile DNS server could answer differently the second time.
- **`ask.js` can still be wrong.** It only flags answers with no successful lookup and links it never saw; it does not verify claims.
- macOS and LM Studio are the tested setup. The Keychain fallback is macOS-only; everything else should work anywhere Node and LM Studio run.

## Project structure

```
server.js         MCP server: tool definitions (stdio)
lib.js            vault access, path and network safety, embeddings, web helpers
build-index.js    incremental semantic index builder (LM Studio embeddings)
ask.js            small agent loop for local models over the same tools
loc.js            verified-quote CLI: extract | classify | summarize
lmstudio.js       LM Studio server/model management and JSON-schema chat
verify.js         quote verifier and strict token check (no model)
test/             node --test suites for the safety helpers and verifier
eval/fixtures/    18 synthetic project notes
eval/questions.json   72 questions with ground truth (23 traps)
eval/run-eval.mjs     benchmark runner
eval/results-*.json   raw results per model
```

## Status

Working prototype. It runs on one Mac (Apple Silicon, 24 GB) with LM Studio, registered in Claude Code, Gemini CLI, LM Studio and OpenCode at the same time. There is no npm release yet; run it from a clone.

License: TBD.

Built by [Ian Royes](https://github.com/ianroyes-sys)

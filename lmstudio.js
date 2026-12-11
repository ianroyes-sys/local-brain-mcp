// Minimal LM Studio client: server start, one-chat-model-at-a-time loading, and JSON-schema chat calls.
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const API = (process.env.LMSTUDIO_URL || "http://127.0.0.1:1234").replace(/\/+$/, "");
export const LMS = process.env.LMS_BIN || path.join(os.homedir(), ".lmstudio/bin/lms");
export const ALIASES = { gpt: "openai/gpt-oss-20b" };
export const LOAD_ARGS = ["-c", "32768", "--parallel", "1", "--ttl", "600"];
export const resolveModel = (m) => ALIASES[m] || m;

async function serverUp() {
  try { await fetch(`${API}/v1/models`, { signal: AbortSignal.timeout(2000) }); return true; } catch { return false; }
}

// Start the server if needed, unload every other chat model (embedding models stay), and load `model`
// with a 32K context and a single slot. Keeping one chat model in memory avoids swapping on 16-24 GB machines.
export async function ensureModel(model) {
  if (!(await serverUp())) {
    try { execFileSync(LMS, ["server", "start"], { stdio: "ignore", timeout: 60000 }); }
    catch { throw new Error(`LM Studio server is not reachable at ${API} and '${LMS} server start' failed`); }
  }
  const ps = JSON.parse(execFileSync(LMS, ["ps", "--json"]).toString() || "[]");
  for (const m of ps) if (m.type !== "embedding" && m.identifier !== model) execFileSync(LMS, ["unload", m.identifier], { stdio: "ignore" });
  const mine = ps.find((m) => m.identifier === model);
  if (!mine || (mine.contextLength || 0) < 32768) {
    if (mine) execFileSync(LMS, ["unload", model], { stdio: "ignore" });
    try { execFileSync(LMS, ["load", model, ...LOAD_ARGS, "-y"], { stdio: "ignore", timeout: 180000 }); }
    catch { throw new Error(`couldn't load ${model} (not downloaded, or not enough memory?)`); }
  }
}

// One chat completion constrained to a JSON schema, temperature 0.
export async function chatJSON(model, system, user, schema, maxTokens = 2500) {
  const res = await fetch(`${API}/v1/chat/completions`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, temperature: 0, max_tokens: maxTokens,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      response_format: { type: "json_schema", json_schema: { name: "out", strict: true, schema } } }),
  });
  const j = await res.json();
  if (j.error) throw new Error(j.error.message || JSON.stringify(j.error));
  return JSON.parse(j.choices[0].message.content);
}

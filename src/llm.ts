import Anthropic from "@anthropic-ai/sdk";
import type { Config } from "./config.js";

/**
 * One chat call for the short run summary. Uses Claude when ANTHROPIC_API_KEY is set,
 * otherwise any OpenAI-compatible API from LLM_BASE_URL. Returns null when neither is configured.
 */
export async function chat(cfg: Config, system: string, user: string): Promise<string | null> {
  if (cfg.ANTHROPIC_API_KEY) return claude(cfg, system, user);
  if (!cfg.LLM_BASE_URL || !cfg.LLM_API_KEY || !cfg.LLM_MODEL) return null;
  const res = await fetch(cfg.LLM_BASE_URL.replace(/\/$/, "") + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.LLM_API_KEY}` },
    body: JSON.stringify({
      model: cfg.LLM_MODEL,
      temperature: 0,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    }),
  });
  if (!res.ok) throw new Error(`LLM ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json: any = await res.json();
  return json.choices?.[0]?.message?.content ?? null;
}

async function claude(cfg: Config, system: string, user: string): Promise<string | null> {
  const client = new Anthropic({ apiKey: cfg.ANTHROPIC_API_KEY });
  const res = await client.beta.messages.create({
    model: cfg.ANTHROPIC_MODEL,
    max_tokens: 16000,
    // If Claude declines, the API retries on a fallback model in the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages: [{ role: "user", content: user }],
  });
  if (res.stop_reason === "refusal") return null;
  const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  return text || null;
}

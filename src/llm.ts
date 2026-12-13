import type { Config } from "./config.js";

/** Minimal OpenAI-compatible chat call. Returns null when no LLM is configured. */
export async function chat(cfg: Config, system: string, user: string): Promise<string | null> {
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

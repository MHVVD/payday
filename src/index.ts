import { loadConfig } from "./config.js";
import { Store } from "./store.js";
import { PaydayAgent } from "./agent.js";
import { buildBot } from "./bot.js";
import { startScheduler } from "./scheduler.js";
import { startWeb } from "./web.js";
import { runText } from "./explain.js";

const cfg = loadConfig();
if (!cfg.COINGECKO_API_KEY) {
  console.error("Missing COINGECKO_API_KEY in .env (see .env.example).");
  process.exit(1);
}

const store = new Store(cfg.DATA_DIR);
const agent = new PaydayAgent(cfg, store);
startWeb(cfg, agent, store);

const bot = cfg.TELEGRAM_BOT_TOKEN ? buildBot(cfg, agent, store) : null;
const base = cfg.PUBLIC_URL.replace(/\/$/, "");
startScheduler(cfg, agent, store, async (run) => {
  if (!bot) return;
  for (const chat of store.state.chats)
    await bot.api.sendMessage(chat, runText(run, base), { parse_mode: "HTML", link_preview_options: { is_disabled: true } });
});

if (bot) bot.start();
else console.warn("No TELEGRAM_BOT_TOKEN: running without Telegram. Payday still runs on schedule; see the web app.");
console.log(`Payday agent for vault ${agent.vault.toBase58()} (agent ${agent.agentAddress ?? "with no key"})`);

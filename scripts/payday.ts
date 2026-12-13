/**
 * Run the agent from the terminal, without Telegram.
 *
 *   npm run payday -- preview              what payday would pay now (no money moves)
 *   npm run payday -- run                  run payday now
 *   npm run payday -- retry                re-check held payments
 *   npm run payday -- replay BONK [date]   replay a real past price spike (read-only)
 */
import { loadConfig } from "../src/config.js";
import { Store } from "../src/store.js";
import { PaydayAgent } from "../src/agent.js";
import { replayText, runText } from "../src/explain.js";

const plain = (html: string) => html.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

async function main() {
  const cfg = loadConfig();
  const agent = new PaydayAgent(cfg, new Store(cfg.DATA_DIR));
  const base = cfg.PUBLIC_URL.replace(/\/$/, "");
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "preview") return console.log(plain(runText(await agent.payday({ dryRun: true }), base)));
  if (cmd === "run") return console.log(plain(runText(await agent.payday(), base)));
  if (cmd === "retry") {
    const r = await agent.retryHeld();
    return console.log(r ? plain(runText(r.run, base)) : "Nothing is on hold.");
  }
  if (cmd === "replay" && a) return console.log(plain(replayText(await agent.replay(a, { before: b ? new Date(`${b}T23:59:59Z`) : undefined }))));
  console.log("Usage: npm run payday -- preview | run | retry | replay <SYMBOL> [YYYY-MM-DD]");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

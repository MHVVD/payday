import { Bot } from "grammy";
import type { Config } from "./config.js";
import { ATTRIBUTION } from "./coingecko.js";
import { esc, replayText, runText, tokens, usd } from "./explain.js";
import { paydayDue } from "./payroll.js";
import { explorerUrl, clusterOf } from "./solana.js";
import type { Store } from "./store.js";
import type { PaydayAgent } from "./agent.js";

const HELP = `I run your team's payroll in Solana tokens, from your Squads treasury.
People are owed dollars; I pay them in tokens at a fair price, never a pumped one.

/preview – what payday would pay right now (no money moves)
/payday – run payday now
/status – treasury and what I may still pay on my own
/payroll – who gets paid what
/policy – the pay rules I follow
/slip <name> – a contributor's latest payslip
/replay <SYMBOL> [YYYY-MM-DD] – replay a real past price spike and see what I would have done
/vault – the multisig and vault addresses

I pay small amounts myself, inside an on-chain spending limit. Bigger ones wait for members to approve in the web app.`;

const HTML = { parse_mode: "HTML" as const, link_preview_options: { is_disabled: true } };

export function buildBot(cfg: Config, agent: PaydayAgent, store: Store): Bot {
  const bot = new Bot(cfg.TELEGRAM_BOT_TOKEN);
  const cluster = clusterOf(cfg.SOLANA_RPC_URL);
  const base = cfg.PUBLIC_URL.replace(/\/$/, "");

  bot.command("start", async (ctx) => {
    if (!store.state.chats.includes(ctx.chat.id)) {
      store.state.chats.push(ctx.chat.id);
      store.save();
    }
    await ctx.reply(`This chat will now get payday reports.\n\n${HELP}`);
  });
  bot.command("help", (ctx) => ctx.reply(HELP));

  bot.command("vault", (ctx) =>
    ctx.reply(`Multisig: ${explorerUrl(agent.multisigPda.toBase58(), cluster)}\nVault: ${explorerUrl(agent.vault.toBase58(), cluster)}\nWeb app: ${base}`, HTML),
  );

  bot.command("preview", async (ctx) => {
    await ctx.replyWithChatAction("typing");
    const run = await agent.payday({ dryRun: true });
    await ctx.reply(runText(run, base), HTML);
  });

  bot.command("payday", async (ctx) => {
    const last = store.lastLiveRun();
    const force = (ctx.match ?? "").trim() === "force";
    if (last && !paydayDue(agent.payroll().schedule, new Date(), last.at) && !force)
      return ctx.reply(`Payday already ran this week (${last.at.slice(0, 16)} UTC). Send /payday force to run again.`);
    await ctx.replyWithChatAction("typing");
    const run = await agent.payday();
    await ctx.reply(runText(run, base), HTML);
  });

  bot.command("status", async (ctx) => {
    await ctx.replyWithChatAction("typing");
    const t = await agent.treasury();
    const rows = t.positions.map((p) => `${p.symbol.padEnd(5)} ${usd(p.valueUsd).padStart(12)}  ${tokens(p.amount)}`);
    const limits = t.limits.map((l) => `• ${l.symbol}: ${tokens(l.remaining)} of ${tokens(l.amount)} left this ${l.period}`);
    await ctx.reply(
      `Treasury: ${usd(t.totalUsd)}\n<pre>${rows.join("\n")}</pre>\nI can still pay on my own:\n${limits.join("\n") || "• nothing (no spending limit)"}\n<i>${ATTRIBUTION}</i>`,
      HTML,
    );
  });

  bot.command("payroll", (ctx) => {
    const p = agent.payroll();
    const rows = p.lines.map((l) => `• ${esc(l.name)}${l.role ? ` (${esc(l.role)})` : ""}: ${usd(l.usd)} in ${l.token}`);
    const day = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][p.schedule.weekday];
    return ctx.reply(`<b>${esc(p.team)}</b> payday: ${day}s at ${p.schedule.hour_utc}:00 UTC\n${rows.join("\n")}`, HTML);
  });

  bot.command("policy", (ctx) => {
    const p = agent.policy();
    return ctx.reply(
      [
        `• Pay at the ${p.vwap_hours}-hour volume-weighted price, not the price of the moment.`,
        `• Hold a token if its price is more than ${p.max_divergence_pct}% from that, or moved more than ${p.max_move_1h_pct}% in an hour.`,
        `• Hold if one wallet made more than ${p.max_buyer_share_pct}% of the last hour's buys during a move.`,
        `• Pay in USDC if the pool holds under $${p.min_pool_reserve_usd.toLocaleString("en-US")} or selling the pay would move the price over ${p.max_sell_impact_pct}%.`,
        `• After ${p.max_hold_hours} hours on hold, pay in ${p.thin_fallback === "usdc" ? "USDC" : "the token once members decide"}.`,
        `• I pay lines up to ${usd(p.autopay_max_usd)} myself; members approve the rest.`,
        `• Members can't execute a payout if the price moved more than ${p.max_drift_pct}% since I drafted it.`,
      ].join("\n"),
    );
  });

  bot.command("slip", (ctx) => {
    const name = (ctx.match ?? "").trim().toLowerCase();
    const run = store.lastLiveRun() ?? store.state.runs[0];
    const line = run?.lines.find((l) => l.name.toLowerCase().startsWith(name));
    if (!name || !run || !line) return ctx.reply("Usage: /slip Ada (after a payday has run)");
    return ctx.reply(`${esc(line.name)}'s payslip: ${base}/slip/${run.id}/${line.i}`, HTML);
  });

  bot.command("replay", async (ctx) => {
    const [symbol, date] = (ctx.match ?? "").trim().split(/\s+/);
    if (!symbol) return ctx.reply("Usage: /replay BONK  or  /replay BONK 2026-11-20");
    const before = date ? new Date(`${date}T23:59:59Z`) : undefined;
    if (before && isNaN(before.getTime())) return ctx.reply("The date should look like 2026-11-20.");
    await ctx.replyWithChatAction("typing");
    try {
      await ctx.reply(replayText(await agent.replay(symbol, { before })), HTML);
    } catch (e) {
      await ctx.reply(`Replay failed: ${(e as Error).message}`);
    }
  });

  bot.catch((err) => console.error("bot error", err.error));
  return bot;
}

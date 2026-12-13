import type { Config } from "./config.js";
import type { PaydayAgent } from "./agent.js";
import { paydayDue, type Run } from "./payroll.js";
import type { Store } from "./store.js";

/**
 * The agent's own loop: runs payday when it is due, and re-checks held payments
 * until their token calms down (or the hold limit sends them to USDC).
 * `notify` gets every run that changed, so the Telegram group (if any) hears about it.
 */
export function startScheduler(cfg: Config, agent: PaydayAgent, store: Store, notify: (run: Run) => Promise<void>) {
  let busy = false;
  const tick = async () => {
    // No agent key yet (e.g. a fresh server before data/ is copied over): nothing can be paid.
    if (busy || !agent.agentAddress) return;
    busy = true;
    try {
      const last = store.lastLiveRun();
      if (paydayDue(agent.payroll().schedule, new Date(), last?.at ?? null)) {
        const run = await agent.payday();
        console.log(`[payday] ${run.id} paid=$${run.totals.paidUsd} proposed=$${run.totals.proposedUsd} held=$${run.totals.heldUsd}`);
        await notify(run);
      } else {
        const r = await agent.retryHeld();
        if (r && r.changed.length) {
          console.log(`[retry] ${r.run.id} ${r.changed.length} held line(s) moved on`);
          await notify(r.run);
        }
      }
    } catch (e) {
      console.error("[scheduler] failed:", (e as Error).message);
    } finally {
      busy = false;
    }
  };
  setInterval(tick, cfg.CHECK_INTERVAL_MIN * 60_000);
  setTimeout(tick, 10_000);
}

import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Run } from "./payroll.js";

export interface State {
  chats: number[]; // Telegram chats that get payday reports
  runs: Run[]; // newest first
}

const empty: State = { chats: [], runs: [] };

/** Tiny JSON-file memory. Enough for one team; swap for SQLite if it grows. */
export class Store {
  private path: string;
  state: State;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.path = join(dir, "state.json");
    this.state = existsSync(this.path) ? { ...empty, ...JSON.parse(readFileSync(this.path, "utf8")) } : structuredClone(empty);
  }
  save() {
    writeFileSync(this.path, JSON.stringify(this.state, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  }
  saveRun(run: Run) {
    const i = this.state.runs.findIndex((r) => r.id === run.id);
    if (i >= 0) this.state.runs[i] = run;
    else this.state.runs.unshift(run);
    this.state.runs = this.state.runs.slice(0, 100);
    this.save();
  }
  run(id: string): Run | undefined {
    return this.state.runs.find((r) => r.id === id);
  }
  /** The latest real (not dry, not replay) run. */
  lastLiveRun(): Run | undefined {
    return this.state.runs.find((r) => !r.dryRun && !r.replay);
  }
  /** The live run that drafted proposal `index`, and the lines in it. */
  runForProposal(index: string): Run | undefined {
    return this.state.runs.find((r) => !r.replay && r.lines.some((l) => l.proposal?.index === index));
  }
}

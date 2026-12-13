import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Run } from "./payroll.js";

export interface State {
  chats: number[]; // Telegram chats that get payday reports
  runs: Run[]; // newest first
}

const empty: State = { chats: [], runs: [] };

/**
 * Tiny JSON-file memory. Enough for one team; swap for SQLite if it grows.
 * The web app, the bot and the CLI share the file, so it is re-read whenever another process changed it.
 */
export class Store {
  private path: string;
  private _state: State = structuredClone(empty);
  private mtime = -1;
  constructor(dir: string) {
    mkdirSync(dir, { recursive: true });
    this.path = join(dir, "state.json");
    this.reload();
  }
  private reload() {
    if (!existsSync(this.path)) return;
    const m = statSync(this.path).mtimeMs;
    if (m === this.mtime) return;
    this._state = { ...empty, ...JSON.parse(readFileSync(this.path, "utf8")) };
    this.mtime = m;
  }
  get state(): State {
    this.reload();
    return this._state;
  }
  save() {
    writeFileSync(this.path, JSON.stringify(this._state, (_k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
    this.mtime = statSync(this.path).mtimeMs;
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

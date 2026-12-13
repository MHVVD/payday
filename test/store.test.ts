import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Store } from "../src/store.js";
import type { Run } from "../src/payroll.js";

const run = (id: string) => ({ id, at: new Date().toISOString(), lines: [], dryRun: false }) as unknown as Run;

describe("store shared by the web app and the CLI", () => {
  it("sees runs another process saved, and does not overwrite them", () => {
    const dir = mkdtempSync(join(tmpdir(), "payday-store-"));
    const web = new Store(dir); // long-running web app
    const cli = new Store(dir); // `npm run payday -- run`, started later

    cli.saveRun(run("A"));
    expect(web.run("A")?.id).toBe("A");

    web.saveRun(run("B"));
    expect(new Store(dir).state.runs.map((r) => r.id)).toEqual(["B", "A"]);
    expect(cli.run("B")?.id).toBe("B");
  });
});

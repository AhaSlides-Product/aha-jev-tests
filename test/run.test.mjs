import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { caseOutcome, casesOnlyOutcome, readTrace, runScenario } from "../lib/run.mjs";

test("a case counts as passed only when its must-fail copy fails", () => {
  const table = [
    ["pass", "fail", "pass"],
    ["pass", "pass", "untrustworthy"],
    ["pass", "no-verdict", "unconfirmed"],
    ["fail", "fail", "fail"],
    ["no-verdict", "fail", "no-verdict"],
    ["error", undefined, "no-verdict"],
  ];
  for (const [caseVerdict, mustFailVerdict, outcome] of table) {
    assert.equal(caseOutcome({ verdict: caseVerdict }, mustFailVerdict && { verdict: mustFailVerdict }), outcome, `${caseVerdict}/${mustFailVerdict}`);
  }
});

test("a cases-only pass never claims the must-fail verdict", () => {
  assert.deepEqual(["pass", "fail", "needs-claude"].map((verdict) => casesOnlyOutcome({ verdict })), ["pass-unchecked", "fail", "no-verdict"]);
});

test("the reported screenshot is the failing step's, or the last step's on a pass", () => {
  const dir = mkdtempSync(join(tmpdir(), "jev-trace-"));
  const steps = [
    { verdict: "pass", do: "a", actions: [{ screenshot: "step1-action1.png" }] },
    { verdict: "fail", do: "b", actions: [{ screenshot: "step2-action1.png", error_screenshot: "step2-action1-error.png" }] },
    { verdict: "pass", expect: "c", actions: [], check: { screenshot: "step3-check.png" } },
  ];
  writeFileSync(join(dir, "trace.json"), JSON.stringify({ verdict: "fail", steps }));
  assert.deepEqual(readTrace(dir), { verdict: "fail", screenshot: join(dir, "step2-action1-error.png"), failed_step: "b" });
  writeFileSync(join(dir, "trace.json"), JSON.stringify({ verdict: "needs-claude", steps: [steps[0]] }));
  assert.equal(readTrace(dir).verdict, "no-verdict");
  writeFileSync(join(dir, "trace.json"), JSON.stringify({ verdict: "pass", steps: [steps[0], steps[2]] }));
  assert.equal(readTrace(dir).screenshot, join(dir, "step3-check.png"));
});

test("a run that left no trace is an error, not a pass", () => {
  assert.equal(readTrace(mkdtempSync(join(tmpdir(), "jev-empty-"))).verdict, "error");
});

test("a driver that is missing or crashes before writing a trace is an error, never the previous run's pass", async () => {
  for (const driver of ["/nonexistent/jev-driver", "/bin/false"]) {
    const dir = mkdtempSync(join(tmpdir(), "jev-stale-"));
    writeFileSync(join(dir, "trace.json"), JSON.stringify({ verdict: "pass", steps: [{ verdict: "pass", do: "a", actions: [] }] }));
    assert.equal((await runScenario("scenario.json", dir, { driver })).verdict, "error", driver);
  }
});

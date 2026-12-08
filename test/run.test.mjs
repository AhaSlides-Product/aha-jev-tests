import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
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

test("a case with saved steps reaches the driver without its goal and in audit mode; a goal-only case is passed as it is", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jev-steps-"));
  const driver = join(dir, "driver.sh");
  writeFileSync(driver, `#!/bin/sh\necho "$@" > "$4/argv"\ncp "$2" "$4/seen.json"\necho '{"verdict":"pass","steps":[]}' > "$4/trace.json"\n`);
  chmodSync(driver, 0o755);
  const goal = "Open the home page and check that the page shows the home heading.";
  const steps = [{ do: "click 'Home'", expect: "home opens" }, { expect: "the home heading shows" }];
  const runOf = async (name, scenario, mode) => {
    const file = join(dir, `${name}.json`);
    writeFileSync(file, JSON.stringify(scenario));
    const out = join(dir, `out-${name}`);
    await runScenario(file, out, { driver, mode });
    return { file, argv: readFileSync(join(out, "argv"), "utf8").trim().split(" "), seen: JSON.parse(readFileSync(join(out, "seen.json"), "utf8")) };
  };
  const saved = await runOf("saved", { name: "saved", goal, steps });
  assert.equal(saved.seen.goal, undefined);
  assert.deepEqual(saved.seen.steps, steps);
  const upload = { do: "choose the file input", upload: "fixtures/logo.png", expect: "the logo shows" };
  const uploading = await runOf("upload", { name: "upload", goal, steps: [upload, ...steps] });
  assert.equal(uploading.seen.steps[0].upload, fileURLToPath(new URL("../fixtures/logo.png", import.meta.url)));
  assert.deepEqual(saved.argv.slice(-2), ["--mode", "audit"]);
  assert.deepEqual((await runOf("tested", { name: "tested", goal, steps }, "test")).argv.slice(-2), ["--mode", "test"]);
  const planned = await runOf("planned", { name: "planned", goal });
  assert.equal(planned.argv[1], planned.file);
  assert.equal(planned.argv.includes("--mode"), false);
  assert.equal(planned.seen.goal, goal);
});

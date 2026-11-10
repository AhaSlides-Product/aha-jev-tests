import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { convertCases } from "../lib/convert.mjs";

const CLI = new URL("../bin/jev-tests.mjs", import.meta.url).pathname;

const manualCase = {
  id: "MC-1", priority: "critical", feature: "Poll", title: "Voting updates the count", preconditions: "Logged-in presenter",
  steps: ["Open home"], expected: "the home page shows", needs_human: false, needs_human_reason: null,
};

function caseRepo(dir) {
  const files = [
    ...convertCases([manualCase], { repo: "stpancras-presenter-app", pr: 7, sha: null }),
    ...convertCases([{ ...manualCase, feature: "Quiz" }], { repo: "stpancras-presenter-app", pr: 8, sha: null }),
  ];
  for (const { path, scenario } of files) {
    scenario.meta.status = "ready";
    scenario.meta.purpose = `Guards the ${scenario.meta.feature} count.`;
    scenario.goal = scenario.goal.replace(/TODO.*$/, "the home page is blank.");
    mkdirSync(join(dir, dirname(path)), { recursive: true });
    writeFileSync(join(dir, path), JSON.stringify(scenario));
  }
  return dir;
}

function passingDriver(dir) {
  const driver = join(dir, "driver.sh");
  writeFileSync(driver, `#!/bin/sh\necho "$2" >> "${dir}/calls"\nmkdir -p "$4"\necho '{"verdict":"pass","steps":[]}' > "$4/trace.json"\n`);
  chmodSync(driver, 0o755);
  return driver;
}

function runCli(args) {
  const dir = caseRepo(mkdtempSync(join(tmpdir(), "jev-cli-")));
  spawnSync("node", [CLI, "run", ...args, "--out", join(dir, "out")], { cwd: dir, env: { ...process.env, JEV_DRIVER: passingDriver(dir) } });
  const ready = JSON.parse(readFileSync(join(dir, "out", "summary.json"), "utf8")).filter((r) => r.case_run);
  return { ready, markdown: readFileSync(join(dir, "out", "summary.md"), "utf8"), calls: readFileSync(join(dir, "calls"), "utf8").trim().split("\n") };
}

test("run --cases-only skips must-fail copies and reports pass-unchecked; the default still runs both", () => {
  const casesOnly = runCli(["--cases-only", "cases/stpancras-presenter-app/poll"]);
  assert.deepEqual(casesOnly.ready.map((r) => r.outcome), ["pass-unchecked"]);
  assert.ok(casesOnly.calls.every((file) => !file.endsWith(".must-fail.json")), casesOnly.calls.join(", "));
  const both = runCli(["--pr", "7"]);
  assert.deepEqual(both.ready.map((r) => r.outcome), ["untrustworthy"]);
  assert.equal(both.calls.length, 2);
});

test("the run summary shows each case's purpose under its title", () => {
  const { ready, markdown } = runCli(["--cases-only", "cases/stpancras-presenter-app/poll"]);
  assert.equal(ready[0].purpose, "Guards the Poll count.");
  assert.match(markdown, /\| Voting updates the count<br>Guards the Poll count\. \| pass-unchecked \|/);
});

test("list --pr names every case that PR produced and no other", () => {
  const cwd = caseRepo(mkdtempSync(join(tmpdir(), "jev-cli-")));
  const out = execFileSync("node", [CLI, "list", "--pr", "8"], { cwd, encoding: "utf8" });
  assert.match(out, /^ready {4}cases\/stpancras-presenter-app\/quiz\/voting-updates-the-count\.json  \(stpancras-presenter-app #8 MC-1\)\n {9}Voting updates the count\n {9}purpose: Guards the Quiz count\.\nlist: 1 case\(s\)\n$/);
});

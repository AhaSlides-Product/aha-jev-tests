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

function passingDriver(dir, seconds = 0) {
  const driver = join(dir, "driver.sh");
  writeFileSync(driver, `#!/bin/sh\necho "start $2 $FLEET_BROWSER_WS" >> "${dir}/calls"\nsleep ${seconds}\nmkdir -p "$4"\necho '{"verdict":"pass","steps":[]}' > "$4/trace.json"\necho "end $2" >> "${dir}/calls"\n`);
  chmodSync(driver, 0o755);
  return driver;
}

function fakeLease(dir) {
  const lease = join(dir, "lease.sh");
  writeFileSync(lease, `#!/bin/sh\nshift 2\nFLEET_BROWSER_WS="ws-$$" exec "$@"\n`);
  chmodSync(lease, 0o755);
  return lease;
}

function cliIn(dir, args, driver = passingDriver(dir)) {
  return spawnSync("node", [CLI, ...args], { cwd: dir, encoding: "utf8", env: { ...process.env, JEV_DRIVER: driver, JEV_BROWSER_LEASE: fakeLease(dir) } });
}

function events(dir) {
  return readFileSync(join(dir, "calls"), "utf8").trim().split("\n").map((line) => line.split(" "));
}

function runCli(args, { config, seconds } = {}) {
  const dir = caseRepo(mkdtempSync(join(tmpdir(), "jev-cli-")));
  if (config) writeFileSync(join(dir, "jev-tests.config.json"), JSON.stringify(config));
  const result = cliIn(dir, ["run", ...args, "--out", join(dir, "out")], passingDriver(dir, seconds));
  const ready = JSON.parse(readFileSync(join(dir, "out", "summary.json"), "utf8")).filter((r) => r.case_run);
  const log = events(dir);
  return { result, ready, log, markdown: readFileSync(join(dir, "out", "summary.md"), "utf8"), calls: log.filter(([e]) => e === "start").map(([, file]) => file) };
}

const folderOf = (file) => file.split("/").at(-2);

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

test("cases in different feature folders overlap, each in its own browser; one folder runs in order, case then must-fail", () => {
  const { log, ready } = runCli(["--parallel", "2"], { config: { parallel: 1 }, seconds: 0.4 });
  const [first, second] = log;
  assert.deepEqual([first[0], second[0]], ["start", "start"], JSON.stringify(log));
  assert.notEqual(folderOf(first[1]), folderOf(second[1]));
  assert.notEqual(first[2], second[2]);
  for (const folder of ["poll", "quiz"]) {
    const own = log.filter(([, file]) => folderOf(file) === folder).map(([e, file]) => `${e} ${file.endsWith(".must-fail.json") ? "must-fail" : "case"}`);
    assert.deepEqual(own, ["start case", "end case", "start must-fail", "end must-fail"], folder);
  }
  assert.deepEqual(ready.map((r) => r.case), ["poll/voting-updates-the-count", "quiz/voting-updates-the-count"]);
});

test("parallel comes from jev-tests.config.json when no --parallel is given", () => {
  const { log } = runCli([], { config: { parallel: 1 } });
  assert.deepEqual(log.map(([e]) => e), ["start", "end", "start", "end", "start", "end", "start", "end"]);
});

test("a parallel setting outside 1-8 is refused by validate and run", () => {
  const dir = caseRepo(mkdtempSync(join(tmpdir(), "jev-cli-")));
  writeFileSync(join(dir, "jev-tests.config.json"), JSON.stringify({ parallel: 0 }));
  const validated = cliIn(dir, ["validate"]);
  assert.equal(validated.status, 1);
  assert.match(validated.stdout, /jev-tests\.config\.json: \/parallel must be >= 1/);
  assert.match(cliIn(dir, ["run", "--out", join(dir, "out")]).stderr, /\/parallel must be >= 1/);
  writeFileSync(join(dir, "jev-tests.config.json"), "{}");
  assert.match(cliIn(dir, ["run", "--parallel", "9", "--out", join(dir, "out")]).stderr, /--parallel 9: must be <= 8/);
});

test("a --pr that is not a number, or selects no case, fails instead of writing an empty green summary", () => {
  const dir = caseRepo(mkdtempSync(join(tmpdir(), "jev-cli-")));
  for (const args of [["run", "--pr", "68O0"], ["run", "--pr", "--cases-only"], ["list", "--pr", "x"]]) {
    const result = cliIn(dir, args);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, /--pr needs a PR number/, args.join(" "));
  }
  const none = cliIn(dir, ["run", "--pr", "999", "--out", join(dir, "out")]);
  assert.equal(none.status, 1);
  assert.match(none.stderr, /run: no cases selected/);
  assert.equal(cliIn(dir, ["list", "--pr", "999"]).status, 1);
});

test("save-steps copies a passed pair's planned steps into both files, the twin keeping its own final expect, and skips any other outcome", () => {
  const dir = caseRepo(mkdtempSync(join(tmpdir(), "jev-cli-")));
  const caseFile = "cases/stpancras-presenter-app/poll/voting-updates-the-count.json";
  const quizFile = "cases/stpancras-presenter-app/quiz/voting-updates-the-count.json";
  const twinFile = caseFile.replace(".json", ".must-fail.json");
  const planned = (out, steps) => { mkdirSync(join(dir, out), { recursive: true }); writeFileSync(join(dir, out, "trace.json"), JSON.stringify({ verdict: "pass", plan: { steps }, steps: [] })); return join(dir, out); };
  const caseSteps = [{ do: "click 'Home'", expect: "home opens" }, { expect: "the count reads 1" }];
  const rows = [
    { case: "poll/voting-updates-the-count", file: caseFile, outcome: "pass", case_run: { out: planned("c", caseSteps) }, must_fail_run: { out: planned("m", [{ do: "click 'Menu'", expect: "x" }, { expect: "the count reads 9" }]) } },
    { case: "quiz/voting-updates-the-count", file: quizFile, outcome: "untrustworthy", case_run: { out: planned("q", caseSteps) }, must_fail_run: { out: planned("qm", caseSteps) } },
  ];
  mkdirSync(join(dir, "results"));
  writeFileSync(join(dir, "results", "summary.json"), JSON.stringify(rows));
  const before = readFileSync(join(dir, quizFile), "utf8");
  const result = cliIn(dir, ["save-steps", "results"]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /saved {2}poll\/voting-updates-the-count: 2 steps/);
  assert.match(result.stdout, /skip {3}quiz\/voting-updates-the-count: outcome untrustworthy/);
  const read = (f) => JSON.parse(readFileSync(join(dir, f), "utf8"));
  assert.deepEqual(read(caseFile).steps, caseSteps);
  assert.deepEqual(read(twinFile).steps, [caseSteps[0], { expect: "the count reads 9" }]);
  assert.ok(read(caseFile).goal && read(twinFile).goal);
  assert.equal(readFileSync(join(dir, quizFile), "utf8"), before);
  assert.equal(cliIn(dir, ["validate"]).status, 0);
});

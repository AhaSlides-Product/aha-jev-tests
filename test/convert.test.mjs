import assert from "node:assert/strict";
import { test } from "node:test";
import { convertCases } from "../lib/convert.mjs";
import { lintCaseSet } from "../lib/validate.mjs";

const context = { repo: "stpancras-presenter-app", pr: 1234, sha: "abc1234" };
const automatable = {
  id: "MC-1", priority: "critical", feature: "Poll", title: "Voting updates the presenter count",
  preconditions: "Logged-in presenter on staging", steps: ["Create a poll slide", "Have the audience vote"],
  expected: "the presenter shows 1 vote", evidence: ["screenshot"], needs_human: false, needs_human_reason: null,
};
const human = { ...automatable, id: "MC-2", expected: null, needs_human: true, needs_human_reason: "requires a real card charge" };

test("a needs_human case is kept as a skipped file with its reason, not dropped", () => {
  const files = convertCases([automatable, human], context);
  assert.deepEqual(files.map((f) => f.path), [
    "cases/stpancras-presenter-app/pr-1234/MC-1.json",
    "cases/stpancras-presenter-app/pr-1234/MC-1.must-fail.json",
    "cases/stpancras-presenter-app/pr-1234/MC-2.json",
  ]);
  assert.equal(files[2].scenario.meta.status, "skipped");
  assert.equal(files[2].scenario.meta.skip_reason, "requires a real card charge");
});

test("a converted case runs the case's steps under its cleanup mark and wires the audience tab", () => {
  const [{ scenario }] = convertCases([automatable], context);
  assert.match(scenario.goal, /'JEVT-1234-MC1'/);
  assert.match(scenario.goal, /1\. Create a poll slide\. 2\. Have the audience vote\./);
  assert.match(scenario.goal, /Then check that the presenter shows 1 vote\.$/);
  assert.equal(scenario.tabs.audience.open, "https://audience.dev.ahaslide.com/{join}");
});

test("converter output validates with drafts flagged as warnings only", () => {
  const entries = convertCases([automatable, human], context).map(({ path, scenario }) => ({ file: path, scenario }));
  const problems = lintCaseSet(entries);
  assert.deepEqual(problems.filter((p) => p.level === "error"), []);
  assert.equal(problems.filter((p) => p.message.startsWith("draft")).length, 2);
});

test("a case id that is not MC-<number> is refused before any path is built", () => {
  for (const id of ["../../../../.github/workflows/x", "MC-1/../../x", undefined]) {
    assert.throws(() => convertCases([{ ...automatable, id }], context), /bad case id/, String(id));
  }
});

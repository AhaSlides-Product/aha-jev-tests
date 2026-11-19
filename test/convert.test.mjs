import assert from "node:assert/strict";
import { test } from "node:test";
import { convertCases } from "../lib/convert.mjs";
import { fromPr } from "../lib/run.mjs";
import { lintCaseSet } from "../lib/validate.mjs";

const errorsOf = (entries) => lintCaseSet(entries).filter((p) => p.level === "error");

const context = { repo: "stpancras-presenter-app", pr: 1234, sha: "abc1234" };
const automatable = {
  id: "MC-1", priority: "critical", feature: "Poll", title: "Voting updates the presenter count",
  preconditions: "Logged-in presenter on staging", steps: ["Create a poll slide", "Have the audience vote"],
  expected: "the presenter shows 1 vote", evidence: ["screenshot"], needs_human: false, needs_human_reason: null,
};
const human = { ...automatable, id: "MC-2", title: "Voting updates the presenter count by card", expected: null, needs_human: true, needs_human_reason: "requires a real card charge" };

test("a needs_human case is kept as a skipped file with its reason, not dropped", () => {
  const files = convertCases([automatable, human], context);
  assert.deepEqual(files.map((f) => f.path), [
    "cases/stpancras-presenter-app/poll/voting-updates-the-presenter.json",
    "cases/stpancras-presenter-app/poll/voting-updates-the-presenter.must-fail.json",
    "cases/stpancras-presenter-app/poll/voting-updates-the-2.json",
  ]);
  assert.equal(files[2].scenario.meta.status, "skipped");
  assert.equal(files[2].scenario.meta.skip_reason, "requires a real card charge");
});

test("two cases with the same feature and title in one batch file one case, the first, even with --force", () => {
  const twin = { ...automatable, id: "MC-2", steps: ["Something else"] };
  for (const force of [false, true]) {
    const files = convertCases([automatable, twin], context, [], { force });
    assert.deepEqual(files.map((f) => [f.path, f.action]), [
      ["cases/stpancras-presenter-app/poll/voting-updates-the-presenter.json", "new"],
      ["cases/stpancras-presenter-app/poll/voting-updates-the-presenter.must-fail.json", "new"],
      ["cases/stpancras-presenter-app/poll/voting-updates-the-presenter.json", "keep"],
    ]);
    assert.equal(files[2].scenario.meta.case_id, "MC-1");
    assert.deepEqual(errorsOf(asEntries(files.filter((f) => f.action !== "keep"))), []);
  }
});

test("a converted case runs the case's steps under its cleanup mark and wires the audience tab", () => {
  const [{ scenario }] = convertCases([automatable], context);
  assert.match(scenario.goal, /'JEVT-1234-MC1'/);
  assert.match(scenario.goal, /1\. Create a poll slide\. 2\. Have the audience vote\./);
  assert.match(scenario.goal, /Then check that the presenter shows 1 vote\.$/);
  assert.equal(scenario.tabs.audience.open, "https://audience.dev.ahaslide.com/{join}");
});

test("object steps (action plus data) read as text in the goal, never [object Object]", () => {
  const objectSteps = { ...automatable, steps: [{ action: "Open the Home", data: "https://x.test/home", expected: "it loads" }, { action: "Read the list", data: null, expected: "empty" }] };
  const [{ scenario }] = convertCases([objectSteps], context);
  assert.match(scenario.goal, /1\. Open the Home \(https:\/\/x\.test\/home\)\. 2\. Read the list\./);
  assert.doesNotMatch(scenario.goal, /object Object/);
});

test("convert drafts a TODO purpose right under the title, the same on the case and its must-fail copy", () => {
  const [caseFile, mustFail] = convertCases([automatable], context);
  const keys = Object.keys(caseFile.scenario.meta);
  assert.equal(keys[keys.indexOf("title") + 1], "purpose");
  assert.match(caseFile.scenario.meta.purpose, /^TODO: .*the analysis expects: "the presenter shows 1 vote"$/);
  assert.equal(mustFail.scenario.meta.purpose, caseFile.scenario.meta.purpose);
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

const asEntries = (files) => files.map(({ path, scenario }) => ({ file: path, scenario }));
const later = { repo: "stpancras-presenter-app", pr: 1300, sha: "def5678" };

test("a later PR with the same feature and title is linked into the existing case, not duplicated", () => {
  const existing = asEntries(convertCases([automatable], context));
  existing[0].scenario.goal = "refined by hand";
  const files = convertCases([{ ...automatable, id: "MC-4" }], later, existing);
  assert.deepEqual(files.map((f) => [f.path, f.action]), existing.map((e) => [e.file, "link"]));
  const { scenario } = files[0];
  assert.equal(scenario.goal, "refined by hand");
  assert.deepEqual(scenario.meta.history, [{ pr: 1234, sha: "abc1234", case_id: "MC-1" }, { pr: 1300, sha: "def5678", case_id: "MC-4" }]);
  assert.equal(scenario.meta.mark, "JEVT-1234-MC1");
  assert.deepEqual(fromPr(asEntries(files), 1300).map((e) => e.file), existing.map((e) => e.file));
  assert.deepEqual(convertCases([{ ...automatable, id: "MC-4" }], later, asEntries(files)).map((f) => f.action), ["keep"]);
});

test("--force redrafts a linked case from the new PR but keeps its origin and cleanup mark", () => {
  const existing = asEntries(convertCases([automatable], context));
  const [redraft] = convertCases([{ ...automatable, id: "MC-4", expected: "the presenter shows 2 votes" }], later, existing, { force: true });
  assert.equal(redraft.action, "redraft");
  assert.equal(redraft.path, existing[0].file);
  assert.match(redraft.scenario.goal, /'JEVT-1234-MC1'.*shows 2 votes\.$/);
  assert.deepEqual(redraft.scenario.meta.history.at(-1), { pr: 1300, sha: "def5678", case_id: "MC-4", redrafted: true });
});

test("a feature with nothing to name a folder by is refused before any path is built", () => {
  assert.throws(() => convertCases([{ ...automatable, feature: "../.." }], context), /feature "..\/.." has no letters or digits/);
});

test("convert drafts a 1-2 word area folder and a 2-4 word file name of at most 30 characters, cut at a word boundary", () => {
  const long = { ...automatable, feature: "Rating scale separate-rows layout (new, opt-in)", title: "With the setting on, each Rating scale statement gets its own row" };
  const [caseFile] = convertCases([long, { ...long, id: "MC-2", title: "Present" }], context);
  assert.equal(caseFile.path, "cases/stpancras-presenter-app/rating-scale/with-the-setting-on.json");
  assert.deepEqual([caseFile.scenario.meta.area, caseFile.scenario.meta.short_name], ["rating scale", "with the setting on"]);
  assert.equal(caseFile.scenario.meta.title, long.title);
  const oneWord = convertCases([{ ...long, title: "Present" }], context)[0];
  assert.equal(oneWord.path, "cases/stpancras-presenter-app/rating-scale/present-check.json");
});

test("a later PR still links by feature and title after the area and short name were refined and the files moved", () => {
  const existing = asEntries(convertCases([automatable], context));
  for (const e of existing) {
    Object.assign(e.scenario.meta, { area: "voting", short_name: "presenter count" });
    e.scenario.name = e.scenario.name.replace("voting-updates-the-presenter", "presenter-count");
    e.file = e.file.replace("poll/voting-updates-the-presenter", "voting/presenter-count");
  }
  const files = convertCases([{ ...automatable, id: "MC-4" }], later, existing);
  assert.deepEqual(files.map((f) => [f.path, f.action]), [
    ["cases/stpancras-presenter-app/voting/presenter-count.json", "link"],
    ["cases/stpancras-presenter-app/voting/presenter-count.must-fail.json", "link"],
  ]);
});

test("a --force redraft to skipped removes the old must-fail copy, so no stale ready twin is left", () => {
  const existing = asEntries(convertCases([automatable], context));
  const files = convertCases([{ ...human, id: "MC-4", title: automatable.title }], later, existing, { force: true });
  assert.deepEqual(files.map((f) => [f.path, f.action]), [[existing[0].file, "redraft"], [existing[1].file, "remove"]]);
  const left = asEntries(files.filter((f) => f.action !== "remove"));
  assert.deepEqual(errorsOf(left), []);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { convertCases } from "../lib/convert.mjs";
import { lintCaseSet } from "../lib/validate.mjs";

const manualCase = {
  id: "MC-1", priority: "critical", feature: "Poll", title: "t", preconditions: "Logged-in presenter",
  steps: ["Open home"], expected: "the home page shows", needs_human: false, needs_human_reason: null,
};

function readyPair(edit = () => {}) {
  const entries = convertCases([manualCase], { repo: "stpancras-presenter-app", pr: 7, sha: null }).map(({ path, scenario }) => ({ file: path, scenario }));
  entries[0].scenario.meta.status = "ready";
  entries[1].scenario.meta.status = "ready";
  entries[1].scenario.goal = entries[1].scenario.goal.replace(/TODO.*$/, "the home page is blank.");
  for (const { scenario } of entries) scenario.meta.purpose = "Guards the home page loading.";
  edit(entries);
  return entries;
}

const errors = (entries) => lintCaseSet(entries).filter((p) => p.level === "error").map((p) => p.message);

test("a refined ready pair passes", () => {
  assert.deepEqual(errors(readyPair()), []);
});

test("a must-fail copy may differ from its case only in the unleashOverride flag arm", () => {
  const overridden = readyPair((e) => {
    e[0].scenario.url = "https://presenter.dev.ahaslide.com/apps/home?unleashOverride=some-flag:on";
    e[1].scenario.url = "https://presenter.dev.ahaslide.com/apps/home?unleashOverride=some-flag:off";
  });
  assert.deepEqual(errors(overridden), []);
});

test("each convention break is reported with its reason", () => {
  const cases = [
    ["production start url", (e) => { e[0].scenario.url = "https://presenter.ahaslides.com/apps/home"; }, /schema: \/url must match pattern/],
    ["production step open url", (e) => { e[0].scenario.steps = [{ do: "go", expect: "ok", open: "https://presenter.ahaslides.com/apps/home" }]; }, /schema: \/steps\/0\/open must match pattern/],
    ["ready case without its must-fail", (e) => e.splice(1, 1), /needs a ready must-fail copy/],
    ["must-fail identical to the case", (e) => { e[1].scenario.goal = e[0].scenario.goal; }, /cannot fail/],
    ["ready must-fail still holding the TODO", (e) => { e[1].scenario.goal += " TODO"; }, /still contains a TODO/],
    ["ready case still holding the TODO purpose", (e) => { e[0].scenario.meta.purpose = "TODO: say why"; }, /still has the TODO purpose/],
    ["must-fail guarding a different purpose", (e) => { e[1].scenario.meta.purpose = "Something else."; }, /different meta\.purpose/],
    ["goal without the cleanup mark", (e) => { e[0].scenario.goal = e[0].scenario.goal.replace("JEVT-7-MC1", "X"); }, /never mentions the mark/],
    ["tab url with an uncaptured value", (e) => { e[0].scenario.tabs = { audience: { who: "x", open: "https://audience.dev.ahaslide.com/{code}" } }; }, /nothing captures 'code'/],
    ["step url with an uncaptured value", (e) => { e[0].scenario.steps = [{ do: "go", expect: "ok", open: "https://audience.dev.ahaslide.com/{code}" }]; }, /nothing captures 'code'/],
    ["file in the wrong folder", (e) => { e[0].file = "cases/stpancras-presenter-app/pr-8/t.json"; }, /should live under cases\/stpancras-presenter-app\/poll\//],
    ["file named apart from its scenario", (e) => { e[0].file = e[0].file.replace("/t-check.json", "/MC-1.json"); }, /file name should be 't-check.json'/],
    ["name not taken from the short name", (e) => { e[0].scenario.meta.short_name = "home loads"; }, /name should be 'home-loads', from meta\.short_name/],
    ["short name over 30 characters", (e) => { e[0].scenario.meta.short_name = "presenter dashboard notifications"; }, /is 33 characters as a name: keep it to 30/],
    ["short name of five words", (e) => { e[0].scenario.meta.short_name = "a b c d e"; }, /short_name 'a b c d e' has 5 word\(s\): use 2 to 4/],
    ["area of three words", (e) => { e[0].scenario.meta.area = "poll live results"; }, /area 'poll live results' has 3 word\(s\): use 1 to 2/],
    ["must-fail copy left beside a skipped case", (e) => { Object.assign(e[0].scenario.meta, { status: "skipped", skip_reason: "needs a human" }); }, /must-fail copy is 'ready' but its case is 'skipped'/],
    ["must-fail copy with no case", (e) => e.splice(0, 1), /must-fail copy has no case file beside it/],
    ["history that does not start at the origin", (e) => { e[0].scenario.meta.history[0].pr = 8; }, /history\[0\] must be the origin/],
    ["the same case filed twice", (e) => { e.push(...e.map(({ file, scenario }) => ({ file: file.replace("/t-check", "/t-again"), scenario: { ...scenario, name: scenario.name.replace("t-check", "t-again"), meta: { ...scenario.meta, short_name: "t again" } } }))); }, /duplicates cases\/stpancras-presenter-app\/poll\/t-check\.json \(same repo, feature and title\)/],
    ["must-fail copy dropping the case's flag override", (e) => { e[0].scenario.url = "https://presenter.dev.ahaslide.com/apps/home?unleashOverride=some-flag:on"; }, /overrides other flags than its case/],
    ["must-fail copy forcing another flag", (e) => { e[0].scenario.url = "https://presenter.dev.ahaslide.com/apps/home?unleashOverride=some-flag:on"; e[1].scenario.url = "https://presenter.dev.ahaslide.com/apps/home?unleashOverride=other-flag:off"; }, /overrides other flags than its case/],
    ["must-fail copy forcing the flag to another on arm", (e) => { e[0].scenario.url = "https://presenter.dev.ahaslide.com/apps/home?unleashOverride=some-flag:off"; e[1].scenario.url = "https://presenter.dev.ahaslide.com/apps/home?unleashOverride=some-flag:on"; }, /sets 'some-flag' to 'on'/],
    ["must-fail copy on another start page", (e) => { e[1].scenario.url = "https://presenter.dev.ahaslide.com/apps/settings"; }, /must-fail copy differs in 'url'/],
    ["saved steps ending on an action", (e) => { for (const x of e) x.scenario.steps = [{ do: "click 'Home'", expect: "home opens" }]; }, /last saved step has a 'do'/],
    ["saved steps ending on a key press", (e) => { for (const x of e) x.scenario.steps = [{ key: "Escape", expect: "the drawer closes" }]; }, /last saved step has a 'do', 'key' or 'upload'/],
    ["an upload of a file that is not committed", (e) => { for (const x of e) x.scenario.steps = [{ do: "choose the file input", upload: "fixtures/missing.png", expect: "it shows" }, { expect: "home shows" }]; }, /upload 'fixtures\/missing.png' does not exist/],
    ["an upload from outside fixtures", (e) => { for (const x of e) x.scenario.steps = [{ do: "choose the file input", upload: "fixtures/../package.json", expect: "it shows" }, { expect: "home shows" }]; }, /must be a path under fixtures/],
    ["saved steps on the case only", (e) => { e[0].scenario.steps = [{ expect: "home shows" }]; }, /saved steps on only one/],
    ["must-fail steps that change more than the final expect", (e) => { e[0].scenario.steps = [{ do: "click 'Home'", expect: "home opens" }, { expect: "home shows" }]; e[1].scenario.steps = [{ do: "click 'Help'", expect: "home opens" }, { expect: "home is blank" }]; }, /only the final check's 'expect' may differ/],
    ["mark moved off the origin PR", (e) => { e[0].scenario.meta.mark = "JEVT-8-MC1"; }, /mark should be 'JEVT-7-MC1'/],
  ];
  for (const [label, edit, reason] of cases) {
    const found = errors(readyPair(edit));
    assert.ok(found.some((m) => reason.test(m)), `${label}: got ${JSON.stringify(found)}`);
  }
});

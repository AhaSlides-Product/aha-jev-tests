import assert from "node:assert/strict";
import { test } from "node:test";
import { latestAnalysisComment, parseAnalysisSha, parseManualCases } from "../lib/marker.mjs";

const marker = (json) => `## Regression Test Analysis\n<!-- rta:sha=abc1234 -->\nbody\n<!-- fleet-manual-cases\n${json}\n-->`;

test("an escaped --> inside a value survives, and the last marker wins", () => {
  const body = `${marker('[{"id":"MC-9"}]')}\n${marker('[{"id":"MC-1","title":"a --\\u003e b"}]')}`;
  assert.deepEqual(parseManualCases(body), [{ id: "MC-1", title: "a --> b" }]);
});

test("an empty marker is [] and a missing marker is null, so a skill that never ran is told apart", () => {
  assert.deepEqual(parseManualCases(marker("[]")), []);
  assert.equal(parseManualCases("no marker here"), null);
});

test("the analysed head sha is read from the rta marker", () => {
  assert.equal(parseAnalysisSha(marker("[]")), "abc1234");
  assert.equal(parseAnalysisSha("none"), null);
});

test("the analysis is the newest marker from the analysis author; chatter and other commenters' markers are ignored", () => {
  const comments = [
    { author: "ahaslides-ai", body: marker('[{"id":"MC-1"}]') },
    { author: "ahaslides-ai", body: marker('[{"id":"MC-2"}]') },
    { author: "ahaslides-ai", body: "LGTM" },
    { author: "someone-else", body: marker('[{"id":"MC-3"}]') },
  ];
  assert.equal(latestAnalysisComment(comments, "ahaslides-ai"), comments[1]);
  assert.equal(latestAnalysisComment(comments.slice(3), "ahaslides-ai"), null);
});

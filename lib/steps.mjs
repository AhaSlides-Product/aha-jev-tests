import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const DRIVER_COPY = "driver-scenario.json";
export const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const FIXTURES = join(REPO_ROOT, "fixtures") + sep;

export function fixtureProblem(upload) {
  const path = resolve(REPO_ROOT, upload);
  if (upload.startsWith("/") || !path.startsWith(FIXTURES)) return `upload '${upload}' must be a path under fixtures/, relative to the repo root`;
  if (!existsSync(path)) return `upload '${upload}' does not exist`;
  return null;
}

// The driver takes only absolute upload paths, which a committed case cannot hold.
const withAbsoluteUpload = (step) => (step.upload ? { ...step, upload: resolve(REPO_ROOT, step.upload) } : step);

export function driverInput(file, outDir, mode) {
  const scenario = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  if (!scenario.steps) return { file, mode };
  const { goal, ...withoutGoal } = scenario;
  const copy = join(outDir, DRIVER_COPY);
  writeFileSync(copy, `${JSON.stringify({ ...withoutGoal, steps: scenario.steps.map(withAbsoluteUpload) }, null, 2)}\n`);
  return { file: copy, mode: mode ?? "audit" };
}

function plannedSteps(trace) {
  return trace?.plan?.steps?.length ? trace.plan.steps : null;
}

export function mustFailSteps(caseSteps, mustFailFinal) {
  return [...caseSteps.slice(0, -1), { ...caseSteps.at(-1), expect: mustFailFinal.expect }];
}

export function stepsToSave(row, readTraceAt) {
  if (row.outcome !== "pass") return { skip: `outcome ${row.outcome}, only a pass is saved` };
  const caseSteps = plannedSteps(readTraceAt(row.case_run.out));
  if (!caseSteps) return { skip: "the case run has no planned steps (it already ran from saved steps)" };
  const twinSteps = plannedSteps(readTraceAt(row.must_fail_run.out));
  if (!twinSteps) return { skip: "the must-fail run has no planned steps" };
  return { steps: caseSteps, mustFailSteps: mustFailSteps(caseSteps, twinSteps.at(-1)) };
}

export function withSteps(scenario, steps) {
  const { steps: _old, ...rest } = scenario;
  const entries = Object.entries(rest);
  const at = entries.findIndex(([key]) => key === "goal") + 1 || entries.length;
  return Object.fromEntries([...entries.slice(0, at), ["steps", steps], ...entries.slice(at)]);
}

const sameSteps = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function stepsPairMessage(scenario, mustFail) {
  if (!scenario.steps && !mustFail.steps) return null;
  if (!scenario.steps || !mustFail.steps) return "saved steps on only one of the case and its must-fail copy: save both or delete both";
  const last = (steps) => steps.at(-1);
  const head = (steps) => steps.slice(0, -1);
  const lastFlow = ({ expect, ...flow }) => flow;
  if (sameSteps(head(scenario.steps), head(mustFail.steps)) && sameSteps(lastFlow(last(scenario.steps)), lastFlow(last(mustFail.steps)))) return null;
  return "must-fail copy's steps differ from its case's: only the final check's 'expect' may differ";
}

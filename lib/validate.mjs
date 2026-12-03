import Ajv from "ajv";
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { AREA_WORDS, MUST_FAIL, SHORT_MAX, SHORT_WORDS, TODO, areaDir, caseMark, mustFailPath, slug, wordCount } from "./convert.mjs";
import { fixtureProblem, stepsPairMessage } from "./steps.mjs";

const SCHEMA = JSON.parse(readFileSync(new URL("../schema/scenario.schema.json", import.meta.url), "utf8"));
const checkSchema = new Ajv({ allErrors: true }).compile(SCHEMA);

function problem(file, message, level = "error") {
  return { file, level, message };
}

function schemaProblems(file, scenario) {
  if (checkSchema(scenario)) return [];
  return checkSchema.errors.map((e) => problem(file, `schema: ${e.instancePath || "/"} ${e.message}`));
}

function shortProblem(file, field, value, [min, max]) {
  const words = wordCount(value);
  if (words < min || words > max) return [problem(file, `meta.${field} '${value}' has ${words} word(s): use ${min} to ${max}`)];
  if (slug(value).length > SHORT_MAX) return [problem(file, `meta.${field} '${value}' is ${slug(value).length} characters as a name: keep it to ${SHORT_MAX}`)];
  return [];
}

function nameProblems(file, { meta, name }) {
  const want = `${slug(meta.short_name)}${meta.kind === "must-fail" ? MUST_FAIL : ""}`;
  const out = [];
  if ((meta.kind === "must-fail") !== name.endsWith(MUST_FAIL)) out.push(problem(file, `name '${name}' does not match meta.kind '${meta.kind}': only a must-fail ends in '${MUST_FAIL}'`));
  else if (name !== want) out.push(problem(file, `name should be '${want}', from meta.short_name`));
  if (basename(file) !== `${name}.json`) out.push(problem(file, `file name should be '${name}.json'`));
  return out;
}

function locationProblems(file, scenario) {
  const { meta } = scenario;
  const naming = [...shortProblem(file, "area", meta.area, AREA_WORDS), ...shortProblem(file, "short_name", meta.short_name, SHORT_WORDS)];
  if (naming.length) return naming;
  const folder = areaDir(meta.repo, meta.area);
  const out = nameProblems(file, scenario);
  if (!dirname(file.replaceAll("\\", "/")).endsWith(folder)) out.push(problem(file, `should live under ${folder}/ (the slug of meta.area)`));
  return out;
}

function traceProblems(file, { meta }) {
  const [origin] = meta.history;
  const out = [];
  if (origin.pr !== meta.pr || origin.sha !== meta.sha || origin.case_id !== meta.case_id) out.push(problem(file, "meta.history[0] must be the origin: the same pr, sha and case_id as meta"));
  if (meta.mark !== caseMark(meta.pr, meta.case_id)) out.push(problem(file, `mark should be '${caseMark(meta.pr, meta.case_id)}', tied to the origin PR`));
  if (new Set(meta.history.map((h) => h.pr)).size !== meta.history.length) out.push(problem(file, "meta.history lists a PR twice"));
  return out;
}

function goalProblems(file, scenario) {
  const { meta, goal = "" } = scenario;
  if (meta.status === "skipped") return [];
  const out = [];
  if (meta.status === "draft") out.push(problem(file, "draft: refine the goal, then set meta.status to 'ready' (drafts are not run)", "warning"));
  if (meta.status === "ready" && goal.includes(TODO)) out.push(problem(file, "ready scenario still contains a TODO"));
  if (goal && !goal.includes(meta.mark)) out.push(problem(file, `goal never mentions the mark '${meta.mark}', so cleanup cannot find what it creates`));
  return out;
}

function purposeProblems(file, { meta }) {
  if (meta.status !== "ready" || !meta.purpose.includes(TODO)) return [];
  return [problem(file, "ready case still has the TODO purpose: write one sentence on why the case exists")];
}

const acts = (step) => Boolean(step.do || step.key || step.upload);

function uploadProblems(file, step) {
  if (!step.upload) return [];
  const message = step.do ? fixtureProblem(step.upload) : "an upload step needs a 'do' naming the file input or drop zone";
  return message ? [problem(file, message)] : [];
}

function stepProblems(file, { steps }) {
  if (!steps) return [];
  const last = acts(steps.at(-1)) ? [problem(file, "the last saved step has a 'do', 'key' or 'upload': it must only check (an 'expect')")] : [];
  return [...last, ...steps.flatMap((step) => uploadProblems(file, step))];
}

function uncapturedKeys(url, captured) {
  return [...url.matchAll(/\{(\w+)\}/g)].map(([, key]) => key).filter((key) => !captured.has(key));
}

function captureProblems(file, scenario) {
  const captured = new Set(Object.keys(scenario.capture ?? {}));
  const opens = [
    ...Object.entries(scenario.tabs ?? {}).map(([tab, { open }]) => [`tab '${tab}'`, open]),
    ...(scenario.steps ?? []).flatMap((step, i) => (step.open ? [[`step ${i + 1}`, step.open]] : [])),
  ];
  return opens.flatMap(([where, url]) => uncapturedKeys(url, captured).map((key) => problem(file, `${where} opens {${key}} but nothing captures '${key}'`)));
}

const FLAG_OVERRIDE = "unleashOverride";

function withoutFlagOverride(url) {
  if (typeof url !== "string") return url;
  const parsed = new URL(url);
  parsed.searchParams.delete(FLAG_OVERRIDE);
  return parsed.href;
}

function flagArms(url) {
  if (typeof url !== "string") return new Map();
  const pairs = (new URL(url).searchParams.get(FLAG_OVERRIDE) ?? "").split(",").filter(Boolean);
  return new Map(pairs.map((pair) => [pair.split(":")[0], pair.split(":")[1] ?? ""]));
}

function overrideProblems(file, scenario, mustFail) {
  const caseArms = flagArms(scenario.url);
  const twinArms = flagArms(mustFail.url);
  const sameFlags = caseArms.size === twinArms.size && [...caseArms.keys()].every((flag) => twinArms.has(flag));
  if (!sameFlags) return [problem(file, "must-fail copy overrides other flags than its case: it may only force the case's own flags off")];
  return [...twinArms]
    .filter(([flag, arm]) => arm !== caseArms.get(flag) && arm !== "off")
    .map(([flag, arm]) => problem(file, `must-fail copy sets '${flag}' to '${arm}': a twin may only change a flag's arm to 'off'`));
}

function pairProblems(file, scenario, mustFail) {
  if (scenario.meta.status !== "ready") return [];
  if (!mustFail || mustFail.meta.status !== "ready") return [problem(file, "a ready case needs a ready must-fail copy")];
  const flowOf = (s, key) => (key === "url" ? withoutFlagOverride(s.url) : s[key]);
  const same = (key) => JSON.stringify(flowOf(scenario, key)) === JSON.stringify(flowOf(mustFail, key));
  const out = ["url", "auth", "tabs"].filter((key) => !same(key)).map((key) => problem(file, `must-fail copy differs in '${key}': it must run the same flow`));
  out.push(...overrideProblems(file, scenario, mustFail));
  if (scenario.meta.purpose !== mustFail.meta.purpose) out.push(problem(file, "must-fail copy has a different meta.purpose: it guards the same risk as its case"));
  if (same("goal") && same("assert")) out.push(problem(file, "must-fail copy has the same goal and assert, so it cannot fail"));
  const stepsMessage = stepsPairMessage(scenario, mustFail);
  if (stepsMessage) out.push(problem(file, stepsMessage));
  return out;
}

export function lintScenario(file, scenario) {
  const fromSchema = schemaProblems(file, scenario);
  if (fromSchema.length) return fromSchema;
  return [...locationProblems(file, scenario), ...traceProblems(file, scenario), ...goalProblems(file, scenario), ...purposeProblems(file, scenario), ...stepProblems(file, scenario), ...captureProblems(file, scenario)];
}

export const mustFailFile = mustFailPath;

function twinProblems(file, mustFail, scenario) {
  if (!scenario) return [problem(file, "must-fail copy has no case file beside it: delete it or restore its case")];
  if (scenario.meta.status !== mustFail.meta.status) return [problem(file, `must-fail copy is '${mustFail.meta.status}' but its case is '${scenario.meta.status}': redraft or delete the copy`)];
  return [];
}

function caseFileOf(mustFailFileName) {
  return `${mustFailFileName.slice(0, -`${MUST_FAIL}.json`.length)}.json`;
}

function caseKey({ meta }) {
  return `${meta.repo}\u0000${slug(meta.feature)}\u0000${meta.title}`;
}

function duplicateProblems(entries) {
  const firstFile = new Map();
  return entries
    .filter(({ scenario }) => scenario.meta.kind === "case")
    .flatMap(({ file, scenario }) => {
      const key = caseKey(scenario);
      const first = firstFile.get(key);
      if (!first) return firstFile.set(key, file) && [];
      return [problem(file, `duplicates ${first} (same repo, feature and title): keep one; when the other came from another PR, add that PR to the kept case's meta.history`)];
    });
}

export function lintCaseSet(entries) {
  const byFile = new Map(entries.map((e) => [e.file, e.scenario]));
  const perFile = entries.flatMap(({ file, scenario }) => lintScenario(file, scenario));
  if (perFile.some((p) => p.level === "error")) return perFile;
  const pairs = entries
    .filter(({ scenario }) => scenario.meta.kind === "case")
    .flatMap(({ file, scenario }) => pairProblems(file, scenario, byFile.get(mustFailFile(file))));
  const twins = entries
    .filter(({ scenario }) => scenario.meta.kind === "must-fail")
    .flatMap(({ file, scenario }) => twinProblems(file, scenario, byFile.get(caseFileOf(file))));
  return [...perFile, ...pairs, ...twins, ...duplicateProblems(entries)];
}

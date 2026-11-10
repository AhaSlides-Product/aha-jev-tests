import Ajv from "ajv";
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { MUST_FAIL, TODO, caseMark, featureDir } from "./convert.mjs";

const SCHEMA = JSON.parse(readFileSync(new URL("../schema/scenario.schema.json", import.meta.url), "utf8"));
const checkSchema = new Ajv({ allErrors: true }).compile(SCHEMA);

function problem(file, message, level = "error") {
  return { file, level, message };
}

function schemaProblems(file, scenario) {
  if (checkSchema(scenario)) return [];
  return checkSchema.errors.map((e) => problem(file, `schema: ${e.instancePath || "/"} ${e.message}`));
}

function locationProblems(file, scenario) {
  const { meta, name } = scenario;
  const folder = featureDir(meta.repo, meta.feature);
  const out = [];
  if ((meta.kind === "must-fail") !== name.endsWith(MUST_FAIL)) out.push(problem(file, `name '${name}' does not match meta.kind '${meta.kind}': only a must-fail ends in '${MUST_FAIL}'`));
  if (basename(file) !== `${name}.json`) out.push(problem(file, `file name should be '${name}.json'`));
  if (!dirname(file.replaceAll("\\", "/")).endsWith(folder)) out.push(problem(file, `should live under ${folder}/ (the slug of meta.feature)`));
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

function pairProblems(file, scenario, mustFail) {
  if (scenario.meta.status !== "ready") return [];
  if (!mustFail || mustFail.meta.status !== "ready") return [problem(file, "a ready case needs a ready must-fail copy")];
  const same = (key) => JSON.stringify(scenario[key]) === JSON.stringify(mustFail[key]);
  const out = ["url", "auth", "tabs"].filter((key) => !same(key)).map((key) => problem(file, `must-fail copy differs in '${key}': it must run the same flow`));
  if (scenario.meta.purpose !== mustFail.meta.purpose) out.push(problem(file, "must-fail copy has a different meta.purpose: it guards the same risk as its case"));
  if (same("goal") && same("assert")) out.push(problem(file, "must-fail copy has the same goal and assert, so it cannot fail"));
  return out;
}

export function lintScenario(file, scenario) {
  const fromSchema = schemaProblems(file, scenario);
  if (fromSchema.length) return fromSchema;
  return [...locationProblems(file, scenario), ...traceProblems(file, scenario), ...goalProblems(file, scenario), ...purposeProblems(file, scenario), ...captureProblems(file, scenario)];
}

export function mustFailFile(caseFile) {
  return caseFile.replace(/\.json$/, `${MUST_FAIL}.json`);
}

export function lintCaseSet(entries) {
  const byFile = new Map(entries.map((e) => [e.file, e.scenario]));
  const perFile = entries.flatMap(({ file, scenario }) => lintScenario(file, scenario));
  if (perFile.some((p) => p.level === "error")) return perFile;
  const pairs = entries
    .filter(({ scenario }) => scenario.meta.kind === "case")
    .flatMap(({ file, scenario }) => pairProblems(file, scenario, byFile.get(mustFailFile(file))));
  return [...perFile, ...pairs];
}

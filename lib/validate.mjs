import Ajv from "ajv";
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { TODO } from "./convert.mjs";

const SCHEMA = JSON.parse(readFileSync(new URL("../schema/scenario.schema.json", import.meta.url), "utf8"));
const checkSchema = new Ajv({ allErrors: true }).compile(SCHEMA);
const MUST_FAIL_SUFFIX = ".must-fail";

function problem(file, message, level = "error") {
  return { file, level, message };
}

function schemaProblems(file, scenario) {
  if (checkSchema(scenario)) return [];
  return checkSchema.errors.map((e) => problem(file, `schema: ${e.instancePath || "/"} ${e.message}`));
}

function locationProblems(file, scenario) {
  const { meta } = scenario;
  const expectedName = meta.kind === "must-fail" ? `${meta.case_id}${MUST_FAIL_SUFFIX}` : meta.case_id;
  const out = [];
  if (scenario.name !== expectedName) out.push(problem(file, `name '${scenario.name}' should be '${expectedName}'`));
  if (basename(file) !== `${expectedName}.json`) out.push(problem(file, `file name should be '${expectedName}.json'`));
  if (!file.replaceAll("\\", "/").includes(`cases/${meta.repo}/pr-${meta.pr}/`)) out.push(problem(file, `should live under cases/${meta.repo}/pr-${meta.pr}/`));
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
  if (same("goal") && same("assert")) out.push(problem(file, "must-fail copy has the same goal and assert, so it cannot fail"));
  return out;
}

export function lintScenario(file, scenario) {
  const fromSchema = schemaProblems(file, scenario);
  if (fromSchema.length) return fromSchema;
  return [...locationProblems(file, scenario), ...goalProblems(file, scenario), ...captureProblems(file, scenario)];
}

export function lintCaseSet(entries) {
  const byName = new Map(entries.map((e) => [`${e.scenario.meta?.repo}/${e.scenario.meta?.pr}/${e.scenario.name}`, e.scenario]));
  const perFile = entries.flatMap(({ file, scenario }) => lintScenario(file, scenario));
  if (perFile.some((p) => p.level === "error")) return perFile;
  const pairs = entries
    .filter(({ scenario }) => scenario.meta.kind === "case")
    .flatMap(({ file, scenario }) => pairProblems(file, scenario, byName.get(`${scenario.meta.repo}/${scenario.meta.pr}/${scenario.name}${MUST_FAIL_SUFFIX}`)));
  return [...perFile, ...pairs];
}

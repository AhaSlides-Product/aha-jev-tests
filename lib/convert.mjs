import { relative, resolve, sep } from "node:path";

const PRESENTER_HOME = "https://presenter.dev.ahaslide.com/apps/home";
const AUDIENCE_JOIN = "https://audience.dev.ahaslide.com/{join}";
const AUDIENCE_WORDS = /\b(audience|participant|join|vote|voter|respond|respondent)\b/i;
export const TODO = "TODO";
const CASE_ID = /^MC-[0-9]+$/;
const CASES_ROOT = "cases";

const DEFAULTS = {
  auth: "ahaslides-staging",
  url: PRESENTER_HOME,
  load_ms: 6000,
  settle_ms: 800,
  dismiss: ["Got it", { name: "modal-close-button", url: "/apps/home" }],
};

const AUDIENCE = {
  capture: { join: "Join at: ahaslides\\.com/\\s*(\\w+)" },
  tabs: {
    audience: {
      who: "an audience member on a phone, not logged in; it opens on the join page of the presentation once the presentation is being presented",
      open: AUDIENCE_JOIN,
    },
  },
};

export function caseMark(pr, caseId) {
  return `JEVT-${pr}-${caseId.replace("-", "")}`;
}

export function caseDir(repo, pr) {
  return `${CASES_ROOT}/${repo}/pr-${pr}`;
}

function involvesAudience(manualCase) {
  return AUDIENCE_WORDS.test([manualCase.preconditions, ...manualCase.steps, manualCase.expected].join(" "));
}

function sentence(text) {
  const trimmed = String(text).trim();
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function clause(text) {
  const trimmed = sentence(text);
  return /^[A-Z][a-z]/.test(trimmed) ? trimmed[0].toLowerCase() + trimmed.slice(1) : trimmed;
}

export function caseGoal(manualCase, mark, expectation) {
  const steps = manualCase.steps.map((step, i) => `${i + 1}. ${sentence(step)}`).join(" ");
  return [
    `Starting point: ${sentence(manualCase.preconditions)}`,
    `Start every presentation title you create with '${mark}'.`,
    `Steps: ${steps}`,
    `Then check that ${clause(expectation)}`,
  ].join(" ");
}

function meta(manualCase, context, kind, status) {
  return {
    status,
    kind,
    repo: context.repo,
    pr: context.pr,
    sha: context.sha ?? null,
    case_id: manualCase.id,
    mark: caseMark(context.pr, manualCase.id),
    priority: manualCase.priority,
    feature: manualCase.feature,
    title: manualCase.title,
    expected: manualCase.expected ?? null,
  };
}

function skipReason(manualCase) {
  if (manualCase.needs_human) return manualCase.needs_human_reason || "needs_human with no reason given";
  return manualCase.expected ? null : "no checkable expected result in the analysis";
}

function skippedScenario(manualCase, context, reason) {
  return {
    name: manualCase.id,
    meta: {
      ...meta(manualCase, context, "case", "skipped"),
      skip_reason: reason,
      source_case: manualCase,
    },
  };
}

function runnableScenario(manualCase, context, kind) {
  const mark = caseMark(context.pr, manualCase.id);
  const expectation = kind === "case" ? manualCase.expected : `${TODO}: write an expectation that contradicts "${manualCase.expected}"`;
  return {
    name: kind === "case" ? manualCase.id : `${manualCase.id}.must-fail`,
    ...DEFAULTS,
    ...(involvesAudience(manualCase) ? AUDIENCE : {}),
    goal: caseGoal(manualCase, mark, expectation),
    meta: { ...meta(manualCase, context, kind, "draft"), ...(kind === "case" ? { source_case: manualCase } : {}) },
  };
}

export function convertCase(manualCase, context) {
  const reason = skipReason(manualCase);
  if (reason) return [skippedScenario(manualCase, context, reason)];
  return [runnableScenario(manualCase, context, "case"), runnableScenario(manualCase, context, "must-fail")];
}

function assertCaseId(manualCase) {
  if (!CASE_ID.test(manualCase?.id ?? "")) throw new Error(`bad case id ${JSON.stringify(manualCase?.id)}: expected MC-<number>`);
}

function assertUnderCasesRoot(path) {
  const inside = relative(resolve(CASES_ROOT), resolve(path));
  if (inside.startsWith("..") || inside.startsWith(sep) || inside === "") throw new Error(`refusing to write outside ${CASES_ROOT}/: ${path}`);
}

function scenarioFile(dir, scenario) {
  const path = `${dir}/${scenario.name}.json`;
  assertUnderCasesRoot(path);
  return { path, scenario };
}

export function convertCases(cases, context) {
  cases.forEach(assertCaseId);
  const dir = caseDir(context.repo, context.pr);
  return cases.flatMap((c) => convertCase(c, context)).map((scenario) => scenarioFile(dir, scenario));
}

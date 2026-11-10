import { relative, resolve, sep } from "node:path";

const PRESENTER_HOME = "https://presenter.dev.ahaslide.com/apps/home";
const AUDIENCE_JOIN = "https://audience.dev.ahaslide.com/{join}";
const AUDIENCE_WORDS = /\b(audience|participant|join|vote|voter|respond|respondent)\b/i;
export const TODO = "TODO";
const CASE_ID = /^MC-[0-9]+$/;
export const MUST_FAIL = ".must-fail";
const CASES_ROOT = "cases";
const SLUG_MAX = 60;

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

function slugWords(text) {
  return String(text ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

export function slug(text) {
  const words = slugWords(text);
  let out = words[0]?.slice(0, SLUG_MAX) ?? "";
  for (const word of words.slice(1)) {
    if (out.length + 1 + word.length > SLUG_MAX) break;
    out = `${out}-${word}`;
  }
  return out;
}

function requiredSlug(text, what) {
  const value = slug(text);
  if (!value) throw new Error(`${what} ${JSON.stringify(text)} has no letters or digits to name a file by`);
  return value;
}

export function featureDir(repo, feature) {
  return `${CASES_ROOT}/${repo}/${requiredSlug(feature, "feature")}`;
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

export function draftPurpose(manualCase) {
  const hint = manualCase.expected ? `; the analysis expects: "${manualCase.expected}"` : "";
  return `${TODO}: one sentence on why this case exists (the risk or behaviour it guards), not its steps${hint}`;
}

function meta(manualCase, trace, kind, status) {
  const [origin] = trace.history;
  return {
    status,
    kind,
    repo: trace.repo,
    pr: origin.pr,
    sha: origin.sha,
    case_id: origin.case_id,
    mark: caseMark(origin.pr, origin.case_id),
    priority: manualCase.priority,
    feature: manualCase.feature,
    title: manualCase.title,
    purpose: draftPurpose(manualCase),
    expected: manualCase.expected ?? null,
    history: trace.history,
  };
}

function skipReason(manualCase) {
  if (manualCase.needs_human) return manualCase.needs_human_reason || "needs_human with no reason given";
  return manualCase.expected ? null : "no checkable expected result in the analysis";
}

function skippedScenario(manualCase, trace, name, reason) {
  return {
    name,
    meta: {
      ...meta(manualCase, trace, "case", "skipped"),
      skip_reason: reason,
      source_case: manualCase,
    },
  };
}

function runnableScenario(manualCase, trace, name, kind) {
  const caseMeta = meta(manualCase, trace, kind, "draft");
  const expectation = kind === "case" ? manualCase.expected : `${TODO}: write an expectation that contradicts "${manualCase.expected}"`;
  return {
    name: kind === "case" ? name : `${name}${MUST_FAIL}`,
    ...DEFAULTS,
    ...(involvesAudience(manualCase) ? AUDIENCE : {}),
    goal: caseGoal(manualCase, caseMeta.mark, expectation),
    meta: { ...caseMeta, ...(kind === "case" ? { source_case: manualCase } : {}) },
  };
}

function draftScenarios(manualCase, trace, name) {
  const reason = skipReason(manualCase);
  if (reason) return [skippedScenario(manualCase, trace, name, reason)];
  return [runnableScenario(manualCase, trace, name, "case"), runnableScenario(manualCase, trace, name, "must-fail")];
}

function assertCaseId(manualCase) {
  if (!CASE_ID.test(manualCase?.id ?? "")) throw new Error(`bad case id ${JSON.stringify(manualCase?.id)}: expected MC-<number>`);
}

function assertUnderCasesRoot(path) {
  const inside = relative(resolve(CASES_ROOT), resolve(path));
  if (inside.startsWith("..") || inside.startsWith(sep) || inside === "") throw new Error(`refusing to write outside ${CASES_ROOT}/: ${path}`);
}

function historyEntry(manualCase, context) {
  return { pr: context.pr, sha: context.sha ?? null, case_id: manualCase.id };
}

export function withEntry(history, entry) {
  const at = history.findIndex((h) => h.pr === entry.pr);
  return at < 0 ? [...history, entry] : history.map((h, i) => (i === at ? entry : h));
}

function findCase(existing, dir, title) {
  return existing.find((e) => e.scenario.meta?.kind === "case" && e.scenario.meta.title === title && e.file.startsWith(`${dir}/`));
}

function freeName(dir, title, taken) {
  const base = requiredSlug(title, "title");
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!taken.has(`${dir}/${name}.json`)) return name;
  }
}

function filed(dir, action, taken) {
  return (scenario) => {
    const path = `${dir}/${scenario.name}.json`;
    assertUnderCasesRoot(path);
    taken.add(path);
    return { path, scenario, action };
  };
}

function draftFiles(manualCase, trace, dir, name, action, taken) {
  return draftScenarios(manualCase, trace, name).map(filed(dir, action, taken));
}

function linkFiles(found, existing, entry) {
  const mustFail = existing.find((e) => e.file === found.file.replace(/\.json$/, `${MUST_FAIL}.json`));
  return [found, mustFail].filter(Boolean).map(({ file, scenario }) => ({
    path: file,
    scenario: { ...scenario, meta: { ...scenario.meta, history: withEntry(scenario.meta.history, entry) } },
    action: "link",
  }));
}

function planCase(manualCase, context, { existing, taken, force }) {
  const dir = featureDir(context.repo, manualCase.feature);
  const found = findCase(existing, dir, manualCase.title);
  const entry = historyEntry(manualCase, context);
  if (!found) return draftFiles(manualCase, { repo: context.repo, history: [entry] }, dir, freeName(dir, manualCase.title, taken), "new", taken);
  const { history } = found.scenario.meta;
  if (force) return draftFiles(manualCase, { repo: context.repo, history: withEntry(history, { ...entry, redrafted: true }) }, dir, found.scenario.name, "redraft", taken);
  if (history.some((h) => h.pr === context.pr)) return [{ path: found.file, scenario: found.scenario, action: "keep" }];
  return linkFiles(found, existing, entry);
}

export function convertCases(cases, context, existing = [], { force = false } = {}) {
  cases.forEach(assertCaseId);
  const state = { existing, taken: new Set(existing.map((e) => e.file)), force };
  return cases.flatMap((manualCase) => planCase(manualCase, context, state));
}

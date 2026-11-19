import { dirname, relative, resolve, sep } from "node:path";

const PRESENTER_HOME = "https://presenter.dev.ahaslide.com/apps/home";
const AUDIENCE_JOIN = "https://audience.dev.ahaslide.com/{join}";
const AUDIENCE_WORDS = /\b(audience|participant|join|vote|voter|respond|respondent)\b/i;
export const TODO = "TODO";
const CASE_ID = /^MC-[0-9]+$/;
export const MUST_FAIL = ".must-fail";
const CASES_ROOT = "cases";
const SLUG_MAX = 60;
export const SHORT_MAX = 30;
export const AREA_WORDS = [1, 2];
export const SHORT_WORDS = [2, 4];
const SHORT_FILLER = "check";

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

export function areaDir(repo, area) {
  return `${CASES_ROOT}/${repo}/${requiredSlug(area, "area")}`;
}

export function wordCount(text) {
  return slugWords(text).length;
}

function leadingWords(words, maxWords, maxChars) {
  const out = [];
  for (const word of words.slice(0, maxWords)) {
    if ([...out, word].join("-").length > maxChars) break;
    out.push(word);
  }
  return out;
}

export function draftArea(feature) {
  const words = leadingWords(slugWords(feature), AREA_WORDS[1], SHORT_MAX);
  if (!words.length) throw new Error(`feature ${JSON.stringify(feature)} has no letters or digits to name a folder by`);
  return words.join(" ");
}

export function draftShortName(title, maxChars = SHORT_MAX, maxWords = SHORT_WORDS[1]) {
  const words = leadingWords(slugWords(title), maxWords, maxChars);
  if (!words.length) throw new Error(`title ${JSON.stringify(title)} has no letters or digits to name a file by`);
  return (words.length < SHORT_WORDS[0] ? [...words, SHORT_FILLER] : words).join(" ");
}

function involvesAudience(manualCase) {
  return AUDIENCE_WORDS.test([manualCase.preconditions, ...manualCase.steps.map(stepText), manualCase.expected].join(" "));
}

function stepText(step) {
  if (typeof step === "string") return step;
  return step.data ? `${step.action} (${step.data})` : step.action;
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
  const steps = manualCase.steps.map((step, i) => `${i + 1}. ${sentence(stepText(step))}`).join(" ");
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
    area: trace.area,
    short_name: trace.short_name,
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

function findCase(existing, feature, title) {
  const want = slug(feature);
  return existing.find(({ scenario: { meta: m } }) => m?.kind === "case" && m.title === title && slug(m.feature) === want);
}

function freeShortName(dir, title, taken) {
  const base = draftShortName(title);
  if (!taken.has(`${dir}/${slug(base)}.json`)) return base;
  for (let n = 2; ; n++) {
    const suffix = ` ${n}`;
    const name = `${draftShortName(title, SHORT_MAX - suffix.length, SHORT_WORDS[1] - 1)}${suffix}`;
    if (!taken.has(`${dir}/${slug(name)}.json`)) return name;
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

function draftFiles(manualCase, trace, dir, action, taken) {
  return draftScenarios(manualCase, trace, slug(trace.short_name)).map(filed(dir, action, taken));
}

function staleTwin(found, files, existing) {
  const twin = existing.find((e) => e.file === mustFailPath(found.file));
  if (!twin || files.some((f) => f.path === twin.file)) return [];
  return [{ path: twin.file, scenario: twin.scenario, action: "remove" }];
}

function redraftFiles(manualCase, found, entry, existing, taken) {
  const { meta: m } = found.scenario;
  const trace = { repo: m.repo, area: m.area, short_name: m.short_name, history: withEntry(m.history, { ...entry, redrafted: true }) };
  const files = draftFiles(manualCase, trace, dirname(found.file), "redraft", taken);
  return [...files, ...staleTwin(found, files, existing)];
}

export function mustFailPath(caseFile) {
  return caseFile.replace(/\.json$/, `${MUST_FAIL}.json`);
}

function linkFiles(found, existing, entry) {
  const mustFail = existing.find((e) => e.file === mustFailPath(found.file));
  return [found, mustFail].filter(Boolean).map(({ file, scenario }) => ({
    path: file,
    scenario: { ...scenario, meta: { ...scenario.meta, history: withEntry(scenario.meta.history, entry) } },
    action: "link",
  }));
}

function newFiles(manualCase, context, entry, taken) {
  const area = draftArea(manualCase.feature);
  const dir = areaDir(context.repo, area);
  const trace = { repo: context.repo, area, short_name: freeShortName(dir, manualCase.title, taken), history: [entry] };
  return draftFiles(manualCase, trace, dir, "new", taken);
}

function planCase(manualCase, context, { existing, planned, taken, force }) {
  const twin = findCase(planned, manualCase.feature, manualCase.title);
  if (twin) return [{ path: twin.file, scenario: twin.scenario, action: "keep" }];
  const found = findCase(existing, manualCase.feature, manualCase.title);
  const entry = historyEntry(manualCase, context);
  if (!found) return newFiles(manualCase, context, entry, taken);
  if (force) return redraftFiles(manualCase, found, entry, existing, taken);
  if (found.scenario.meta.history.some((h) => h.pr === context.pr)) return [{ path: found.file, scenario: found.scenario, action: "keep" }];
  return linkFiles(found, existing, entry);
}

export function convertCases(cases, context, existing = [], { force = false } = {}) {
  cases.forEach(assertCaseId);
  const state = { existing, planned: [], taken: new Set(existing.map((e) => e.file)), force };
  return cases.flatMap((manualCase) => {
    const files = planCase(manualCase, context, state);
    state.planned.push(...files.filter((f) => f.action !== "remove").map((f) => ({ file: f.path, scenario: f.scenario })));
    return files;
  });
}

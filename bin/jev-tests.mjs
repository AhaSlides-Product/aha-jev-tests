#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { CONFIG_FILE, configProblems, loadConfig, parallelFor } from "../lib/config.mjs";
import { convertCases } from "../lib/convert.mjs";
import { latestAnalysisComment, parseAnalysisSha, parseManualCases } from "../lib/marker.mjs";
import { browserLease, caseOutcome, casesOnlyOutcome, fromPr, groupBy, inSlots, runScenario, writeSummary } from "../lib/run.mjs";
import { stepsToSave, withSteps } from "../lib/steps.mjs";
import { lintCaseSet, mustFailFile } from "../lib/validate.mjs";

const ORG = "AhaSlides-Product";
const ANALYSIS_AUTHOR = "ahaslides-ai";
const VALUE_OPTIONS = new Set(["--repo", "--pr", "--comment-file", "--out", "--mode", "--parallel"]);
const USAGE = `usage:
  jev-tests convert --repo <stpancras-presenter-app|stpancras-audience-app> --pr <N> [--comment-file <file>] [--force]
  jev-tests validate [<dir|file>...]            (default: cases)
  jev-tests list [<dir|file>...] [--pr <N>]     cases, with every PR they came from
  jev-tests run [<dir|file>...] [--pr <N>] [--cases-only] [--out <dir>] [--mode test|demo] [--parallel <N>]
      parallelism comes from jev-tests.config.json; --parallel overrides it for one run
  jev-tests save-steps <results dir>            save the planned steps of every passed pair into its case files`;

function option(args, name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}

function prOption(args) {
  if (!args.includes("--pr")) return undefined;
  const value = option(args, "--pr");
  if (!/^[1-9][0-9]*$/.test(value ?? "")) throw new Error(`--pr needs a PR number, got ${JSON.stringify(value ?? null)}\n${USAGE}`);
  return Number(value);
}

function positional(args) {
  return args.filter((a, i) => !a.startsWith("--") && !VALUE_OPTIONS.has(args[i - 1]));
}

function jsonFiles(paths) {
  return paths.flatMap((p) => (statSync(p).isDirectory() ? jsonFiles(readdirSync(p).map((f) => join(p, f))) : p.endsWith(".json") ? [p] : []));
}

function loadEntries(paths) {
  return jsonFiles(paths).sort().map((file) => ({ file, scenario: JSON.parse(readFileSync(file, "utf8")) }));
}

function prComments(repo, pr) {
  const out = execFileSync("gh", ["api", "--paginate", `repos/${ORG}/${repo}/issues/${pr}/comments`, "--jq", ".[] | {author: .user.login, body}"], { encoding: "utf8" });
  return out.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function analysisBody(args, repo, pr) {
  const file = option(args, "--comment-file");
  if (file) return readFileSync(file, "utf8");
  const comment = latestAnalysisComment(prComments(repo, pr), ANALYSIS_AUTHOR);
  if (!comment) throw new Error(`no fleet-manual-cases marker from ${ANALYSIS_AUTHOR} on ${repo}#${pr}`);
  return comment.body;
}

function existingCases(repo) {
  const dir = join("cases", repo);
  return existsSync(dir) ? loadEntries([dir]) : [];
}

function writeScenario(path, scenario) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(scenario, null, 2)}\n`);
}

const CONVERT_LOG = {
  new: (f) => `wrote  ${f.path} (${f.scenario.meta.status})`,
  redraft: (f) => `redraft ${f.path} (${f.scenario.meta.status}, --force)`,
  link: (f, pr) => `linked ${f.path} (PR ${pr} added to meta.history)`,
  keep: (f, pr) => `kept   ${f.path} (PR ${pr} already in meta.history; --force redrafts)`,
  remove: (f) => `removed ${f.path} (the redraft has no must-fail copy)`,
};

const CONVERT_WRITE = {
  new: writeScenario,
  redraft: writeScenario,
  link: writeScenario,
  keep: () => {},
  remove: (path) => rmSync(path, { force: true }),
};

function convert(args) {
  const repo = option(args, "--repo");
  const pr = prOption(args);
  if (!repo || !pr) throw new Error(USAGE);
  const body = analysisBody(args, repo, pr);
  const files = convertCases(parseManualCases(body) ?? [], { repo, pr, sha: parseAnalysisSha(body) }, existingCases(repo), { force: args.includes("--force") });
  for (const file of files) {
    CONVERT_WRITE[file.action](file.path, file.scenario);
    console.log(CONVERT_LOG[file.action](file, pr));
  }
  return 0;
}

function selectEntries(args) {
  const paths = positional(args);
  const entries = loadEntries(paths.length ? paths : ["cases"]);
  const pr = prOption(args);
  return pr ? fromPr(entries, pr) : entries;
}

function prList(meta) {
  return meta.history.map((h) => `#${h.pr} ${h.case_id}`).join(", ");
}

function listEntry(file, meta) {
  const indent = " ".repeat(9);
  return `${meta.status.padEnd(8)} ${file}  (${meta.repo} ${prList(meta)})\n${indent}${meta.title}\n${indent}purpose: ${meta.purpose}`;
}

function list(args) {
  const cases = selectEntries(args).filter((e) => e.scenario.meta.kind === "case");
  for (const { file, scenario } of cases) console.log(listEntry(file, scenario.meta));
  console.log(`list: ${cases.length} case(s)`);
  return cases.length ? 0 : 1;
}

function configFileProblems() {
  if (!existsSync(CONFIG_FILE)) return [];
  return configProblems(JSON.parse(readFileSync(CONFIG_FILE, "utf8"))).map((message) => ({ file: CONFIG_FILE, level: "error", message }));
}

function validate(args) {
  const paths = positional(args);
  const problems = [...configFileProblems(), ...lintCaseSet(loadEntries(paths.length ? paths : ["cases"]))];
  for (const p of problems) console.log(`${p.level.padEnd(7)} ${p.file}: ${p.message}`);
  const errors = problems.filter((p) => p.level === "error").length;
  console.log(errors ? `validate: ${errors} error(s)` : "validate: ok");
  return errors ? 1 : 0;
}

async function runPair(entry, mustFail, dir, { casesOnly, ...runOptions }) {
  const caseRun = await runScenario(entry.file, join(dir, entry.scenario.name), runOptions);
  if (casesOnly) return { outcome: casesOnlyOutcome(caseRun), case_run: caseRun, must_fail_note: "not run (--cases-only)" };
  const mustFailRun = mustFail && (await runScenario(mustFail.file, join(dir, mustFail.scenario.name), runOptions));
  return { outcome: caseOutcome(caseRun, mustFailRun), case_run: caseRun, must_fail_run: mustFailRun };
}

async function caseRow(entry, mustFail, outRoot, options) {
  const { meta } = entry.scenario;
  const row = { case: `${basename(dirname(entry.file))}/${entry.scenario.name}`, origin: `${meta.repo}#${meta.pr} ${meta.case_id}`, prs: meta.history.map((h) => h.pr), title: meta.title, purpose: meta.purpose, file: entry.file };
  if (meta.status !== "ready") return { ...row, outcome: meta.status, reason: meta.skip_reason ?? "draft, not run" };
  return { ...row, ...(await runPair(entry, mustFail, join(outRoot, meta.repo, basename(dirname(entry.file))), options)) };
}

function runOptions(args) {
  const parallel = parallelFor(loadConfig(), option(args, "--parallel"));
  return { parallel, mode: option(args, "--mode"), casesOnly: args.includes("--cases-only"), lease: browserLease(parallel) };
}

async function runCases(cases, mustFailOf, outRoot, { parallel, ...options }) {
  const rows = new Map();
  const groups = groupBy(cases, (e) => dirname(e.file));
  console.log(`run: ${cases.length} case(s) in ${groups.length} folder(s), ${parallel} at a time`);
  await inSlots(groups, parallel, async (group) => {
    for (const entry of group) {
      const row = await caseRow(entry, mustFailOf(entry), outRoot, options);
      console.log(`done  ${row.outcome.padEnd(14)} ${row.case}`);
      rows.set(entry.file, row);
    }
  });
  return cases.map((e) => rows.get(e.file));
}

async function run(args) {
  const entries = selectEntries(args);
  if (lintCaseSet(entries).some((p) => p.level === "error")) { console.error("run: fix validate errors first"); return 1; }
  const cases = entries.filter((e) => e.scenario.meta.kind === "case");
  if (!cases.length) { console.error("run: no cases selected"); return 1; }
  const outRoot = option(args, "--out", "results");
  const byFile = new Map(entries.map((e) => [e.file, e]));
  const rows = await runCases(cases, (e) => byFile.get(mustFailFile(e.file)), outRoot, runOptions(args));
  writeSummary(outRoot, rows);
  for (const r of rows) console.log(`${r.outcome.padEnd(14)} ${r.case}  ${r.case_run?.screenshot ? relative(".", r.case_run.screenshot) : r.reason ?? ""}`);
  return rows.some((r) => ["fail", "untrustworthy", "no-verdict", "unconfirmed"].includes(r.outcome)) ? 1 : 0;
}

function traceAt(outDir) {
  const file = join(outDir, "trace.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

function saveSteps(args) {
  const [dir] = positional(args);
  if (!dir) throw new Error(USAGE);
  const rows = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
  let saved = 0;
  for (const row of rows) {
    const found = stepsToSave(row, traceAt);
    if (found.skip) { console.log(`skip   ${row.case}: ${found.skip}`); continue; }
    const twin = mustFailFile(row.file);
    writeScenario(row.file, withSteps(JSON.parse(readFileSync(row.file, "utf8")), found.steps));
    writeScenario(twin, withSteps(JSON.parse(readFileSync(twin, "utf8")), found.mustFailSteps));
    console.log(`saved  ${row.case}: ${found.steps.length} steps`);
    saved += 1;
  }
  console.log(`save-steps: ${saved} of ${rows.length} case(s) saved`);
  return 0;
}

const COMMANDS = { convert, validate, list, run, "save-steps": saveSteps };
const [command, ...args] = process.argv.slice(2);
try {
  if (!COMMANDS[command]) { console.error(USAGE); process.exitCode = 2; } else process.exitCode = await COMMANDS[command](args);
} catch (error) {
  console.error(`jev-tests ${command}: ${error.message}`);
  process.exitCode = 1;
}

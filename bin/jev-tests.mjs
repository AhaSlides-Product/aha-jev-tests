#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { convertCases } from "../lib/convert.mjs";
import { latestAnalysisComment, parseAnalysisSha, parseManualCases } from "../lib/marker.mjs";
import { caseOutcome, casesOnlyOutcome, fromPr, runScenario, writeSummary } from "../lib/run.mjs";
import { lintCaseSet, mustFailFile } from "../lib/validate.mjs";

const ORG = "AhaSlides-Product";
const ANALYSIS_AUTHOR = "ahaslides-ai";
const VALUE_OPTIONS = new Set(["--repo", "--pr", "--comment-file", "--out", "--mode"]);
const USAGE = `usage:
  jev-tests convert --repo <stpancras-presenter-app|stpancras-audience-app> --pr <N> [--comment-file <file>] [--force]
  jev-tests validate [<dir|file>...]            (default: cases)
  jev-tests list [<dir|file>...] [--pr <N>]     cases, with every PR they came from
  jev-tests run [<dir|file>...] [--pr <N>] [--cases-only] [--out <dir>] [--mode test|demo]`;

function option(args, name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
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
};

function convert(args) {
  const repo = option(args, "--repo");
  const pr = Number(option(args, "--pr"));
  if (!repo || !pr) throw new Error(USAGE);
  const body = analysisBody(args, repo, pr);
  const files = convertCases(parseManualCases(body) ?? [], { repo, pr, sha: parseAnalysisSha(body) }, existingCases(repo), { force: args.includes("--force") });
  for (const file of files) {
    if (file.action !== "keep") writeScenario(file.path, file.scenario);
    console.log(CONVERT_LOG[file.action](file, pr));
  }
  return 0;
}

function selectEntries(args) {
  const paths = positional(args);
  const entries = loadEntries(paths.length ? paths : ["cases"]);
  const pr = option(args, "--pr");
  return pr ? fromPr(entries, Number(pr)) : entries;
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
  return 0;
}

function validate(args) {
  const paths = positional(args);
  const problems = lintCaseSet(loadEntries(paths.length ? paths : ["cases"]));
  for (const p of problems) console.log(`${p.level.padEnd(7)} ${p.file}: ${p.message}`);
  const errors = problems.filter((p) => p.level === "error").length;
  console.log(errors ? `validate: ${errors} error(s)` : "validate: ok");
  return errors ? 1 : 0;
}

function runPair(entry, mustFail, dir, { mode, casesOnly }) {
  const caseRun = runScenario(entry.file, join(dir, entry.scenario.name), { mode });
  if (casesOnly) return { outcome: casesOnlyOutcome(caseRun), case_run: caseRun, must_fail_note: "not run (--cases-only)" };
  const mustFailRun = mustFail && runScenario(mustFail.file, join(dir, mustFail.scenario.name), { mode });
  return { outcome: caseOutcome(caseRun, mustFailRun), case_run: caseRun, must_fail_run: mustFailRun };
}

function caseRow(entry, mustFail, outRoot, options) {
  const { meta } = entry.scenario;
  const row = { case: `${basename(dirname(entry.file))}/${entry.scenario.name}`, origin: `${meta.repo}#${meta.pr} ${meta.case_id}`, prs: meta.history.map((h) => h.pr), title: meta.title, purpose: meta.purpose, file: entry.file };
  if (meta.status !== "ready") return { ...row, outcome: meta.status, reason: meta.skip_reason ?? "draft, not run" };
  return { ...row, ...runPair(entry, mustFail, join(outRoot, meta.repo, basename(dirname(entry.file))), options) };
}

function run(args) {
  const entries = selectEntries(args);
  if (lintCaseSet(entries).some((p) => p.level === "error")) { console.error("run: fix validate errors first"); return 1; }
  const outRoot = option(args, "--out", "results");
  const options = { mode: option(args, "--mode"), casesOnly: args.includes("--cases-only") };
  const byFile = new Map(entries.map((e) => [e.file, e]));
  const rows = entries.filter((e) => e.scenario.meta.kind === "case").map((e) => caseRow(e, byFile.get(mustFailFile(e.file)), outRoot, options));
  writeSummary(outRoot, rows);
  for (const r of rows) console.log(`${r.outcome.padEnd(14)} ${r.case}  ${r.case_run?.screenshot ? relative(".", r.case_run.screenshot) : r.reason ?? ""}`);
  return rows.some((r) => ["fail", "untrustworthy", "no-verdict", "unconfirmed"].includes(r.outcome)) ? 1 : 0;
}

const COMMANDS = { convert, validate, list, run };
const [command, ...args] = process.argv.slice(2);
try {
  if (!COMMANDS[command]) { console.error(USAGE); process.exitCode = 2; } else process.exitCode = COMMANDS[command](args);
} catch (error) {
  console.error(`jev-tests ${command}: ${error.message}`);
  process.exitCode = 1;
}

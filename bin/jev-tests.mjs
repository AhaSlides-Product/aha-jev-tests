#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { convertCases } from "../lib/convert.mjs";
import { latestAnalysisComment, parseAnalysisSha, parseManualCases } from "../lib/marker.mjs";
import { caseOutcome, runScenario, writeSummary } from "../lib/run.mjs";
import { lintCaseSet } from "../lib/validate.mjs";

const ORG = "AhaSlides-Product";
const ANALYSIS_AUTHOR = "ahaslides-ai";
const USAGE = `usage:
  jev-tests convert --repo <stpancras-presenter-app|stpancras-audience-app> --pr <N> [--comment-file <file>] [--force]
  jev-tests validate [<dir|file>...]            (default: cases)
  jev-tests run <dir|file>... [--out <dir>] [--mode test|demo]`;

function option(args, name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : fallback;
}

function positional(args) {
  return args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"));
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

function convert(args) {
  const repo = option(args, "--repo");
  const pr = Number(option(args, "--pr"));
  if (!repo || !pr) throw new Error(USAGE);
  const body = analysisBody(args, repo, pr);
  const files = convertCases(parseManualCases(body) ?? [], { repo, pr, sha: parseAnalysisSha(body) });
  for (const { path, scenario } of files) {
    if (existsSync(path) && !args.includes("--force")) { console.log(`kept   ${path} (exists; --force overwrites)`); continue; }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(scenario, null, 2)}\n`);
    console.log(`wrote  ${path} (${scenario.meta.status})`);
  }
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

function caseRow(entry, mustFail, outRoot, mode) {
  const { meta } = entry.scenario;
  const row = { case: `${meta.repo}#${meta.pr} ${meta.case_id}`, title: meta.title, file: entry.file };
  if (meta.status !== "ready") return { ...row, outcome: meta.status, reason: meta.skip_reason ?? "draft, not run" };
  const dir = join(outRoot, meta.repo, `pr-${meta.pr}`);
  const caseRun = runScenario(entry.file, join(dir, meta.case_id), { mode });
  const mustFailRun = mustFail && runScenario(mustFail.file, join(dir, `${meta.case_id}.must-fail`), { mode });
  return { ...row, outcome: caseOutcome(caseRun, mustFailRun), case_run: caseRun, must_fail_run: mustFailRun };
}

function run(args) {
  const entries = loadEntries(positional(args));
  if (lintCaseSet(entries).some((p) => p.level === "error")) { console.error("run: fix validate errors first"); return 1; }
  const outRoot = option(args, "--out", "results");
  const mustFails = new Map(entries.filter((e) => e.scenario.meta.kind === "must-fail").map((e) => [e.file.replace(/\.must-fail\.json$/, ".json"), e]));
  const rows = entries.filter((e) => e.scenario.meta.kind === "case").map((e) => caseRow(e, mustFails.get(e.file), outRoot, option(args, "--mode")));
  writeSummary(outRoot, rows);
  for (const r of rows) console.log(`${r.outcome.padEnd(14)} ${r.case}  ${r.case_run?.screenshot ? relative(".", r.case_run.screenshot) : r.reason ?? ""}`);
  return rows.some((r) => ["fail", "untrustworthy", "no-verdict", "unconfirmed"].includes(r.outcome)) ? 1 : 0;
}

const COMMANDS = { convert, validate, run };
const [command, ...args] = process.argv.slice(2);
try {
  if (!COMMANDS[command]) { console.error(USAGE); process.exitCode = 2; } else process.exitCode = COMMANDS[command](args);
} catch (error) {
  console.error(`jev-tests ${command}: ${error.message}`);
  process.exitCode = 1;
}

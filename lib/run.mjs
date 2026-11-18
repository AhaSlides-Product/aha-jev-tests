import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { driverInput } from "./steps.mjs";

const VERDICTS = new Set(["pass", "fail"]);
export const DRIVER_LOG = "driver.log";

function fleetDir(env) {
  return env.FLEET_DIR || `${env.HOME}/fleet-dispatcher`;
}

export function driverPath(env = process.env) {
  return env.JEV_DRIVER || join(fleetDir(env), "bin/fleet-jev-browser.sh");
}

export function browserLease(parallel, env = process.env) {
  if (env.FLEET_BROWSER_WS && parallel === 1) return null;
  return env.JEV_BROWSER_LEASE || join(fleetDir(env), "bin/fleet-browser.sh");
}

function lastStepShot(step) {
  const action = step.actions?.at(-1);
  return step.check?.screenshot ?? action?.error_screenshot ?? action?.screenshot ?? null;
}

export function readTrace(outDir) {
  const file = join(outDir, "trace.json");
  if (!existsSync(file)) return { verdict: "error", screenshot: null };
  const trace = JSON.parse(readFileSync(file, "utf8"));
  const verdict = VERDICTS.has(trace.verdict) ? trace.verdict : "no-verdict";
  const step = trace.steps.find((s) => s.verdict !== "pass") ?? trace.steps.at(-1);
  const shot = step && lastStepShot(step);
  return { verdict, screenshot: shot ? join(outDir, shot) : null, failed_step: verdict === "pass" ? null : step?.do ?? step?.expect ?? null };
}

function freshOutDir(outDir) {
  mkdirSync(outDir, { recursive: true });
  rmSync(join(outDir, "trace.json"), { force: true });
}

function driverFailure(result, outDir) {
  if (result.error) return result.error.message;
  if (result.status !== 0 && result.status !== 1) return `driver exited with ${result.signal ?? `status ${result.status}`} (see ${join(outDir, DRIVER_LOG)})`;
  return null;
}

function spawnLogged(command, args, logFile) {
  const log = openSync(logFile, "w");
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      closeSync(log);
      resolve(result);
    };
    const child = spawn(command, args, { stdio: ["ignore", log, log] });
    child.on("error", (error) => finish({ error }));
    child.on("close", (status, signal) => finish({ status, signal }));
  });
}

function driverCommand(driver, args, lease) {
  return lease ? [lease, ["run", "--", driver, ...args]] : [driver, args];
}

export async function runScenario(file, outDir, { driver = driverPath(), mode, lease = null } = {}) {
  freshOutDir(outDir);
  const input = driverInput(file, outDir, mode);
  const args = ["run", input.file, "--out", outDir, ...(input.mode ? ["--mode", input.mode] : [])];
  const started = Date.now();
  const result = await spawnLogged(...driverCommand(driver, args, lease), join(outDir, DRIVER_LOG));
  const base = { file, out: outDir, ms: Date.now() - started };
  const failure = driverFailure(result, outDir);
  if (failure) return { ...base, verdict: "error", screenshot: null, failed_step: failure };
  return { ...base, ...readTrace(outDir) };
}

function caseRunOutcome(caseRun) {
  if (caseRun.verdict === "fail") return "fail";
  return caseRun.verdict === "pass" ? null : "no-verdict";
}

export function caseOutcome(caseRun, mustFailRun) {
  const failed = caseRunOutcome(caseRun);
  if (failed) return failed;
  if (mustFailRun?.verdict === "fail") return "pass";
  if (mustFailRun?.verdict === "pass") return "untrustworthy";
  return "unconfirmed";
}

export function casesOnlyOutcome(caseRun) {
  return caseRunOutcome(caseRun) ?? "pass-unchecked";
}

export function fromPr(entries, pr) {
  return entries.filter((e) => e.scenario.meta.history.some((h) => h.pr === pr));
}

export function summaryMarkdown(rows) {
  const lines = ["| case | origin | title and purpose | outcome | case run | must-fail run | case screenshot | must-fail screenshot |", "|---|---|---|---|---|---|---|---|"];
  for (const r of rows) {
    const cells = [r.case, r.origin, `${r.title}<br>${r.purpose}`, r.outcome, r.case_run?.verdict ?? "-", r.must_fail_run?.verdict ?? r.must_fail_note ?? "-", r.case_run?.screenshot ?? r.reason ?? "-", r.must_fail_run?.screenshot ?? "-"];
    lines.push(`| ${cells.join(" | ")} |`);
  }
  return `${lines.join("\n")}\n`;
}

export function writeSummary(dir, rows) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "summary.json"), `${JSON.stringify(rows, null, 2)}\n`);
  writeFileSync(join(dir, "summary.md"), summaryMarkdown(rows));
}

export function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return [...groups.values()];
}

export async function inSlots(groups, limit, runGroup) {
  const queue = [...groups];
  const slot = async () => {
    for (let group = queue.shift(); group; group = queue.shift()) await runGroup(group);
  };
  await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, slot));
}

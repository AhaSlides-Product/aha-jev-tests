import Ajv from "ajv";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const CONFIG_FILE = "jev-tests.config.json";
const DEFAULTS = { parallel: 3 };
const SCHEMA = JSON.parse(readFileSync(new URL("../schema/config.schema.json", import.meta.url), "utf8"));
const checkConfig = new Ajv({ allErrors: true }).compile(SCHEMA);

export function configProblems(config) {
  if (checkConfig(config)) return [];
  return checkConfig.errors.map((e) => `${CONFIG_FILE}: ${e.instancePath || "/"} ${e.message}`);
}

export function loadConfig(dir = ".") {
  const file = join(dir, CONFIG_FILE);
  const config = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const problems = configProblems(config);
  if (problems.length) throw new Error(problems.join("; "));
  return { ...DEFAULTS, ...config };
}

export function parallelFor(config, flag) {
  if (flag === undefined) return config.parallel;
  const override = { ...config, parallel: /^[0-9]+$/.test(flag) ? Number(flag) : flag };
  const problems = configProblems(override);
  if (problems.length) throw new Error(`--parallel ${flag}: ${problems.join("; ").replace(`${CONFIG_FILE}: /parallel `, "")}`);
  return override.parallel;
}

const CASES_MARKER = /<!--\s*fleet-manual-cases\s*([\s\S]*?)-->/g;
const HAS_CASES_MARKER = /<!--\s*fleet-manual-cases/;
const SHA_MARKER = /<!--\s*rta:sha=([0-9a-f]{7,40})\s*-->/;

export function parseManualCases(body) {
  const matches = [...(body ?? "").matchAll(CASES_MARKER)];
  if (!matches.length) return null;
  const cases = JSON.parse(matches.at(-1)[1]);
  if (!Array.isArray(cases)) throw new Error("fleet-manual-cases marker is not a JSON array");
  return cases;
}

export function parseAnalysisSha(body) {
  return (body ?? "").match(SHA_MARKER)?.[1] ?? null;
}

export function latestAnalysisComment(comments, author) {
  return comments.filter((c) => c.author === author && HAS_CASES_MARKER.test(c.body ?? "")).at(-1) ?? null;
}

# aha-jev-tests

Plain-language automated tests for AhaSlides, run by the Jev framework.

## Purpose

When a pull request on `stpancras-presenter-app` or `stpancras-audience-app` is analysed by the
fleet's regression analysis, the analysis posts a PR comment with the manual regression cases no
Playwright spec covers. The comment ends with a machine-readable marker:

```html
<!-- fleet-manual-cases
[{"id": "MC-1", "priority": "critical", "feature": "...", "title": "...", "preconditions": "...",
  "steps": ["..."], "expected": "...", "evidence": ["screenshot"], "needs_human": false, "needs_human_reason": null}]
-->
```

This repo turns every one of those cases into an automated case: a plain-language goal that the
**Jev browser driver** plans, executes and judges on staging. No selectors, no page objects: the case
reads like the manual case it came from, and a reviewer can check it against the PR in a minute.

## Layout

Cases are filed by **feature**, so every case for one part of the product sits in one folder whatever
PR it came from:

```
cases/<product-repo>/<feature>/
  <case>.json              the case (a Jev goal scenario + a `meta` block)
  <case>.must-fail.json    the same flow with a wrong expectation: must FAIL, or the check proves nothing
schema/scenario.schema.json   JSON Schema for a case file
lib/                          marker parsing, conversion, lint rules, run summary
bin/jev-tests.mjs             the CLI: convert, validate, list, run
test/                         unit tests for the toolchain (node:test)
CONVENTIONS.md                how to write a good Jev case (read before adding one)
```

`<feature>` is the kebab-case slug of the manual case's `feature`, `<case>` the slug of its `title`
(both cut at a word boundary at 60 characters; a different title that slugs the same gets `-2`). A
needs_human case is kept as `<case>.json` with `status: skipped` and the reason.

A case file is a valid Jev scenario as it stands: the driver ignores `meta`, which records where the
case came from and its `status` (`draft`, `ready`, `skipped`):

| field | holds |
|---|---|
| `repo`, `pr`, `sha`, `case_id` | the **origin**: the first PR whose analysis produced the case, its analysed head and its `MC-<n>` id |
| `history` | every PR whose analysis produced this case, `{pr, sha, case_id}`, origin first |
| `mark` | the cleanup mark `JEVT-<pr>-MC<n>`, always the origin's, so cleanup never depends on later PRs |
| `purpose` | one sentence on why the case exists (the risk or behaviour it guards, not its steps), right under `title`; `list` and the run summary show it under the title |
| `source_case` | the manual case the goal was last drafted from, as the analysis emitted it |

## Tracing a case back to its PR

```bash
npm run list -- --pr 6800      # every case PR 6800 produced or touched: its file, then its title and purpose
```

When a later PR's analysis has a case with the same `feature` and `title` as an existing one,
`convert` does not write a second file: it appends `{pr, sha, case_id}` to the existing case's
`meta.history` (case and must-fail copy) and leaves the refined goal alone. Re-converting a PR that is
already in the history changes nothing. `--force` redrafts the existing case from the new PR's analysis
(back to `draft`, origin and mark kept, the history entry gets `redrafted: true`); refine and mark it
`ready` again before it runs.

## Requirements

- Node 20 or newer, then `npm ci`.
- To **run** cases: a fleet box (fleet-dispatcher checked out, `FLEET_DIR` set) with the Jev and staging
  login keys in SSM, and the `claude` CLI for the planner. `fleet-browser` gives a pooled headless Chrome.
  `JEV_DRIVER` overrides the driver path (default `$FLEET_DIR/bin/fleet-jev-browser.sh`).

CI (`.github/workflows/validate.yml`) runs the unit tests and `validate` on every PR. It does **not**
run cases against staging: the Jev driver, its keys and the staging login live on fleet boxes, not in
GitHub Actions. Runs happen on a fleet box and their summary goes on the PR.

## How to add the cases of a product PR

```bash
# 1. Convert the analysis comment into draft cases (needs gh auth; only a marker posted by ahaslides-ai is read,
#    case ids must be MC-<number>; --comment-file reads a saved body instead)
npm run convert -- --repo stpancras-presenter-app --pr 5600

# 2. Refine each draft against the product PR (see CONVENTIONS.md):
#    - make the goal concrete and the final check observable; add an `assert` when the DOM shows it
#    - replace the must-fail TODO with a wrong expectation (and a wrong assert)
#    - replace the TODO meta.purpose with one sentence on why the case exists (same on both files)
#    - set meta.status to "ready" on both files
npm run validate

# 3. Run them on staging (one pooled browser for the whole batch)
fleet-browser run -- npm run jev -- --pr 5600 --out results

# 4. Clean up what the run created
MARK=JEVT-5600 "$FLEET_DIR/bin/jev-browser/cleanup-staging.sh" <ISO start time> --delete
```

`run` takes folders or files (default `cases`) and `--pr <N>` keeps only the cases that PR produced.

**Daily and regression runs: `--cases-only`.** The must-fail copy proves a check can fail; that is
needed when a case is written or changed, not on every run. `--cases-only` runs each case alone and
reports a pass as `pass-unchecked`. Run without it after adding or editing a case.

```bash
fleet-browser run -- npm run jev -- --cases-only --out results     # every ready case, no must-fail copies
```

`run` writes `results/summary.md` and `results/summary.json`, one row per case, with its origin
(`repo#pr MC-n`) and its purpose under the title:

| outcome | meaning |
|---|---|
| `pass` | the case passed and its must-fail copy failed |
| `fail` | the case failed: read its screenshot before calling it a product bug |
| `untrustworthy` | the must-fail copy passed too, so the check proves nothing: tighten it |
| `unconfirmed` | the case passed but the must-fail copy gave no verdict |
| `pass-unchecked` | `--cases-only`: the case passed; its must-fail copy was not run, so this is the case verdict only |
| `no-verdict` | the driver could not finish a step (`needs-claude`) or crashed: fix the goal or rerun |
| `draft` / `skipped` | not run (not refined yet / needs a human) |

Each run directory holds `trace.json` and a screenshot per action; the summary names the screenshot of
the failing step (the final one on a pass).

## Proof of concept: stpancras-presenter-app#6800

[PR 6800](https://github.com/AhaSlides-Product/stpancras-presenter-app/pull/6800) (CURE-84) adds a My
Profile switch, "Rating scale results in separate rows". It was picked because it was merged and live
on staging, both of its manual cases were automatable (`needs_human: false`), and together they cross
four surfaces: a profile setting, the editor, presenting and the audience app.

Run on staging on 2026-11-09 with the Jev driver in audit mode:

| case | outcome | case run | must-fail run | what happened |
|---|---|---|---|---|
| MC-1 | `fail` | fail (step 10 of 10) | fail (step 11 of 11) | the editor preview showed one row, "Statement 1", after Content, Pace and Speaker were typed |
| MC-2 | `skipped` | fail (step 12 of 12) | stopped | 'Hide results' is a paid-plan control; the Free agent account has no such option |

MC-1's failure was checked by hand before it was called a finding. The three statements were saved
(read back from the API). With the setting **on**, a statement added in the editor did not reach the
preview until the page was reloaded; with the setting **off**, the same edit updated the preview at
once. So the separate-rows preview does not follow live statement edits: a likely defect in PR 6800,
not a case error. After a reload the rows render correctly.

MC-2 stays in the repo as `skipped` with that reason, so it is not silently dropped.

## Known gaps

- **One login.** The driver's only `auth` is `ahaslides-staging`, the shared agent account on the Free
  plan. A case that needs a paid feature (for example Hide results) cannot run until the driver gains a
  second login; such cases are `skipped` with that reason.
- **No teardown.** A case that changes an account-wide setting leaves it changed; restore it after the
  run (see CONVENTIONS.md, Shared account state).
- **No file upload, no keyboard shortcuts.** The driver clicks, types, scrolls and reloads. A case that
  uploads a file or presses a hotkey stays `skipped`.

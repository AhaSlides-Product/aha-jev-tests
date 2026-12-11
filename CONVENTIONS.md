# Conventions for Jev cases

These rules come from how the Jev browser driver works (fleet-dispatcher `bin/jev-browser/jev-browser.mjs`)
and from what has gone wrong with it on AhaSlides staging. `npm run validate` enforces the ones marked
**(lint)**; the rest are for the author and the reviewer.

## How the driver turns a goal into a verdict

1. A planner model (Opus by default) reads the `goal` and the start page, and writes a list of steps,
   each `{do, expect}`. The last step only checks; it has no action.
2. Jev executes every step: it lists the page's controls, scores each possible click or typed value,
   and takes the best one when it is confident. When it is not, the planner picks.
3. In **audit** mode (the default for a goal scenario) one planner call then reads the page state after
   every step and answers yes or no per step. A `no` fails that step. A scenario `assert` replaces the
   model check on the final step with page JavaScript that must return `true`.
4. The run writes `trace.json` (every pick, score, timing, verdict) and a screenshot per action.

The verdict is `pass`, `fail` or `needs-claude`. `needs-claude` is **not** a result: a step could not
finish (the goal did not match the page, or a click timed out). Read that step in `trace.json`, fix the
goal or rerun; never report it as a product failure.

## Writing a purpose (lint)

`meta.purpose` sits right under `meta.title`: one sentence on **why** the case exists, the risk or
behaviour it guards, in plain words ("Guards against lost votes when results are revealed"), never
its steps. `convert` drafts a TODO; a `ready` case with the TODO is refused, and the must-fail copy
carries the same purpose as its case.

## Writing a goal

- **One observable outcome per case.** The goal ends with exactly one `Then check that ...` sentence: a
  proposition that is true or false from the page. "works correctly" is not checkable; "the Save button
  changes from disabled to enabled" is.
- **Start from a known state.** Say where the run begins and create what the case needs (a fresh
  presentation) instead of relying on data already on the shared account.
- **Name the real labels.** Quote buttons and menus exactly as the product shows them
  (`click 'Present'`), taken from the product PR's diff. Describe forks the page may take
  ("the join page sometimes asks for a name: then type 'Jev tester' and click 'Join now'").
- **Mark what you create (lint).** Every title the case creates starts with its mark
  (`JEVT-<pr>-MC<n>`), so `cleanup-staging.sh` can find and delete it.
- **Prefer an `assert` when the result is readable from the DOM.** It removes model judgement from the
  final check. Read it from text or stable attributes (`data-testid`, roles), never from styling classes
  that a redesign renames.
- **Text cannot judge a picture or a layout.** For a visual result add an `assert` (computed style,
  element size) or say so in the case and keep it human.
- **Keep goals short.** The planner caps a run at 25 actions; a case that needs more is two cases.

## Must-fail copies (lint)

Every ready case has a `<case>.must-fail.json` twin: the same flow (`url`, `auth`, `tabs` identical) with a
deliberately wrong expectation (and a wrong `assert` when the case has one). It **must FAIL**.
For a flag-gated case whose flag is on for everyone on staging, the twin may instead keep the case's
expectation and force the flag off in its start URL (`?unleashOverride=<flag>:off`, the only part of `url` the two may differ in). A case is
only reported `pass` when the case passes and its must-fail copy fails; a passing must-fail means the
check proves nothing and the case is `untrustworthy`.

Run both after you write or change a case. A daily or regression run may use `run --cases-only`, which
skips the twins and reports `pass-unchecked`: a case verdict only, valid while the case and its twin
are unchanged since their last full run.

## Where a case lives (lint)

- `cases/<repo>/<area slug>/<short name slug>.json`: the folder must be the slug of `meta.area`, the
  `name` and file name the slug of `meta.short_name` (`<name>.json`), and only a must-fail copy's name
  ends in `.must-fail`.
- `meta.area` is the product area in 1 or 2 words, `meta.short_name` the case in 2 to 4 words, each at
  most 30 characters as a slug. Name what the case checks (`separate rows on`), not its steps; the full
  wording stays in `title` and `purpose`. `convert` drafts both; refine them with the goal.
- A must-fail copy sits beside its case with the same status; one whose case is missing or has
  another status is refused.
- `meta.history[0]` is the origin (`meta.pr`, `meta.sha`, `meta.case_id`), no PR appears twice, and the
  `mark` is `JEVT-<origin pr>-MC<origin n>`.
- Moving a case to another area or renaming it: change `meta.area` or `meta.short_name` and move both
  files (and their `name`); `history` keeps the PRs, and `convert` still links later PRs by `feature`
  and `title`.
- Cases in one area folder run in order; different folders run in parallel (README, Parallel runs).
  Put cases that touch the same account setting in the same area.

## Safety (lint)

- Start, tab and step `open` URLs are staging only: `presenter.dev.ahaslide.com` and `audience.dev.ahaslide.com`.
  The `ahaslides-staging` login is the shared agent account; it must never touch production.
- The driver never clicks Delete, Pay, Purchase, Checkout, Publish or Unsubscribe unless a step asks for
  it. A case that needs a real payment, an emailed code or a physical device stays `skipped` with the
  reason (the analysis marks it `needs_human`).

## Shared account state

Every case runs as the one shared staging agent account. The driver has no teardown step, and the
planner skips tidy-up steps the goal does not ask for. So a case that changes an account-wide setting
(a My Profile switch, a language, a plan) says so in its goal ("turn on ... (if it is already on, leave
it on)"), never assumes the opposite state, and the person running it restores the setting afterwards.
Prefer data the case creates itself (a new presentation) over account state.

## Cases that sign up a new account

A case that needs a brand-new account starts logged out (no `auth`) on `/pages/register` and carries
hand-written `steps` (see `cases/stpancras-presenter-app/sign-up/`), because three things are out of
the planner's reach:

- **A new email on every run.** A check step's `assert` types
  `qa.ahaslides+<mark>-<Date.now()>@gmail.com` into the email field. That address pattern also skips
  reCAPTCHA on sign-up (`RegisterV3.vue`).
- **The submit and its wait.** After a click, Jev judges the busy button or loading screen as "not
  done", and the run stops. So one check step's `assert` clicks the sign-up button once, then keeps
  returning false (retried for up to 10 s) until the form is gone from the page, not just the URL. A
  second check step follows it with the same condition. Word each `expect` for what the page showed
  BEFORE that step's `assert` ran: the end-of-run audit judges a check step from the page state taken
  before its `assert`, so the first step still sees the filled-in form, and only the second sees the
  page after it.
- **A browser language.** The driver sets no locale (`newContext` gets no `locale`), so the pooled
  Chrome always reports English. An `assert` overrides `navigator.language` in the page and reopens
  the sign-up page inside the app (to `/pages/login`, then 1.5 s later back to `/pages/register`,
  because two pushes in one tick do not remount it). This covers what the presenter reads
  (`navigator.language`), but not the `Accept-Language` header.

Each run leaves one new staging account and one presentation behind. The JEVT mark cleanup cannot
find them, because it runs as the shared agent account.

## Status lifecycle

| status | meaning | run? |
|---|---|---|
| `draft` | written by `convert`, not yet reviewed against the product | no (validate warns) |
| `ready` | goal refined, must-fail written, ran green at least once | yes |
| `skipped` | needs a human (reason in `meta.skip_reason`), kept so nothing is silently dropped | no |

## Reading a failure

A `fail` can be the page disagreeing with a stale goal. Open the failing step's screenshot (the run
summary names it) and the step in `trace.json` before calling it a product bug. Common causes: a tip or
modal covering the control (add it to `dismiss`), a label that changed in the product PR, or an
expectation the analysis worded more strongly than the product behaves.

## Saved steps (lint)

`steps` are the planner's plan of the goal, saved so later runs skip the Opus planning call. Jev
still executes every step, Opus still gives second opinions and audits once at the end, and an
`assert` still replaces the model check on the last step.

- **How they are saved.** Run the pair, then `npm run save-steps -- <results dir>`: for each pair whose
  outcome is `pass`, the case run's planned steps go into the case file, and the same steps go into
  the must-fail copy with only the final check's `expect` replaced by the must-fail run's own planned
  one. Rerun the pair and keep the steps only if the case still passes and the must-fail still fails.
- **How they run.** `run` writes a copy of the case without `goal` into the run folder
  (`driver-scenario.json`) and runs it in audit mode (unless `--mode` is given). `goal` stays in the
  file as the readable intent.
- **The rules.** The last step has no `do`; the must-fail copy's steps equal its case's except the
  last `expect`; both files have steps or neither.
- **Re-plan** after changing the goal or when the product flow moved: delete `steps` from both files.

## Uploads and key presses

The planner writes only clicks, typing, scrolls and reloads, so a case that uploads a file or presses a key
carries hand-written `steps` (keep `goal` as the readable intent; do not delete these steps to re-plan):

- `{"key": "Escape", "expect": "..."}` presses a key or chord (`Shift+Enter`), or a list in order, on
  whatever has focus.
- `{"upload": "fixtures/logo.png", "do": "Choose the file input ...", "expect": "..."}` sets a committed file.
  The path is relative to the repo root and under `fixtures/` (lint); `run` makes it absolute for the driver.
  Keep fixtures small and made for the test.

## Modes

- **audit** (default): cheapest reliable verdict; one planner audit at the end.
- **test** (`--mode test`): the planner checks every step and the run stops at the first wrong one.
  Use it while refining a goal.
- **demo** (`--mode demo`) then `fleet-jev-browser.sh replay <out>/trace.json --out <video-dir>`: a
  video for a human, no model calls in the replay.

## Staging hygiene

After a run, delete what it created:

```bash
MARK=JEVT-<pr> "$FLEET_DIR/bin/jev-browser/cleanup-staging.sh" <ISO start time> --delete
```

`<pr>` is each case's origin PR (`meta.pr`), not the PR you ran it for; for a run over several origins
use `MARK=JEVT-`.

Rerun until it prints `matched 0`.

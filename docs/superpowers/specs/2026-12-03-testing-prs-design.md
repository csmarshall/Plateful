# Design: testing and best-practice PRs for Plateful

## Intent

Contribute to [YwVeEiS/Plateful](https://github.com/YwVeEiS/Plateful) (AGPL-3.0, one maintainer) with small, reviewable PRs that improve testing and engineering practice. The project drives real machines, and the code that does so is among the least tested. Work is tracked in the fork `csmarshall/Plateful`, umbrella issue #6.

## Goals

Five PRs, built and reviewed on the fork tonight (2026-12-03), then sent upstream one at a time as the owner approves each. Upstream merging is the maintainer's call and is not part of "done".

Order and content (fork issue numbers):

1. **CI (#1).** New workflow on `pull_request` and pushes to `main` and `develop`: backend `pytest -q`, frontend `npm ci && npm test` and `npm run build`. Read-only token permissions. Python 3.12 to match the Docker image. Existing `docker.yml` is untouched.
2. **Moonraker tests (#3).** Tests for `app/printers/moonraker.py` against a fake Moonraker: state normalization, discovery, the offline transition, job upload and start (including the U1 tool mapping), pause/resume/cancel, and the control commands, especially bounds on temperature and movement.
3. **Backend gaps (#2).** `pytest-cov` in dev requirements, a coverage report in CI, and tests for `gcode.py`, `backup.py`, `push.py`, `cameras.py` and `slicer.py` where they can run without the Orca engine, a camera or the network. No coverage threshold that fails the build.
4. **Frontend tests (#4).** More `node --test` tests for pure logic in `frontend/src/lib`. No new test framework or dependency.
5. **Contributor hygiene (#5).** A ruff config limited to real errors (`E9`, `F`) with its CI step and the few fixes it requires (three unused imports today), `CONTRIBUTING.md` with the test commands, and PR and issue templates.

## Non-goals

- Bambu MQTT/FTPS fakes. #3 stays open for them after the Moonraker PR; there is no Bambu hardware to check against.
- New printer support (upstream issue 5).
- Type checking, Dependabot, release or Docker changes.

## Anti-goals

These would make the work a failure even if it passes:

- A repo-wide reformat or style churn, or translating the German comments.
- Tests that restate the implementation and assert nothing a user cares about.
- Behavior changes slipped into a test PR. A real bug found by a test gets its own fork issue and its own small fix PR, offered separately; the owner is told.
- Flaky tests: no real sleeps, network or printers.
- Large PRs a single maintainer cannot review in one sitting (aim under about 400 changed lines; split if more).

## Constraints

- Each PR branches from and targets upstream `develop` (where upstream topic PRs are merged) and stands alone. Where two PRs touch the same file (the CI workflow, dev requirements), the later one is written to be rebased once the earlier merges; a PR that needs the workflow when it does not yet exist upstream leaves the CI step out and says so.
- Before upstream, each PR is proven in GitHub Actions on the fork. For PRs 2 to 5 that means a throwaway fork branch combining PR 1 with the change.
- Nothing goes upstream (PR, issue, comment) without the owner approving that specific item.
- Upstream-facing text is English, plain, and says the work is human-directed and AI-assisted.
- The `tracking` branch holds planning documents only and never goes upstream.
- No automated or agent-run command heats or moves a real printer.

## Approaches

- **A. Independent PRs, CI first (chosen by the owner).** Each can be merged or rejected alone. Later PRs show no upstream checks until CI merges.
- **B. Stacked PRs.** All get checks, but one rejection forces rebasing everything above it.
- **C. Ask the maintainer first, send only CI.** Politest, but much less is sent tonight.

## Decisions made on the how (Claude's calls)

- Fake Moonraker is an in-process `httpx.MockTransport` installed on the adapter's client: no sockets, no new dependency. It records requests so tests can assert the exact G-code and endpoints sent.
- Fake responses follow Moonraker's documented shapes and the fields the adapter reads. This proves the adapter agrees with our model of Moonraker, not with a real printer. To narrow that gap, the owner may capture read-only responses (`/printer/objects/list`, `/printer/objects/query`, `/server/webcams/list`) from the Klipper printer to use as fixtures, with hosts and identifiers scrubbed. Optional: the PR does not wait for it, and says which fixtures are real.
- New test files use pytest as the existing ones do, without adding async plugins unless unavoidable.

## Baseline (main at b04447f, measured before the switch to develop; macOS, Python 3.12)

Backend 105 tests pass, 60% line coverage (`moonraker.py` 10%, `gcode.py` 17%, `cameras.py` 20%, `push.py` 32%, `backup.py` 36%, `slicer.py` 48%). Frontend 8 tests pass after `npm ci`. These figures depend on Snapmaker Orca being installed locally: with it hidden, the design reviewer measured 98 passed, 7 skipped, 55% total (`slicer.py` 22%, `userprofiles.py` 52%, `catalog.py` 57%). Expect Linux CI to look like that, and quote CI numbers, not local ones, in PR text. Linux CI results are not yet known.

## Left to the builder

Test file layout, fixture design, workflow job layout and action versions, which cases within each module, and the wording of templates and `CONTRIBUTING.md`.

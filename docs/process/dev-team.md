# Dev team process (draft playbook, future independent development skill)

Goal: point it at a project, give it a work queue, and reviewed PRs come out.

## Roles

| Role | Agent / model | Does | Never does |
|---|---|---|---|
| Orchestrator | main session | Talks to the human, approves, sends anything upstream, shows results | Build the facets itself |
| SDM | general-purpose, Sonnet | Splits the queue, writes briefs, spawns the others, tracks issues and the run log, returns DECISIONS NEEDED | Write product code, talk to the human, open files |
| SDE | impl-s | Builds one work item test-first in its own worktree | Push, touch other worktrees |
| Tester | impl-s | Independently proves the tests can fail (break the code, expect red), checks flakiness, runs the full suite | Fix product code; revert every mutation |
| SrSDE | rev-s | Reviews the diff against the design | Edit |

## Per work item

1. SDM writes a brief: deliverable, worktree path, scope, stop condition.
2. SDE builds. 3. Tester verifies. 4. SrSDE reviews.
5. Findings go back to the SDE; after a second failed round, stop and report. Record each failed round with `condense_dispatch.py escalate <agent> <reason>`.
6. SDM commits, pushes the branch to the fork, confirms CI there, drafts the upstream PR text.
7. Orchestrator shows the human; the upstream PR is opened only on approval of that item.

## Gates (human)

Design approval; base branch; each upstream PR; anything touching real hardware.

## Inputs a skill will need

Repo and fork, base branch (detect from merged PR history, not the default branch), work queue (issues), test commands, off-limits actions, design doc.

## Lessons

- Check where upstream actually merges PRs before choosing a base: here the default branch is `main` but changes land in `develop`.
- Measure the baseline without locally installed tools that CI will not have.
- Nested sub-agents work: an SDM sub-agent can dispatch impl-s/rev-s, wait with Yield, and resume a finished agent with SendMessage using its id.
- A CI work item needs its own proof of failure on the real runner: push a throwaway branch with a deliberately failing test, open a draft PR in the fork, confirm red, close it. The tester cannot push, so the manager does this.
- Tell reviewers and testers to use absolute paths and no compound `cd` commands; a deny rule can refuse a whole compound command and lose the checks in it.
- `git worktree add -b <branch> <dir> origin/<base>` sets the upstream remote as the tracking branch; unset it at once so a bare push cannot target upstream.
- Check runner facts (OS image behind `ubuntu-latest`, preinstalled tools, language version quirks) with a reviewer before trusting a locally green workflow.
- Every fix round gets its own rev-s pass; the manager reading the diff, or green CI, does not replace review (PM note).
- The builder's own "I broke it and it went red" check is weak: independent mutation passes found large gaps both times. Ask the builder up front to cover direction, order, bounds and each guard clause, not only happy-path breakage.
- Auto mode refuses runtime downloads (Node tarballs) in reviewer agents. If a claim depends on another runtime version, have the builder record the exact versions run.
- zsh does not word-split `$VAR` used as a command; write `gh ... -R owner/repo` out in full.
- Run tester AND reviewer on the first build before sending anything back, then send one combined fix list. Sending tester findings back first (items 3 and 4) used up one of the two rounds, and the reviewer's first look then stopped the item. Items 2 and 5, batched or run together, got through.
- Reviewers who attach a ready patch or exact assertions make the single fix round far more likely to land.
- For test-only work, the first brief should demand: assert every argument crossing a boundary (query strings, command flags, auth bytes), make fakes honour the request and match real library object behaviour, and cover every guard clause. These were the repeat misses.
- Cost control: for a small final fix, a fresh builder with an exact list (59k) was far cheaper than resuming a builder whose context had grown past 140k. Give the manager a token budget at the start so it can plan rounds against it.
- A two-round stop rule needs "round" defined as build plus both verifications; the PM can then authorize one more.

## PM loop (orchestrator, unattended runs)

- A recurring session cron (every 30 minutes) checks the SDM's claims against the remote, confirms nothing reached upstream, reports tokens, and appends to a log. It never asks a question; decisions are parked. Delete it when the queue ends.
- Set a token budget at launch. This run: 600k output; used 504k for four of five items.

## Gaps to close in the skill

- After a permission denial, tell every later brief not to attempt the same thing. Here the same download was attempted by several agents.
- State read boundaries in briefs, not only write boundaries.
- Enforce the round limit and the re-review rule mechanically; both slipped once.

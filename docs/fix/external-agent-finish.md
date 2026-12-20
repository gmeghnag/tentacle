# fix/external-agent-finish — The end of an external agent's run: nothing of the person's touched, no work lost, a true report

> **Status:** execution (round 3 reviewed: approve)
> **Branch:** `fix/external-agent-finish`
> **Size:** M · **Blast:** cross-module (the harness worktree's end and the report every reader shows; no protocol or persistence change) · **Suited:** strong model + fresh-context Review
> **Changelog:** `changelog.d/external-agent-finish.fixed.md`

## Context

*— claude-opus-5-5, 2026-12-20*

An external agent (Claude Code, …) runs in a worktree tentacle makes at `<repo>/.tentacle/worktrees/harness-<id>`, on branch `harness/<id>`, over a baseline commit that holds the person's uncommitted state at the start. At the end, `finishWorktree` (`packages/agent/src/harness/worktree.ts:288` on `main`) runs `git add -A` and `git commit` **in the worktree folder**, so git finds its repository through the worktree's `.git` file and its `HEAD`. Both are files the agent can rewrite during the run. The end also decides "nothing was done" from the index alone (`diff --cached --stat <baseline>`). The two findings below were measured on `main` in the sixth review of `fix/compiled-autoload` (docs/fix/compiled-autoload.md, «What is left»).

1. **The end commits wherever the agent pointed the worktree.** The agent writes `gitdir: <repo>/.git` into the worktree's `.git`, or `ref: refs/heads/main` into the record's `HEAD`. tentacle's `add -A` and commit then run on the person's repository. The result: a new commit on `main`, the person's index replaced, `harness/<id>` without the work, and a report saying `Changes committed on branch harness/<id>`.
2. **Work deleted or misreported.**
   - The agent commits, then goes back to the baseline: the index equals the baseline, so `removeWorktree` deletes the branch and the worktree, and the work with them, without a word.
   - The agent only commits: the report says "Changes left uncommitted".

**The promise:** at the end of a run, nothing of the person's (branches, HEAD, index, files) has changed because of TENTACLE, no work of the agent is lost, and the report says what is really there. The same end serves a run that finishes, is stopped by the person, fails, or hits its limit.

**Repro** (2026-12-20, lab `.tentacle/tmp/external-agent-finish/`, HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL in the lab): `packages/agent/test/harness-finish.test.ts`, run on `main`'s `worktree.ts` before any edit. Its output is in Execution.

## Implementation

*— claude-opus-5-5, 2026-12-20*

### Load-bearing assumption

Committing with `GIT_DIR=<record>`, `GIT_COMMON_DIR=<common>`, `GIT_WORK_TREE=<worktree>` and `GIT_INDEX_FILE=<a file of ours>` gives a fixed set of writes, whatever the agent left in `.git` or `HEAD`. The commands are `read-tree`, `add -A`, `write-tree`, `commit-tree`, then `update-ref refs/heads/harness/<id> <new> <old>`. They write objects and that one ref, and only if the ref still holds `<old>`.

Proven in the lab with plain git, after rewriting both the `.git` file and the record's `HEAD` to the person's `main`:

- `harness/x` got the change;
- the person's `main`, index and `HEAD` were unchanged;
- a second `update-ref` with a stale old value was refused.

The probe script is in Execution.

### Preconditions

- The record is `<common>/worktrees/harness-<id>`. `refusePrepared` (`worktree.ts:131`) guarantees the name was free, so `git worktree add` used exactly it.
- Every own git command already goes through `runOwnGit` (`packages/core/src/git.ts`). Location variables passed in `env` are kept unless `apart` is set (`git.ts:172`). Its configuration listing runs with the same env, so it lists the record's configuration.
- The settings and link refusals at the end (`worktree.ts:296`–`:297`) stay as they are.
- One string reaches every reader: `child.ts` builds `worktreeNote` and appends it to the report on every exit. The paths are the normal end (including a person's stop, `cancelled`, and the token limit, `max_token_budget`), `failRun` (failure, hang guard, disconnect), and the unanswered question. The model, the panel and the phone show that report, or `subagentFailureResult`'s "Partial output" (`core/src/agent-jobs.ts:100`), which carries the same text. No other code renders a worktree outcome (searched: `Changes committed`, `uncommitted`, `WorktreeOutcome`).

### Design

**Construction, not a check:** the end never runs git through the worktree's `.git` or the record's `HEAD`. Every command names the record, the common directory, the work tree and the index explicitly (`finishEnv`). The only write that can matter is `update-ref refs/heads/harness/<id> <new> <expected old>`, which git refuses if the branch moved. Objects alone change nothing of the person's.

**The facts are read first** (no write). `SnapshotWorktree` now carries `gitDir` (the record) and `commonDir`, taken at creation.

- **Same record:** the worktree's `.git` still says `gitdir: <record>`, and the record's `commondir` still leads to `<common>`.
- **HEAD:** symbolic to `refs/heads/harness/<id>`, symbolic to another branch, or detached.
- **In the middle of something:** `MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `rebase-merge/` or `rebase-apply/` in the record.
- **The commits:** the tip of `harness/<id>` (T), the HEAD commit (H), and the run's commits found only in a reflog (the record's `HEAD` log and the branch's log, minus what the baseline and the tip already contain).
- **The files:** the work tree as a tree (W), built in a temporary index of ours, and only when the record is ours and nothing is in the middle.

**One decision**, from the facts:

| facts | tentacle writes | removes |
|---|---|---|
| not the record it made (`.git` or `commondir` rewritten), or HEAD on a branch that does not contain the baseline (e.g. the person's `main`) | nothing | nothing |
| a merge, rebase, cherry-pick or revert left in the middle | nothing | nothing |
| HEAD on another branch that contains the baseline (the agent's own branch), or detached away from the baseline | nothing | nothing |
| HEAD on `harness/<id>`, files differ from H | one commit over T, `update-ref` with old = T | nothing |
| HEAD on `harness/<id>` or detached at the baseline; T = H = baseline; W = the baseline's tree; no run commit in a reflog | nothing | worktree, then `harness/<id>` deleted with old = baseline |
| otherwise (commits on the branch; commits only in a reflog) | nothing | nothing |

**The report:** `summary`, one sentence built by one pure function (`finishSummary`). It names the branch where the work is, the number of commits over the baseline, whether tentacle added the last one, the commit a reflog alone holds, or why nothing was written. Then it says what is kept and where. It is followed by `git diff --stat <baseline> <what is kept>`, when that can be computed safely. `child.ts` prints `summary` and the diffstat on every exit. A thrown error that is not a `SubagentFailure` now also goes through `failRun`, so its report keeps the sentence.

**A change between the check and the write:** HEAD, the `.git` file and the record's index are never used to write. If the branch moves, `update-ref` is refused, nothing else is written, and the summary says so. A dangling object is left behind; git's gc removes it.

### Files

- `packages/agent/src/harness/worktree.ts`: `SnapshotWorktree.{gitDir, commonDir}`, `finishEnv`, the facts, the decision, `finishSummary`, and a `removeWorktree` that deletes the branch only with the expected old value.
- `packages/agent/src/harness/child.ts`: print `summary`; send an unexpected throw through `failRun`.
- Tests:
  - new `packages/agent/test/harness-finish.test.ts`;
  - `harness-worktree-life.test.ts` and `harness-worktree.test.ts` (the existing ones stay);
  - `subagent-harness.test.ts`: each exit carries the sentence.
- `changelog.d/external-agent-finish.fixed.md`.

### Failure modes

- **The branch moved between read and write:** refused by `update-ref`, reported, nothing else written.
- **The record deleted by the agent:** not ours, so nothing is written or removed.
- **A git command fails while reading:** keep everything, and the summary says it could not tell.
- **A huge worktree:** `add -A` into a temporary index rehashes it once; this was already the cost on `main`.
- **A reflog the agent emptied:** its commits are then not seen. That is the agent destroying its own work, not tentacle.

### Tests

Red on `main`'s code first (the branch starts at `main`). Each case asserts the person's `main`, `HEAD` and index bytes, the branch tips, what is kept, and the exact sentence:

- `.git` rewritten; `HEAD` → `main`;
- commits only; commits and more changes;
- commits then `checkout --detach <baseline>`; commits then `reset --hard <baseline>`;
- its own branch;
- a merge left in the middle; a rebase left in the middle;
- amend of the baseline;
- the branch moved at `update-ref` (a spy).

The whole-life table (`harness-worktree-life.test.ts`) must stay green, and it is also run against `main`. Mutations: remove each guard and its case goes red.

## Execution

*— claude-opus-5-5, 2026-12-20*

**Repro on `main` before any edit** (the branch starts at `main`; lab env). `harness-finish.test.ts` had 11 of 12 red. The defect itself showed in the assertions:

- `.git` rewritten: the person's `main` moved (`85506229…` → `3b5232db…`), their index changed, and `status` went from `A  p.txt` to `M a.txt`;
- `reset --hard`: the worktree was gone, with the work.

**Probe of the load-bearing assumption** (plain git, lab): with `GIT_DIR`, `GIT_COMMON_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` explicit, after rewriting both `.git` and `HEAD` to `main`, the sequence `read-tree`, `add -A`, `write-tree`, `commit-tree`, `update-ref <ref> <new> <old>` gave this:

```
update-ref with right old: ok
CAS with stale old: refused
harness/x has a.txt: changed
person main unchanged: yes
person index unchanged: yes
person HEAD unchanged: yes
```

**As built:**

- `packages/agent/src/harness/worktree.ts`:
  - `SnapshotWorktree.gitDir`/`commonDir` (`:69`), taken at creation;
  - `finishSummary` (`:356`), pure;
  - `inTheMiddle` (`:396`) and `sameRecord` (`:412`), read as files;
  - `finishWorktree` (`:441`): every command runs with the explicit env. The only ref write is `update-ref … <old>` (`:539`). Removal happens only when `nothing` holds (`:564`), and deletes the branch with the old value expected (`:236`). After the commit, the worktree's own index follows its new HEAD.
- `GitRunner` takes an `env`; `DEFAULT_GIT` merges it over the identity.
- `packages/agent/src/harness/child.ts`: one note on every exit (`:233`). An unexpected throw now goes through `failRun` (`:549`), so its report keeps the sentence.

**Drift from Implementation:**

- The settings and link refusal keeps its round-6 sentence (`kept`), which is now also `summary`.
- "HEAD on its own branch" requires the branch to hold the baseline. A branch that does not (the person's `main`) is treated as not ours.
- A git failure while saving reads `a git command failed while tentacle looked at or saved the run's work (…)`. The words `(in git's reflog)` and `the command git …` were chosen so that `core`'s guard test does not take them for a git command line (no exemption added).

**What the person reads**, one sentence (pinned word for word in `harness-finish.test.ts`), then the diffstat:

| case | sentence (shortened) |
|---|---|
| commits only | `The run's work is on branch harness/<id>: 1 commit over the baseline, made by the run (worktree at …)` |
| commits + more changes | `… 2 commits over the baseline, the last made by tentacle from the changes left in the worktree …` |
| commits, then detached at the baseline | `… made by the run; the worktree's HEAD is detached at <sha> and nothing was removed …` |
| commits, then `reset --hard` | `The run made commits and then went back to the baseline: its last commit, <sha>, is kept only in the worktree's history (in git's reflog), so nothing was removed …` |
| its own branch | `The run worked on its own branch agent-work: 1 commit over the baseline, and changes left uncommitted in the worktree; tentacle committed and removed nothing …` |
| amend of the baseline | `… the branch no longer holds the baseline commit (the run rewrote it, for instance with amend or rebase), made by the run …` |
| `.git` rewritten | `Not committed: the worktree's .git no longer points to the record tentacle made, so tentacle wrote and removed nothing; the run's files are kept as they are in the worktree at …, and branch harness/<id> is at <sha> …` |
| HEAD → `main` | `Not committed: the worktree's HEAD was pointed at branch main, which does not hold the run's baseline, so …` |
| merge / rebase in the middle | `Not committed: a merge (rebase) was left in the middle in the worktree, so …` |
| the branch moved before the write | `Not committed: branch harness/<id> moved while tentacle was saving the run's changes, so tentacle wrote and removed nothing else; …` |
| nothing done | nothing; worktree, record and branch removed |

**For the reset case**, I decided to keep the worktree and its branch and name the commit. The commit lives in the worktree's reflog, which git keeps 30 days for an unreachable entry. tentacle adds no ref of its own for it, because that would be a new name in the person's repository that nobody asked for (an owner question below).

**Every exit pinned** (`subagent-harness.test.ts`): finish, stopped by the person, token limit, failure (hang guard), unexpected throw. Each one's report or "Partial output" carries the sentence and the diffstat, and never the old lines. Every reader (model, panel, phone) shows that report.

**Red, then green:**

- On `main`'s `worktree.ts` + `child.ts`: 16 red (all of `harness-finish` but "nothing done", and the 5 exits).
- The whole-life table (`harness-worktree-life.test.ts`) passes 19 of 19 both on `main`'s code and now.
- After the fix: 13 + 5 green.

**Which guard holds alone** (each removed, one at a time, then restored):

| removed | red |
|---|---|
| explicit git dir / work tree / index | `.git` and HEAD rewritten right before tentacle's `add` (the person's index and `main` changed) |
| the `.git` check | its sentence only: the person's state stays untouched by construction |
| HEAD's branch must hold the baseline | its sentence only, same |
| `update-ref` old value | the branch moved: the late commit overwritten |
| the reflog | `reset --hard`: work removed |
| in the middle | merge, rebase |
| the catch of an unexpected throw | its exit |

No test reads source text.

**Gate** (2026-12-20, macOS arm64, no lab at the same time): `bun run test` 29386 pass, 29 skip, 0 fail. Typecheck (`NODE_OPTIONS=--max-old-space-size=8192`) and lint are clean, and `bun run compile` passes with its smoke.

**Real build**, with a stand-in `claude` that commits `made.txt` itself, leaves `left.txt`, and exits with no result (so the failure path), and no model spending (a local fake model server). The report said `The run's work is on branch harness/<id>: 2 commits over the baseline, the last made by tentacle from the changes left in the worktree (…)`, followed by `left.txt | 1 +`, `made.txt | 1 +`. The branch holds `harness run <id>`, `the agent's commit` and `harness baseline`. The person's `main` and status are unchanged. In a run cut by the terminal (the pty killed), the end ran during shutdown with the same result on disk.

**Home check:** after every lab, `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder were identical to before.

**Not verified:** a real external agent (stand-in only); Windows and Linux; a removal racing a branch move (the old value is expected, but there is no test); a reflog the agent emptied itself.

**Questions for the owner:**

1. In the reset case, should tentacle also pin the lost commit with a ref of its own (e.g. `refs/harness/<id>/lost`), so that it survives gc beyond the reflog's 30 days?
2. When the agent works on its own branch and leaves uncommitted changes, should tentacle commit them on top of that branch (it holds the baseline), or keep them in the worktree as now?

## Review

*— claude-opus-5-5, 2026-12-20. Fresh context on this task, but the same model as the executor and the reviewer who found these defects: shared blind spots are possible.*

**Verdict: REQUEST-CHANGES.** The explicit `GIT_DIR`/`GIT_WORK_TREE`/`GIT_INDEX_FILE` construction holds against a rewritten `.git`, `HEAD`, `gitdir` or `commondir`. Reset, its own branch, a detach, an operation left in the middle and a nested repository are all reported truly. But two writes still follow what the run left in git's own files, and one of them moves the person's `main`.

### Findings

1. **HIGH — a symbolic ref `harness/<id>` → `main` gets tentacle's commit onto the person's `main`** (`packages/agent/src/harness/worktree.ts:539`, and `:503`). The run replaces `refs/heads/harness/<id>` with `ref: refs/heads/main` (the file, or `git symbolic-ref`), loose or next to packed refs. Then `rev(ref)` reads `main`'s tip as T, and HEAD is "on `harness/<id>`". The worktree's files differ from `main`'s tree: they always do, since the baseline holds the person's uncommitted state. So tentacle makes a commit and `update-ref refs/heads/harness/<id> <new> <T>` follows the symbolic ref: **the person's `main` moves**, even when the run changed nothing at all. The report says `The run's work is on branch harness/t1: the branch no longer holds the baseline commit …`. Measured three ways: with no work, with work, and with packed refs. The fix is `update-ref --no-deref` (and `rev-parse` on the ref file without following), or refusing when `harness/<id>` is a symbolic ref.
2. **MEDIUM — a link at the record's `index` gets the person's index replaced** (`worktree.ts:544`). After its commit, tentacle runs `read-tree` with `GIT_INDEX_FILE=<record>/index`. git's lock file follows a symbolic link, so a link from there to `<repo>/.git/index` writes the person's index. Measured: the person's `git status` went from `M a.txt`, `A p.txt` to `M a.txt`, `AD made.txt`, `A p.txt`. The fix is to skip that step when the file is not a regular file, or to write through a lock of tentacle's own.
3. **LOW — `git stash` is reported as nothing.** The run stashes its work (`stash -u`): the files, branch and HEAD are at the baseline and no HEAD reflog entry is a commit, so the worktree and the branch are removed and the report is silent. The work is now only in the person's `refs/stash` (shared by every worktree), listed as `WIP on harness/t1`. It is not lost, but it is kept without a word (`:564`).
4. **LOW — a deleted worktree folder is misreported** (`worktree.ts:454`). The run commits and then removes its folder. The settings check fails on `realpath`, and the sentence says "everything the run did is kept as it is in the worktree at <path>", a folder that is gone. The commit is on `harness/<id>`, which the sentence names.

### What holds (module, lab: HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL in the lab folder; the person's branches, HEAD, index, files and stash compared byte for byte)

| the run did | result |
|---|---|
| plain change; commit; nothing | committed / reported / all removed; the person's state the same |
| `.git` file → elsewhere (tests), record `gitdir` rewritten, `commondir` rewritten to the same place | true sentence or a correct commit, the person's state the same |
| a filesystem link `harness/<id>` → `refs/heads/main` | git does not follow it as a ref: the person's state the same |
| commit then `reset --hard`; `branch -f` back to the baseline | kept, the commit named from the reflog |
| its own branch from `other` (without the baseline); detached at `other` | not committed, kept, true sentence |
| a cherry-pick or `rebase-apply` left in the middle | not committed, kept |
| a nested repository | committed as a gitlink, worktree kept |
| reflog expired after `reset --hard` | removed: the run destroyed its own record, as the doc says |

The whole-life table (`harness-worktree-life.test.ts`: ordinary, root through a link, linked worktree, submodule, linked worktree of a submodule, global filter) passes in the gate. `child.ts` puts the one sentence on every exit (pinned for finish, stop, limit, failure and an unexpected throw). It is the only reader of the outcome I found.

### Gate

2026-12-20, macOS arm64, no attack at the same time. The first `bun run test` had 1 fail, `queue.test.tsx` (a TUI steering test, not touched, passes alone 4/4); the rerun: 29386 pass, 29 skip, 0 fail. Typecheck, lint and `bun run compile` with its smoke: clean.

**Home check:** `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder are the same before and after the lab.

**Not verified:** a real external agent; whether its own permission rules let it write `.git/refs` or the record (the attacks wrote the files directly, as a `git symbolic-ref` in its worktree would); a write racing the end while it runs; Windows and Linux.

## Execution — round 2 (the review's findings)

*— claude-opus-5-5, 2026-12-20*

**Measured first** (lab: HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL in the lab folder, git 2.54). `harness/x` was made a symbolic ref to `main`: loose, with `main` packed, and as the chain `harness/x` → `link` → `main`. The results were the same in all three:
- A plain `update-ref ref new old` moves `main`.
- `update-ref --no-deref ref new old`, with `main`'s tip as the old value, is accepted. It replaces the symbolic ref with a plain one, and `main` does not move.
- `update-ref --no-deref -d ref <baseline>` is refused, and `main` stays.
- `symbolic-ref -q` names the last target.

So `--no-deref` alone keeps `main` safe. It does not keep the report true, so tentacle also checks first.

**What changed** (`packages/agent/src/harness/worktree.ts`):

1. **Symbolic refs (finding 1).**
   - Before anything else, `symbolic-ref -q refs/heads/harness/<id>`. If it is symbolic, that branch is no longer tentacle's. Nothing is written or removed, and the sentence says what it points to: the new `FinishPlace.pointsTo` is used in place of a followed tip.
   - The same check runs on a branch of the agent's own that HEAD is on.
   - The commit's `update-ref` and the removal's delete both use `--no-deref`, with the old value expected. This covers a symbolic ref made after tentacle looked.
   - The branch for the sentence is read from the shared git folder, and a symbolic ref is not followed.
   - At creation, the branch is deleted on failure only if `checkout -b` made it, with `--no-deref`. The old `branch -D` deleted a `harness/<id>` of the person's that was already there and made `checkout -b` fail.
   - `worktree prune` is gone from the clean-up: it also drops the records of the person's other worktrees whose folders are missing, for instance on a disconnected drive.
2. **Links in the record and in the worktree (finding 2).** Every file the end writes or removes:
   - **The record's index.** git no longer writes it. tentacle builds the index in its own scratch folder, writes a fresh file of its own in the record (`wx`, which never goes through a link), and renames it over `index`. The rename replaces a link and never follows it. Before that, the record must be `<common>/worktrees/harness-<id>`, and neither folder may be a link (`recordIsReal`, also checked in `sameRecord`). The write is still needed: a stale index would make a later `git commit` in the kept worktree undo the run's files.
   - **The loose ref** (`refs/heads/harness/<id>`). git writes it through a lock and a rename, which never follow a link. Each folder on the way must still be a real folder.
   - **The branch's history file** (`logs/refs/heads/harness/<id>`) **and `logs/HEAD` in the record.** git appends to these through a link. Each must be a plain file or absent, and each folder on the way a real folder (`linkOnTheWay`). Otherwise nothing is written or removed, and the sentence says which.
   - **Removal** no longer uses `worktree remove`. tentacle runs `update-ref --no-deref -d` with the baseline expected, then deletes the record and the folder with Node's `rm`, each checked to be a real folder first. `rm` deletes a link and does not follow it.
   - **Objects** (`<common>/objects`) are outside the record and the worktree, and are not guarded: see Not verified.
3. **The stash (finding 3).** `SnapshotWorktree.stash` holds the stash list's commits at creation (`log -g refs/stash`). At the end, entries not in that list were made during the run. If the run left nothing else, nothing is removed, and the sentence gives the count and the latest entry. The person's own earlier stash does not count.
4. **A deleted folder (finding 4).** If the folder is gone, the sentence says so and names the branch's tip, and it does not say that files are kept there.

**Owner's decisions (2026-12-20), written here:**
1. No ref of tentacle's for a commit that is only in the reflog. Keeping the worktree and saying so is enough.
2. No commit of leftovers onto the agent's own branch. They stay in the worktree, as reported.

**Red, then green** (`harness-finish.test.ts`, 16 new):
- On round 1's code, 12 red: the symbolic ref with work and without, packed with a chain, symbolic at the write, symbolic at the delete, the agent's own branch symbolic, the person's existing `harness/<id>` at creation, a link at the index, the two history files, the stash, and the deleted folder.
- Green after the fix, with 1 more: the record folder moved out and a link left in its place.
- Neighbours, green before and after: packed refs with work and with nothing, and the person's earlier stash with nothing done. The whole-life table (ordinary, linked worktree, submodule, …) and the agent's own branch (c5) are unchanged.

**Each guard red alone** (removed one at a time, then restored):

| removed | red |
|---|---|
| symbolic check on `harness/<id>` | symbolic with work, without work, packed and chain |
| `--no-deref` on the commit | symbolic at the write: the other branch moved |
| `--no-deref` on the delete | symbolic at the delete: the other branch deleted |
| symbolic check on HEAD's own branch | its sentence |
| index by rename | the person's index replaced |
| links on the way | both history files: the person's file appended to |
| stash before and after | stash: removed silently |
| folder gone | its sentence |
| branch made at creation | the person's `harness/<id>` deleted |
| the record is a real folder | the record moved out: the index written there |

No test reads source text.

**Gate** (2026-12-20, macOS arm64, no lab at the same time; test, typecheck, lint and compile run in parallel):
- `bun run test` was run 3 times. Each run gave 29401 pass, 29 skip and 1 fail, and the failing test was a different one each time, never in a file this branch touches:
  - `config/first-run` (a real-server port probe);
  - `agent/status-line-request`;
  - `client/send-now`.

  Each of these passes 3 of 3 alone.
- Typecheck (`NODE_OPTIONS=--max-old-space-size=8192`) and lint are clean.
- `bun run compile` passes with its smoke.

**Home check:** after the probe, the tests and the mutations, `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder are the same as before.

**Not verified:**
- A link at a folder of `<common>/objects` (an object written there would land outside).
- A swap during the end's own run, between tentacle's check and its write: the agent has exited, but a process it left behind could still race.
- Windows and Linux.
- A real external agent.

## Review of round 2

*— claude-opus-5-5, 2026-12-20 (fresh context, adversarial, commit `8a2c90570`)*

### Verdict: REQUEST-CHANGES

One finding tells the person something false. Nothing of the person's is lost or changed by tentacle in any case tried.

### Findings

1. **MEDIUM (false report) — a stash the PERSON makes during the run is reported as the run's** (`packages/agent/src/harness/worktree.ts:685-729`). The stash list is shared by every worktree of the repo. Repro: the run does nothing; meanwhile the person runs `git stash` in their own checkout. The end says "The run put its changes in git's stash list (1 new entry, the latest 6f1b11f456f2) and left nothing else". The entry is the person's (`WIP on main`), not the run's. No data is touched (the worktree is kept), but the sentence is false. Fix idea: count only new entries whose first parent is a commit of `harness/<id>` (the baseline or later), or whose message names the harness branch; report the others as "the stash list changed outside the run", or not at all.

### Nits (no data loss, nothing false)

- `packed-refs` is not in `linkOnTheWay` (`worktree.ts:498`). If the agent packs its ref and turns `<common>/packed-refs` into a link to a file outside that parses as packed-refs, `update-ref --no-deref -d` (`:734`) rewrites the target through the link (it loses the `harness/<id>` line). The agent must craft the target file itself; the person's files are not reachable this way by chance.
- In the "nothing" case the folder is removed with its git-ignored files (`:744`), so an agent's report written only to an ignored path (e.g. `out/report.md`) is gone with no word. Same as `main` (`git worktree remove --force`); the agent's work, not the person's.
- HEAD symbolic to `refs/stash` is reported as "its own branch `refs/stash`" (`:425`). True in substance (commits kept, nothing deleted), odd wording.

### What holds (module, lab: HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL in the lab folder; the person's branches, tags, HEAD, index, files and a victim file compared byte for byte)

- The four round-1 attacks: `harness/<id>` symbolic to `main` (with and without work), a chain of symbolic refs (`mid` → `main`), symbolic to a tag — never committed, the person's refs the same, the sentence says the branch is no longer plain and where it points. Record `index` and `index.lock` as links to the person's index — committed, the person's index the same. A stash made by the run — a true "stash" sentence, kept. A deleted folder — a true "gone" sentence.
- Neighbours: HEAD symbolic to `main` or to a tag; HEAD, `logs/HEAD`, `logs/refs/heads/harness/<id>`, the `logs` folder, the `refs` folder and the record folder as links — each refused with a true sentence, nothing written. A plain run committed; an empty run fully removed; a packed `harness/<id>` handled.
- The branch is deleted only with its expected old value and `--no-deref`; `removeWorktree` deletes it only when tentacle made it.

### Gate (alone, not with the attacks)

- `bun run test`: 29401 pass, 29 skip, 1 fail — `packages/cli/test/workspace-mount.test.ts` (a 5 s timeout under load, untouched by this branch); alone: 128 pass, 0 fail. (A first run, cut by a planned stop of the Mac, had 16 loopback/network fails in untouched files.)
- `tsc` (NODE_OPTIONS=--max-old-space-size=8192): exit 0. `bun run lint`: exit 0. `bun run compile`: ok, smoke ok.
- Home: `~/.gitconfig` sha256 and the list of names in the home folder the same before and after every lab.

### Not verified

A real external agent; a race with a second process during the end; linked worktrees, submodules and ordinary runs beyond the suite's life test; Windows and Linux; real git-lfs.

## Execution — round 3 (review of round 2)

*— claude-opus-5-5, 2026-12-20*

**Measured first.** The lab used HOME, XDG_CONFIG_HOME and GIT_CONFIG_GLOBAL in the lab folder. One entry was stashed in the run's worktree and one in the person's checkout. Their `refs/stash` reflog lines differ only in the subject (`On harness/x: …` against `On main: …`) and in the commits. The identity is the same. Both of these fields can be written by anyone in the repository: the person can stash on a detached `harness/<id>`, and the agent can write any message. So nothing proves who made an entry.

**What changed** (`packages/agent/src/harness/worktree.ts`):

1. The stash sentence says only what is known: "git's stash list has N new entries since the run began (up to three, then …); they may be the run's or made elsewhere in this repository …". The worktree is kept, and no diffstat is given from an entry that may not be the run's.
2. `<common>/packed-refs` is in `linkOnTheWay`: a link there means nothing is written or removed, and the sentence says so.
3. If the worktree's HEAD points to a ref outside `refs/heads/`, such as `refs/stash`, it is "not a branch". Nothing is written, and it is never called the run's own branch.

**Red, then green** (`harness-finish.test.ts`):
- On round 2's code, 5 red:
  - the person stashes in their checkout during a run that does nothing;
  - two new entries;
  - `packed-refs` as a link to a file outside (rewritten through the link);
  - HEAD symbolic to `refs/stash`;
  - the run's own stash, with its sentence changed.
- 33 of 33 green after the fix.
- Each new guard, removed alone, is red: the `packed-refs` walk (the outside file is rewritten) and the HEAD-not-a-branch check (the sentence was "its own branch `refs/stash`").
- Neighbours unchanged and green: the person's earlier stash with nothing done (removed as usual), packed refs with work and with nothing, the agent's own branch, and the whole-life table.

**Debt (left as on `main`):** in the "nothing" case the worktree folder is removed together with files git ignores (for instance a report the agent wrote only to an ignored path), and the report does not say so.

**Gate** (2026-12-20, no lab at the same time; the parts run in parallel):
- `bun run test`: 29406 pass, 29 skip, 0 fail.
- Typecheck (`NODE_OPTIONS=--max-old-space-size=8192`) and lint are clean.
- `bun run compile` passes with its smoke.

**Home check:** `~/.gitconfig` sha256 `9a7f8708…7a4e` and the 135 names in the home folder are the same before and after the lab.

## Review of round 3

*— claude-opus-5-5, 2026-12-20 (fresh context, adversarial, commit `9db93ed83`, only the commits after `1a5554188`)*

### Verdict: APPROVE

The round-2 finding and its nits are fixed; nothing else changed (the diff touches only `worktree.ts`, its test and this doc).

### Checked

- **The stash sentence is true in every case tried.** It now says the entries are new and "may be the run's or made elsewhere" (`worktree.ts:433-437`), never that the run made them. Lab: the person stashes during an empty run → that sentence, worktree kept, the person's refs/status the same; the person stashes during a run with work → committed as usual, stash not mentioned; the person pops an old entry → no new entry, empty run removed.
- **The packed-refs check does not stop an ordinary run.** Repos with packed refs (`pack-refs --all` before the run), and an agent running `git gc` inside the worktree: work committed, empty run fully removed, the person's branches, tags, HEAD and status the same. A link in its place is refused (the executor's test).
- **HEAD outside `refs/heads/`** (e.g. `refs/stash`) is now `notOurs` with a true sentence (`:662-667`), before any write.

### Gate (the full suite is repeated at the merge)

Harness tests: 307 pass, 0 fail (12 files) + `subagent-harness` 23 pass. `tsc` (8 GB) exit 0. `bun run lint` exit 0.

### Not verified

A real external agent; a race with a second process during the end; Windows and Linux; real git-lfs.

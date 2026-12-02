<p align="center">
  <img src="assets/icon.png" alt="groundhog" width="128">
</p>

<h1 align="center">groundhog</h1>

<p align="center">
  <b>Hand over a spec in the evening. Find every ticket done, or explained, in the morning.</b>
</p>

<p align="center">
  <a href="https://github.com/lucas-devries/groundhog/actions/workflows/checks.yml"><img src="https://github.com/lucas-devries/groundhog/actions/workflows/checks.yml/badge.svg" alt="Checks"></a>
  <a href="https://www.npmjs.com/package/groundhog-cli"><img src="https://img.shields.io/npm/v/groundhog-cli" alt="npm"></a>
  <img src="https://img.shields.io/badge/node-%E2%89%A5%2024-339933?logo=nodedotjs&logoColor=white" alt="Node ≥ 24">
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey" alt="macOS | Linux">
  <img src="https://img.shields.io/badge/agent-Claude%20Code-d97757" alt="Claude Code">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT license"></a>
</p>

<p align="center">
  <img src="assets/readme/board.svg" alt="An animated run of groundhog over a spec with four tickets: the board with the groundhog, the progress of the run, the tickets with their state and the transcript; the third ticket fails a check, is green in its second attempt, and the run ends with a pull request" width="780">
</p>

groundhog is a local CLI that works through the tickets of a spec one by one, unattended. You give it the issue number of a spec, or several to run one after another, or pick them from the ready specs. It answers a few questions up front, and then it runs [Claude Code](https://claude.com/claude-code) headless on one ticket after another.

Agents don't judge their own work here. **groundhog's engine is plain code with no LLM in it.** It picks the next ticket, checks the result itself and decides alone whether a ticket is done.

- **Deterministic:** the next ticket comes fresh from the tracker, never from the agent.
- **Verified:** a ticket counts as done only with a real commit, a clean tree and green checks.
- **Bounded:** each ticket gets a fixed number of attempts. Then it goes to a human with an explanation, and the run carries on.
- **Sandboxed:** every session and its checks run inside [`srt`](https://github.com/anthropics/sandbox-runtime). Your working directory is not writable, and only a fixed list of hosts is reachable.
- **Out of your way:** a run works in its own git worktree. You stay on your branch, keep your uncommitted changes and carry on in the same clone.
- **Readable history:** each ticket becomes exactly one commit on the spec's integration branch.

It builds on the [Matt Pocock skills](https://github.com/mattpocock/skills). After `/to-spec` and `/to-tickets` you have a spec with tickets in GitHub Issues, and groundhog takes it from there.

## How it works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/how-it-works-dark.svg">
    <img src="assets/readme/how-it-works-light.svg" alt="The ticket flow: pick the next ticket, run one session, verify; green integrates and closes, red retries with the check output, and a ticket that is out of attempts goes to a human" width="900">
  </picture>
</p>

1. **Pick.** groundhog reads the task graph from GitHub before every ticket. It takes the lowest-numbered ticket that is open, labelled `ready-for-agent`, has no open blocker and isn't claimed by someone else. It assigns that ticket to you.
2. **Session.** A fresh `claude -p "/mattpocock-skills:implement <ticket URL>"` runs on its own `ticket/<n>` branch, with a short AFK note: never ask back, test first, review, end with one commit.
3. **Verify.** groundhog checks every condition itself: the session succeeded, `HEAD` is on the ticket branch, there is a new commit, the tree is clean, and every check in `groundhog.json` exits 0.
4. **Green.** The work lands on `spec/<n>` as one commit and gets pushed. The ticket is closed with a comment.
5. **Red.** The next attempt continues on the same work and gets the output of the failed check. After the last attempt the work is discarded. The ticket gets `ready-for-human` and one comment that explains every attempt, including the `cd <worktree> && claude --resume <id>` command. Tickets that depend on it stay blocked on their own, and everything else goes on.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/readme/branches-dark.svg">
    <img src="assets/readme/branches-light.svg" alt="Branches: each ticket is built on ticket/n and lands as one commit on spec/57; the finish merges into main only when every ticket is closed" width="900">
  </picture>
</p>

The **finish** you chose at the start runs only once every ticket of the spec is closed: merge into the target branch, open a PR, or nothing. Until then the pushed integration branch just waits for the next run.

## Install

```sh
npm install -g groundhog-cli
```

You need:

| Requirement                                       | Version and notes                                                      |
| ------------------------------------------------- | ---------------------------------------------------------------------- |
| **Node.js**                                       | 24 or newer                                                            |
| **git**                                           | any recent version                                                     |
| **[gh](https://cli.github.com)**                  | 2.94 or newer, logged in (`gh auth login`)                             |
| **[Claude Code](https://claude.com/claude-code)** | `claude` on your `PATH`, logged in                                     |
| **Matt Pocock skills**                            | the Claude Code plugin; groundhog offers to install it if it's missing |
| **Linux only**                                    | `bubblewrap`, `socat` and `ripgrep` for the sandbox                    |

groundhog runs on macOS and Linux. With the sandbox on, it refuses to start as `root`.

What changed in each version is in [CHANGELOG.md](CHANGELOG.md) and in the [GitHub releases](https://github.com/lucas-devries/groundhog/releases).

## Quick start

**1. Set up the project, once.** In the root of your repo:

```sh
groundhog init
```

`init` asks eight things, in this order: your checks, the setup commands for a fresh worktree (one per line, may be empty), the target branches, extra hosts for the sandbox, the number of attempts, the session time limit in minutes (prefilled with the value from the file, otherwise 60), the model (`fable`, `opus`, `sonnet`, `haiku`, or "other…" for any name typed in) and the effort (`low` to `max`). Model and effort also offer "ask at every start", preselected when the file has no value: then the key stays out of the file and the menu asks at every start. In a Node project it suggests the checks. As setup it suggests the existing `setup`; if the config has none, `npm ci` in a repo with a `package-lock.json`, otherwise nothing. The only file it writes is `groundhog.json`. Then it asks whether to commit it now (default: Yes). On Yes, it makes a local commit on the current branch that contains only `groundhog.json`, and pushes nothing. On No, commit the file yourself before you start a run. If the file does not differ from the committed one, there is no question. If git refuses the commit, `init` shows its error and exits with `1`; Ctrl+C at this question exits with `130`. In both cases the file stays written.

**2. Prepare a spec.** The spec is a GitHub issue. Its tickets are native **sub-issues**, and their order comes from native **issue dependencies** ("blocked by"). Label the tickets the agent may take `ready-for-agent`. `/to-spec` and `/to-tickets` from the Matt Pocock skills produce exactly this.

**3. Start a run and walk away.**

```sh
groundhog 57
```

Before it touches anything, groundhog checks the tools, logins, skills and the sandbox. With the sandbox on, its last check runs one trivial command in it; if that fails, the start aborts with the command's output. A dirty working tree is fine. But git checks out a branch in only one worktree at a time. So if `spec/<n>` or a `ticket/<n>` branch of the spec is checked out anywhere but in the run's own worktree, your directory included, groundhog names the branch and the directory and aborts. Switch away and start again; groundhog never switches your branch. Before the questions, a note on each spec names the tickets the run cannot reach, one line per root cause, such as `#12 not released → #13, #14 unreachable`: a ticket that is not released, claimed by someone else, `ready-for-human` or blocked by an open issue outside the spec. It then also says that the finish will not run in this run. Then it asks everything at once: the target branch and the finish (merge, PR or nothing). It asks for confirmation once more if you choose to merge straight into `main`. If the project config leaves the model open, it then asks for it: `fable`, `opus` (preselected), `sonnet`, `haiku`, or "other…" to type any name. If it leaves the effort open, it then asks for that: `low` to `max`, `high` preselected. A key the project config fixes is not asked. After that, it needs no more input.

### The run's worktree

A run never touches your working directory. It works in a git worktree of your clone, at `~/.cache/groundhog/worktrees/<repo>-<hash>/spec-<n>`; the hash keeps two clones of the same repo apart. Every session, every check and every git step of the engine happens there. While a ticket of the spec is open, the worktree stays after the run, and the next run of the same spec reuses it: it discards everything uncommitted without asking, keeps ignored files such as `node_modules`, and checks out the pushed `spec/<n>`. A fresh worktree has none of your ignored files, so groundhog runs the `setup` commands in it once, right after creating it, and then discards every change to files that are not ignored. A reused worktree does not run them again. If one fails, the run halts before it takes any ticket, shows the command and its output, and removes the worktree, so the next start creates it and runs `setup` again. The same happens at the next start if an abort or a crash ended the run before `setup` was through. Once every ticket is closed and the finish has run, groundhog removes the worktree, whatever the finish result; your local `spec/<n>` stays. So resolve a merge conflict in your own directory. A broken worktree needs no repair by hand: if its folder is gone, or the folder at its path is not a worktree of your clone, the next run replaces it. Only the agent works in the worktree, so don't keep your own changes in it.

### Several specs in one start

```sh
groundhog           # choose from the ready specs
groundhog 57 58 61  # or name them, in the order they run
```

Without an argument, groundhog offers every **ready spec**: an open issue with at least one ticket that is released for the agent and not claimed by someone else. All of them are preselected, oldest first. The specs form a **batch** and run one after another. Every start check runs before the first run, and the target branch, the finish, the model and the effort apply to all of them. The batch stops at the first run that does not end with exit code `0`; the specs after it stay untouched. At the end, one line per spec shows `green`, `ready-for-human`, `halted` (exit code `1`), `aborted` (Ctrl+C) or `not started`.

## Configuration

`groundhog.json` lives in the repo root and is checked in:

```json
{
  "checks": ["npm run typecheck", "npm test"],
  "setup": ["npm ci"],
  "attempts": 3,
  "sessionTimeLimit": 60,
  "model": "opus",
  "effort": "high",
  "targetBranches": ["main"],
  "sandbox": { "hosts": [], "off": false }
}
```

| Key                | Default  | Meaning                                                                                                |
| ------------------ | -------- | ------------------------------------------------------------------------------------------------------ |
| `checks`           | required | Shell commands, run in order in the root of the run's worktree. The first red one ends the pass.       |
| `setup`            | `[]`     | Shell commands, run once in a newly created worktree, in order. The first failing one halts the run.   |
| `attempts`         | `3`      | Attempts per ticket, 1 to 10.                                                                          |
| `sessionTimeLimit` | `60`     | Minutes after which a session is ended, 1 to 240. Running into it counts as a red attempt.             |
| `model`            | asked    | Model of every session, passed to `claude --model` unchanged: an alias such as `opus` or a full name.  |
| `effort`           | asked    | Effort of every session, passed to `claude --effort`: `low`, `medium`, `high`, `xhigh` or `max`.       |
| `targetBranches`   | required | Branches a run may finish into. The first one is preselected.                                          |
| `sandbox.hosts`    | `[]`     | Extra hosts the sandbox may reach, for example a private registry. A malformed entry stops the start.  |
| `sandbox.off`      | `false`  | Turns the sandbox off. You get a warning at the start, and Claude runs in auto mode instead of bypass. |

groundhog reports every error in the file at once, unknown keys included, so a typo never falls back to a default without you noticing.

## Safety

The engine runs outside the sandbox. It holds your `gh` token and does every git step itself, without running any git hooks: branches, the squash, fast-forward, push and finish. The agent only edits files and commits.

Every session, its checks and `setup` run inside `srt`:

- **Writable:** the run's worktree, the `.git` directory your clone shares with it, `~/.claude` (except `settings.json`), `~/.claude.json`, the npm cache and temp.
- **Read-only:** `.git/hooks`, `.git/config`, `.git/commondir`, `.git/info`, groundhog's own log and lock in `.git`, the parts of `.git` that belong to your other worktrees, the worktree's `.git` file, the files in `.git/worktrees/spec-<n>/` that point git elsewhere (`commondir`, `gitdir`, `config.worktree`) and everything else, your working directory included.
- **Hidden:** `~/.ssh`, `~/.config/gh` and `~/.npmrc`.
- **Network:** `api.anthropic.com`, `claude.ai`, `platform.claude.com`, `registry.npmjs.org`, `api.github.com` and `github.com`, plus your `sandbox.hosts`. Nothing else, and there's no switch for an open network.
- **Refusals:** a call the sandbox refuses is a _block_. It doesn't change green or red, but it's highlighted in the transcript and counted in the summary.

> [!WARNING]
> A session gets your `gh` token as `GH_TOKEN` so the skill can read its ticket. With it, the agent can do anything on GitHub that you can. The sandbox protects your machine, not your GitHub account. `srt` also guards against an agent that errs, not against a targeted attack.

## Watching a run

- **In a terminal** you get the **board** shown above. Its header names the spec (in a batch with the place of the run), the target branch, the finish, the model and the effort, and shows a progress bar, the count of done tickets and the minutes the run has taken. The time changes only when the board redraws, which it does on events, keys and resizes. Below it, the board lists every ticket with its state and title (in a batch, every spec of the batch under its own heading, each with its tickets, for the whole batch), then the transcripts, which follow the live session: text, tool calls and coloured diffs. Long transcript lines wrap to the width of the window, with further rows indented under their beginning, and reflow when you resize it; one line takes at most 6 rows, the last of which then ends in `…`. The header, the ticket lines and the footer stay one row. The tool calls of a subagent, such as the code review, carry its name, and its end shows as one line with the first line of its report. The part above the transcripts takes at most half of the window: if the tickets don't fit, done ones are left out first and a `… N more tickets` line counts the missing ones. Running, paused and failed tickets always stay. The engine's verifications come after their session: a red one has its own line, and below it the last 8 lines of its output that are not empty, with a count of the ones before them. One line counts the green ones. The transcripts of earlier sessions are kept. Each attempt starts after an empty line with a separator across the window that names the ticket, its title and the attempt. The footer shows the ticket, the attempt from the second on and the whole minutes since the ticket was taken, and on the right the keys that scroll and abort; where both do not fit, only `^C abort` stays, or no key at all. Scroll them row by row with the mouse wheel or with ↑/↓, by page with PgUp/PgDn, and to either end with Home and End: while you are scrolled up, the view stays put and the footer also counts the new lines. Scrolling down to the end, or End, follows the live session again. You can select and copy text with the mouse as in any other program: the board only turns on the terminal's alternate scroll mode, which sends the wheel as ↑/↓. In a terminal without that mode, use the keys. When the batch is over, the board stays: the closing lines of every run and the overview of the batch come at the end of the transcript, and the footer names the outcome. Leave it with `q`, Esc or Ctrl+C. The closing lines then appear once more on the normal screen, so they stay in your terminal's scrollback.
- **In a file or a pipe**, the same content comes out line by line.
- **In Herdr**, groundhog shows up as agent `groundhog` in the agent list while the run works, with the current ticket as its message, so a click takes you back to its pane. At the end of each run it reports `idle` with the outcome (done, ready-for-human, halted, conflict or aborted), which Herdr shows as Done until you look. It leaves the agent list when groundhog exits, on a board only after you quit it. In hc it reports its status and progress via OSC 7501: `blocked` while the start asks its questions, then `working` with the spec and the current ticket, `done` or `error` at the end, and `idle` once a run is aborted. When groundhog exits, on a board only after you quit it, it clears its status again. There's nothing to set up.

At the end you get a **summary** with one line per ticket: the result, attempts, pauses, duration, blocks and commit. groundhog also posts it as a comment on the spec, so you can read it from your phone.

Each run keeps a **log** under `.git/groundhog/runs/`, outside your working tree. It has the raw output of every session, the full check output, the output of a failed `setup` and `summary.md`. The last 10 runs are kept. Your `gh` token is replaced with `***` everywhere it could show up.

## Stopping and resuming

- **One Ctrl+C does nothing**, so a stray keypress can't cost you a night. Press it twice within 5 seconds to abort cleanly. groundhog then discards the ticket's work in the worktree, leaves the worktree on `spec/<n>`, deletes the ticket branch, removes your assignment and releases the lock.
- **A network outage or a GitHub rate limit is waited out.** A failing `gh` call, `git fetch`, `git push` or `git ls-remote` is retried with a pause that doubles from 5 seconds up to 5 minutes, for at most 30 minutes in total; from the second retry on, a warning names the call and the pause. A `gh` call is retried only for a network error, a server error or a rate limit, and creating a comment or a PR only if the request never reached GitHub. Local `git` calls are not retried. Every `git` call ends after 10 minutes at the latest and then counts as failed.
- **A run that hits an unexpected error halts**, for example when a `git` or `gh` call fails. It releases the ticket it had taken, skips the finish, and puts the error into the log and the summary. Worktree and integration branch stay. Run the same command again to continue.
- **After a crash, just run the same command again.** The integration branch is pushed after every green ticket, so no finished ticket is lost. Whatever a crash left in the worktree is discarded.
- **Usage limit:** hitting it doesn't use up an attempt. groundhog waits for the reset and then continues the interrupted session where it stopped, in the same attempt. If the session can't be continued, it starts fresh instead.
- **Time limits:** a session gets the minutes of `sessionTimeLimit` (60 unless configured) and the checks get 15. Running into a limit counts as a red attempt. All `setup` commands together get 15 minutes; running into that limit halts the run like a failing command.

## Commands

```text
groundhog            choose ready specs and run over them
groundhog <spec>     run over the tickets of the spec with this issue number
groundhog <spec> …   run over several specs, one after another
groundhog init       create or change the project config groundhog.json
groundhog update     install the newest version
groundhog --version  show the version
groundhog --help     show help
```

Exit codes: `0` everything green, `2` at least one ticket went to a human, `1` the start was aborted or the run halted (error, no credit, failing `setup`), `130` aborted with Ctrl+C. For several specs, it's the exit code of the last run that ran.

## Development

```sh
npm ci
npm run typecheck
npm run lint
npm test
npm run fallow   # unused code, cycles, duplication, complexity
```

`npm ci` points git at `.githooks/`, so every commit runs typecheck, lint, tests and `fallow dead-code` first, whoever makes it, a human or an agent. groundhog's engine runs its own git steps without hooks: it works outside the sandbox, and a hook in the working tree is the agent's to change.

The engine is tested from the outside, with real git against throwaway repos. Fakes stand in for the tracker, the agent, the clock and the sandbox. No test starts a real Claude session or calls GitHub.

To make a release, add the changes to [CHANGELOG.md](CHANGELOG.md), run `npm version <x>` and push the commit and the tag. GitHub Actions runs the checks and publishes the package to npm, where `groundhog update` finds it. Then create the GitHub release for the tag, with the changelog section as its notes. The domain vocabulary is in [GLOSSARY.md](GLOSSARY.md).

## License

[MIT](LICENSE)

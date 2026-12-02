# Changelog

All notable changes to groundhog. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/). Before 1.0.0, a minor version may change behaviour.

## [Unreleased]

### Added

- **Configurable session time limit.** The new key `sessionTimeLimit` in `groundhog.json` sets the minutes after which a session is ended, 1 to 240, default 60. Running into it still counts as a red attempt; the feedback for the next attempt, the summary and the ticket comment name the configured minutes. An invalid value is reported with every other error of the file. `groundhog init` asks for it after the attempts, and the note "This run" at the start shows it. Checks, `setup`, `git` and the other time limits stay fixed.
- **Model and effort per project.** The new optional keys `model` (any non-empty string, such as `opus` or a full model name) and `effort` (`low`, `medium`, `high`, `xhigh` or `max`) in `groundhog.json` are passed to every session as `--model` and `--effort`, with and without the sandbox, and in every attempt. `/usage` stays without them. The note "This run", the board header (`main → PR · opus · high`) and the start line of the run and its log show them. An invalid value is reported with every other error of the file.
- **Model and effort questions in the menu.** If `groundhog.json` leaves `model` open, the menu asks for it after the finish: `fable`, `opus` (preselected), `sonnet`, `haiku`, or "other…" for any name typed in. If it leaves `effort` open, the menu then asks for it, `high` preselected. The answers hold for every session of every run in the batch. Every session is now always called with `--model` and `--effort`.
- **Model and effort questions in `init`.** After the session time limit, `groundhog init` asks for the model (`fable`, `opus`, `sonnet`, `haiku`, "other…" with a text question for the name, or "ask at every start") and the effort (the five levels or "ask at every start"). The value from the file is preselected; a full model name comes back under "other…", prefilled. "ask at every start" is preselected without a value and leaves the key out of `groundhog.json`.

## [0.3.1] - 2026-12-01

### Changed

- **The groundhog sits on the board.** It stands in the top right corner, beside the header and the task-graph, for the whole run, in a window of at least 70 columns and 10 rows. The start no longer shows it.

## [0.3.0] - 2026-12-01

### Added

- **The groundhog greets you.** In a terminal, a start shows the groundhog as small pixel art above the version line. In a pipe nothing changes.

### Changed

- **The start names the tickets the run cannot reach.** The note about the run has one line per root cause: a ticket that is not released, claimed by someone else, `ready-for-human` or blocked by an open issue outside the spec, followed by every ticket that depends on it. One more line says that the finish will not run in this run. It replaces the `will not be touched` line, and the start asks nothing more than before.
- **The start checks that the sandbox really starts.** With the sandbox on, it runs one trivial command in the sandbox after the other start checks. If that fails, the start aborts with the command's output, before any ticket is touched. With `sandbox.off` nothing changes.
- **`sandbox.hosts` is checked at the start.** An entry the sandbox runtime would refuse, such as `https://example.com` or `*`, is reported with every other error of `groundhog.json`.
- **`git` network calls bridge an outage.** A failing `git fetch`, `git push` or `git ls-remote` no longer ends the run at the first error. It is retried with the same pauses as a `gh` call, for at most 30 minutes in total, with the same warning from the second retry on. Local `git` calls are not retried.
- **Time limit for `git`.** Every `git` call ends after 10 minutes at the latest and then counts as failed, so a dead connection cannot block a run forever.
- **`gh` calls bridge a long outage and rate limits.** A call that fails on a network error, a 5xx or a rate limit is retried with a pause that doubles from 5 seconds up to 5 minutes, for at most 30 minutes in total. From the second retry on, a warning on the board and in the log names the call and the pause. Creating a comment or a PR is retried only if the request never reached GitHub, so neither is created twice. On a full board, the oldest warnings now give way to the newest.
- **A run halts on an unexpected error.** A failing `git` or `gh` step no longer crashes the run. It releases the ticket it had taken, skips the finish, and names the error on the screen, in the log and in the summary. Run the same command again to continue.
- **`halted` in the batch overview.** A run with exit code `1` is now listed as `halted`; `aborted` is left for Ctrl+C.
- **Attempt separator on the board.** Each attempt starts after an empty line with a bold line across the window that names the ticket, its title and the attempt.
- **Footer of the board.** It shows the ticket, the attempt from the second on and the whole minutes since the ticket was taken, and on the right the keys that scroll and abort. Where both do not fit, only `^C abort` stays, or no key at all.
- **Header of the board.** It shows the version, the spec with its place in the batch, the target branch and the finish, then a progress bar, the count of done tickets and the minutes the run has taken. It is bold instead of faint. In a narrow window the bar goes before the count and the time. The time changes only when the board redraws; the first line of the continuous output stays as it was.
- **Empty lines in the transcript.** One comes before every text, tool call and finished subagent; the calls of a subagent stay compact. The agent's text starts with `⏺` and keeps its indentation and paragraph breaks. Transcript lines no longer start with a `│` bar.
- **Red check output in the transcript.** Below its line, a red check shows the last 8 lines of its output that are not empty, and counts the ones before them. Green verifications no longer take a line each: after the attempt, one line says how many were green.
- **Tool results on separate lines.** The transcript shows the first 3 lines of a tool result that are not empty, below each other, and counts the rest (`… +N lines`). A failed result is red on all of them.
- **Ticket end and push on the board.** The transcript shows each push, and how each ticket ended: done with its commit, or failed for good with the red verification.
- **Long lines wrap on the board.** A transcript line wider than the window wraps instead of being cut, with further rows indented under its beginning, and reflows when you resize the window. One line takes at most 6 rows, the last of which then ends in `…`. Scrolling moves by rows, also through a wrapped line; the footer still counts new lines, not rows.
- **Task-graph in columns.** Each ticket line of the board has the mark and number on the left, then the title, and the state right-aligned. In a narrow window the title is cut before the state. The states are worded shorter, such as `attempt 2/3`.
- **The board stays after the batch.** The closing lines of every run and the overview of the batch come at the end of the transcript, and the footer names the outcome. Leave the board with `q`, Esc or Ctrl+C. The closing lines then appear on the normal screen as before. Between the specs of a batch, the board no longer closes and reopens.
- **Herdr shows the end of a run.** The pane reports `idle` with the outcome (done, ready-for-human, halted, conflict or aborted) at the end of each run, which Herdr shows as Done. On a board, groundhog leaves the agent list only when you quit it. In hc, a halted run or a merge conflict now reports `error` instead of `done`, and groundhog clears its status when it exits, instead of staying in the list as `idle` or `done` until the terminal closes.

### Fixed

- **A process that holds the output open.** A session, a check or a `setup` command ends when its process exits, even if a process it started keeps its output open; what was written until then is kept. So their time limits take effect in this case too, and pressing Ctrl+C twice ends such a session.
- **A hanging usage question.** The call that asks Claude for the usage limit ends after 2 minutes, or when you abort the run. It then counts as no answer.
- **Wide characters on the board.** The board measures lines in terminal cells, so a line with Chinese, Japanese or emoji is wrapped or cut to the width of the window without cutting a character in half.
- **Last column of the board.** The `…` of a cut line shows again, and the rules reach the edge of the window.
- **Selecting text on the board.** The board no longer captures the mouse, so you can select and copy text as in any other program. The mouse wheel still scrolls the transcript, in terminals with alternate scroll mode.
- **A terminal that is gone.** A failing write, for example after a dropped ssh connection or into a closed pipe, no longer crashes groundhog. It stops writing and goes on.

### Security

- **The sandbox protects more of the shared `.git`.** A session can no longer write `.git/commondir`, `.git/info`, groundhog's log and lock in `.git`, or the parts of `.git` that belong to other worktrees of the clone.

## [0.2.0] - 2026-11-26

### Added

- **Batches.** `groundhog` without an argument offers the ready specs of the repo, all preselected, oldest first. `groundhog 57 58 61` runs the named specs in that order. Every check and question comes before the first run, and one lock covers the whole batch. The batch stops at the first run that does not end with exit code 0. At the end, an overview shows one line per spec.
- **Own worktree per run.** A run works in a git worktree under `~/.cache/groundhog/worktrees/<repo>-<hash>/spec-<n>` and never touches your working directory, so you can keep working in the same clone. A dirty working tree no longer stops the start. The worktree is recovered when it breaks and removed once the spec is done. The start aborts when a branch of the spec is checked out elsewhere (ADR 0001).
- **`setup` in `groundhog.json`.** Commands that run once in a fresh worktree, inside the sandbox, such as `npm ci`. `groundhog init` asks for them.
- **One board for the whole batch.** Every spec of the batch stands under its own heading with its tickets, and every ticket shows its title. The transcripts of every session stay on the board. Scroll them with the mouse wheel or the keyboard. The top of the board takes at most half the window.
- **Subagents in the transcript.** The tool calls of a subagent, such as the code review, carry its name. Its end shows as one line, done or failed, with the first line of its report.
- **Herdr.** groundhog shows up as agent `groundhog` in the Herdr agent list (via the `herdr` CLI) and in hc (via OSC 7501): `blocked` while the start asks its questions, then `working` with the spec and the current ticket, and `done` or `error` at the end.
- **`groundhog init` commits the project config** on Yes, and handles an unchanged file, a failing commit and an abort.
- **Commit gate for this repo.** A checked-in pre-commit hook runs typecheck, lint, tests and `fallow dead-code` before every commit. CI runs `fallow dead-code` too.

### Changed

- The engine runs its own git steps without git hooks. It works outside the sandbox, and a hook in the working tree is the agent's to change. Only the commit `init` makes for you keeps your hooks.
- The attempt count on the board shows only from the second attempt on.
- The `claude --resume` line in the summary and the ticket comment points into the worktree.
- Internals: the worktree, the ticket flow, the run state derived from events, Claude's stream format and the batch runner each live in one module now. The batch runner takes the process as an adapter, so exit codes and aborts between specs are tested. Nothing changes in what groundhog does.

### Fixed

- After Ctrl+C, an aborted start or a hard exit, Herdr kept showing groundhog as `working` or `blocked`. An aborted run now reports `idle`, and so does the end of the process when a report is still open.

## [0.1.0] - 2026-11-26

The first release: a local CLI that works through the tickets of a spec in GitHub Issues without a human at the keyboard.

### Added

- Deterministic engine: the frontier is read fresh from the tracker before every ticket, one Claude Code session runs per attempt, and the engine decides green or red on its own verifications.
- Bounded attempts. A ticket that stays red goes to a human with `ready-for-human` and one explanatory comment, and the run carries on.
- One commit per ticket on the integration branch `spec/<n>`, pushed after every green ticket. The finish merges, opens a PR or does nothing.
- Every session and its checks run in the `srt` sandbox with a fixed list of hosts.
- Board and transcript in the terminal, continuous output in pipes, a summary as a comment on the spec and a log of every run under `.git/groundhog/runs/`.
- Usage limits are waited out without using up an attempt. Ctrl+C twice aborts cleanly, and running the same command again resumes.

[0.3.1]: https://github.com/lucas-devries/groundhog/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/lucas-devries/groundhog/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/lucas-devries/groundhog/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/lucas-devries/groundhog/releases/tag/v0.1.0

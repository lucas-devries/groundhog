import { writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { GitHubTracker } from './github.ts'
import { fakeGh, type GhAnswer, recording } from './testing/fake-gh.ts'
import { ownProcessGroup, reportsProcessGroup } from './testing/process-group.ts'
import type { Pr } from './tracker.ts'

afterEach(() => {
  vi.unstubAllEnvs()
})

/** A GitHubTracker against a fake `gh`; the first answer is the logged-in user. */
async function connected(answers: GhAnswer[]) {
  const gh = fakeGh([{ output: 'lucas-devries\n' }, ...answers])
  vi.stubEnv('PATH', `${gh.directory}${delimiter}${process.env.PATH}`)
  const delays: number[] = []
  const tracker = await GitHubTracker.connect({
    directory: process.cwd(),
    wait: async (ms) => {
      delays.push(ms)
    },
  })
  return {
    tracker,
    delays,
    directory: gh.directory,
    calls: () =>
      gh
        .calls()
        .slice(1)
        .map((a) => a.args),
  }
}

test('the logged-in gh user is the user of the tracker', async () => {
  const { tracker } = await connected([])
  expect(tracker.user).toBe('lucas-devries')
})

test('the task-graph is the sub-issues of the spec with title, state, labels, assignees and blockers, from one GraphQL query', async () => {
  const { tracker, calls } = await connected([recording('task-graph-spec-25.json')])

  const tickets = await tracker.taskGraph(25)

  expect(tickets.map((t) => t.number)).toEqual([
    26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44,
  ])
  expect(tickets.find((t) => t.number === 32)).toEqual({
    number: 32,
    title: 'GitHub-Adapter',
    open: true,
    labels: ['ready-for-agent'],
    assignees: [],
    blockers: [
      { number: 27, open: true },
      { number: 28, open: true },
    ],
  })
  const [call, ...more] = calls()
  expect(more).toEqual([])
  expect(call?.slice(0, 2)).toEqual(['api', 'graphql'])
  expect(call).toContain('spec=25')
})

test('claiming sets the logged-in user as assignee without label and comment; releasing removes them', async () => {
  const { tracker, calls } = await connected([{}, {}])

  await tracker.claim(32)
  await tracker.release(32)

  expect(calls()).toEqual([
    ['issue', 'edit', '32', '--add-assignee', 'lucas-devries'],
    ['issue', 'edit', '32', '--remove-assignee', 'lucas-devries'],
  ])
})

test('close, reopen and mark as failed', async () => {
  const { tracker, calls } = await connected([{}, {}, {}])

  await tracker.close(32)
  await tracker.reopen(32)
  await tracker.markFailed(32)

  expect(calls()).toEqual([
    ['issue', 'close', '32'],
    ['issue', 'reopen', '32'],
    ['issue', 'edit', '32', '--remove-label', 'ready-for-agent', '--add-label', 'ready-for-human'],
  ])
})

test('commenting and creating a PR pass the text to gh via stdin', async () => {
  const gh = fakeGh([
    { output: 'lucas-devries\n' },
    {},
    { output: 'https://github.com/lucas-devries/groundhog/pull/7\n' },
  ])
  vi.stubEnv('PATH', `${gh.directory}${delimiter}${process.env.PATH}`)
  const tracker = await GitHubTracker.connect({ directory: process.cwd() })
  const comment = `Line with "quotes" and $HOME\n${'é'.repeat(200_000)}`

  await tracker.comment(25, comment)
  const url = await tracker.createPr({
    integrationBranch: 'spec/25',
    targetBranch: 'main',
    title: 'Spec #25',
    body: 'Closes #25',
  })

  expect(url).toBe('https://github.com/lucas-devries/groundhog/pull/7')
  expect(gh.calls().slice(1)).toEqual([
    { args: ['issue', 'comment', '25', '--body-file', '-'], input: comment },
    {
      args: [
        'pr',
        'create',
        '--head',
        'spec/25',
        '--base',
        'main',
        '--title',
        'Spec #25',
        '--body-file',
        '-',
      ],
      input: 'Closes #25',
    },
  ])
})

test('a gh that ends without reading stdin is reported by its exit, not by a broken pipe', async () => {
  const { tracker, directory } = await connected([])
  writeFileSync(join(directory, 'gh'), '#!/bin/sh\necho "gh: denied" >&2\nexit 1\n')

  // More than a pipe buffers, so the write is still under way when gh is gone.
  await expect(tracker.comment(25, 'x'.repeat(1_000_000))).rejects.toThrow(/gh: denied/)
})

test('the start check reports missing labels, the number of sub-issues and the repo URL', async () => {
  const { tracker } = await connected([
    recording('start-check-spec-25.json'),
    recording('start-check-without-sub-issues-and-human-label.json'),
  ])

  expect(await tracker.startCheck(25)).toEqual({
    missingLabels: [],
    subIssues: 19,
    url: 'https://github.com/lucas-devries/groundhog',
  })
  expect(await tracker.startCheck(32)).toEqual({
    missingLabels: ['ready-for-human'],
    subIssues: 0,
    url: 'https://github.com/lucas-devries/groundhog',
  })
})

const NETWORK_ERROR: GhAnswer = {
  error:
    'error connecting to api.github.com\ncheck your internet connection or https://githubstatus.com\n',
  exitCode: 1,
}

test('if GitHub is briefly unreachable, the adapter retries with a delay', async () => {
  const { tracker, delays, calls } = await connected([NETWORK_ERROR, NETWORK_ERROR, {}])

  await tracker.close(32)

  expect(calls()).toHaveLength(3)
  expect(delays).toEqual([5_000, 10_000])
})

/** The pauses of a call that never gets through: 30 minutes in total. */
const ALL_PAUSES = [
  5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000, 300_000, 285_000,
]

test('if GitHub stays unreachable, the pause doubles up to 5 minutes, and after 30 minutes in total the call fails with the last error', async () => {
  const { tracker, delays, calls } = await connected([
    ...Array(11).fill(NETWORK_ERROR),
    { error: 'gh: Server Error (HTTP 502)\n', exitCode: 1 },
    {},
  ])

  await expect(tracker.taskGraph(25)).rejects.toThrow(/gh api graphql failed: .*HTTP 502/s)
  expect(calls()).toHaveLength(12)
  expect(delays).toEqual(ALL_PAUSES)
  expect(delays.reduce((a, b) => a + b)).toBe(30 * 60_000)
})

// The mutations of `gh issue` report a failing status in the words of its GraphQL client.
test.each([
  'non-200 OK status code: 502 Bad Gateway body: "<html></html>"\n',
  'non-200 OK status code: 429 Too Many Requests body: ""\n',
])('a failing status of a gh issue call is retried: %s', async (error) => {
  const { tracker, delays } = await connected([{ error, exitCode: 1 }, {}])

  await tracker.close(32)

  expect(delays).toEqual([5_000])
})

test.each([
  'gh: API rate limit exceeded for user ID 1. (HTTP 403)\n',
  'GraphQL: API rate limit already exceeded for user ID 1.\n',
  'gh: You have exceeded a secondary rate limit. Please wait a few minutes. (HTTP 403)\n',
  'GraphQL: was submitted too quickly (addComment)\n',
  'gh: Too Many Requests (HTTP 429)\n',
])('a rate-limit answer is retried the same way: %s', async (error) => {
  const { tracker, delays } = await connected([{ error, exitCode: 1 }, { error, exitCode: 1 }, {}])

  await tracker.close(32)

  expect(delays).toEqual([5_000, 10_000])
})

const PR: Pr = {
  integrationBranch: 'spec/25',
  targetBranch: 'main',
  title: 'Spec #25',
  body: 'Closes #25',
}
const CREATIONS: [string, (tracker: GitHubTracker) => Promise<unknown>][] = [
  ['a comment', (tracker) => tracker.comment(25, 'Done')],
  ['a PR', (tracker) => tracker.createPr(PR)],
]

describe.each(CREATIONS)('creating %s', (_, create) => {
  test.each([
    NETWORK_ERROR.error,
    'Post "https://api.github.com/graphql": dial tcp 140.82.121.6:443: connect: connection refused\n',
    'Post "https://api.github.com/graphql": net/http: TLS handshake timeout\n',
  ])('is retried if the request never reached GitHub: %s', async (error) => {
    const { tracker, delays, calls } = await connected([{ error, exitCode: 1 }, {}])

    await create(tracker)

    expect(calls()).toHaveLength(2)
    expect(delays).toEqual([5_000])
  })

  test.each([
    'gh: Server Error (HTTP 502)\n',
    'Post "https://api.github.com/graphql": read tcp 10.0.0.2:5->140.82.121.6:443: i/o timeout\n',
    'Post "https://api.github.com/graphql": unexpected EOF\n',
    'GraphQL: was submitted too quickly (addComment)\n',
  ])('fails without a retry if the request may have arrived: %s', async (error) => {
    const { tracker, delays, calls } = await connected([{ error, exitCode: 1 }, {}])

    await expect(create(tracker)).rejects.toThrow(error.trim())
    expect(calls()).toHaveLength(1)
    expect(delays).toEqual([])
  })
})

test('each retry after the first reports a warning that names the call and the pause', async () => {
  const { tracker } = await connected([NETWORK_ERROR, NETWORK_ERROR, NETWORK_ERROR, {}])
  const warnings: string[] = []
  tracker.warnTo((text) => warnings.push(text))

  await tracker.close(32)

  expect(warnings).toEqual([
    'gh issue close failed again, retrying in 10 s',
    'gh issue close failed again, retrying in 20 s',
  ])
})

test('an answer from GitHub such as a missing issue is not retried', async () => {
  const { tracker, delays } = await connected([
    { error: 'gh: Could not resolve to an Issue with the number of 99999.\n', exitCode: 1 },
  ])

  await expect(tracker.taskGraph(99999)).rejects.toThrow(/Could not resolve to an Issue/)
  expect(delays).toEqual([])
})

test('gh runs in its own process group, so the first Ctrl+C does not end it', async () => {
  vi.stubEnv('PATH', `${reportsProcessGroup('gh')}${delimiter}${process.env.PATH}`)

  const tracker = await GitHubTracker.connect({ directory: process.cwd() })

  expect(tracker.user).not.toBe(ownProcessGroup())
})

test('the open issues come with title and number of sub-issues, from one GraphQL query', async () => {
  const { tracker, calls } = await connected([recording('open-issues.json')])

  const issues = await tracker.openIssues()

  expect(issues).toHaveLength(12)
  expect(issues.slice(1, 3)).toEqual([
    { number: 51, title: 'Offer to commit the project config at the end of init', subIssues: 2 },
    { number: 53, title: 'Run a batch of specs, chosen or named', subIssues: 0 },
  ])
  const [call, ...more] = calls()
  expect(more).toEqual([])
  expect(call?.slice(0, 2)).toEqual(['api', 'graphql'])
})

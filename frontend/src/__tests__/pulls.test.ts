// Pull requests as links Tern opens: what a click carries, what a key asks for, and the review guide's sheet.

import type { NodeJson } from '@stencil-hq/tern'
import { describe, expect, it, vi } from 'vitest'

import { type CommandHost, localCommand } from '../commands/local.js'
import { liveSessionId } from '../core/ids.js'
import type { Overlay } from '../overlays/overlay.js'
import { openGuide, openPrs, openPullList, type PullsHost } from '../overlays/pulls.js'
import type { Gh } from '../prs/github.js'
import { LinkedPrs } from '../prs/linked.js'
import type { PrRef } from '../prs/links.js'
import { prsPill } from '../prs/open.js'
import { record } from '../wire/json.js'

import { must, stub, tree } from './fakes.js'

const A: PrRef = { host: 'github.com', number: 7, repository: 'nousresearch/hermes-agent', url: 'https://github.com/nousresearch/hermes-agent/pull/7' }
const B: PrRef = { host: 'github.com', number: 9, repository: 'alt-glitch/tern-plugins', url: 'https://github.com/alt-glitch/tern-plugins/pull/9' }

/** Every address a click opens in `n`, in order. */
const links = (n: NodeJson): string[] => [
  ...(record(n.p?.['actions'])?.['click'] === 'open' ? [String(n.p?.['href'])] : []),
  ...(n.c ?? []).flatMap(links)
]

/** Each pull request's row of `n` as its title line and the line under it, in order. */
const rows = (n: NodeJson): string[] => [
  ...(n.k === 'item' ? [[n.p?.['label'], n.p?.['detail']].map(plain).join(' | ')] : []),
  ...(n.c ?? []).flatMap(rows)
]

/** The text of a spans prop. */
const plain = (spans: unknown): string => (Array.isArray(spans) ? spans.map(s => String(record(s)?.['t'])).join('') : String(spans))

const REPO = 'nousresearch/hermes-agent'
const link = (number: number): PrRef => ({ host: 'github.com', number, repository: REPO, url: `https://github.com/${REPO}/pull/${number}` })

/** Pull request `number` as GitHub's GraphQL answers it. */
const answer = (number: number, title: string, more: Record<string, unknown> = {}) => ({
  baseRefName: 'main',
  commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
  headRefName: `b${number}`,
  isCrossRepository: false,
  isDraft: false,
  number,
  stack: null,
  state: 'OPEN',
  title,
  url: `https://github.com/NousResearch/hermes-agent/pull/${number}`,
  ...more
})

/** A `gh` that knows `pulls`, and `branch` as the pull request of the folder's branch. */
const github =
  (pulls: readonly ReturnType<typeof answer>[], branch?: number): Gh =>
  async args => {
    if (args[0] === 'pr') {
      return branch ? JSON.stringify({ url: `https://github.com/NousResearch/hermes-agent/pull/${branch}` }) : ''
    }

    const asked = [...String(args.at(-1)).matchAll(/pullRequest\(number: (\d+)\)/g)].map(m => Number(m[1]))

    return JSON.stringify({ data: Object.fromEntries(asked.map((n, i) => [`p${i}`, { pullRequest: pulls.find(p => p.number === n) ?? null }])) })
  }

/** A conversation whose link tool returned `result`, and the sheets it opens; no `gh` unless given. */
function pane(result: unknown, name = 'link_pull_request', gh: Gh = async () => '') {
  const opened: Overlay[] = []
  const guides: PrRef[] = []
  const prs = new LinkedPrs({
    changed: () => {},
    cwd: () => '/repo',
    gh,
    guideWritten: ref => void guides.push(ref),
    links: async () => ({ guides: {}, refs: [] }),
    sid: () => liveSessionId('live-1')
  })
  prs.onCall({ name, outcome: { duration: 1, kind: 'done' }, result })

  return { guides, host: stub<PullsHost>({ changed: () => {}, notice: vi.fn(), open: (o: Overlay) => void opened.push(o), prs }), opened }
}

describe('pull requests', () => {
  it('the list opens on the links, then shows titles, states, the whole stack and the branch', async () => {
    const layers = [answer(11, 'Base layer', { state: 'MERGED' }), answer(12, 'Middle layer', { isDraft: true }), answer(13, 'Top layer')]
    const stack = { entries: { nodes: [2, 0, 1].map(i => ({ position: i + 1, pullRequest: layers[i] })) }, number: 4 }
    const failing = { commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] } }
    const gh = github([answer(7, 'Fix the shim', failing), answer(12, 'Middle layer', { isDraft: true, stack }), answer(20, 'New work')], 20)
    const { host, opened } = pane({ linked: [link(7), link(12)] }, 'link_pull_request', gh)
    openPullList(host)
    const list = () => rows(tree(must(opened[0]).node('layer.pulls')))

    expect(list()).toEqual([`#12 | ${REPO}`, `#7 | ${REPO}`])
    await vi.waitFor(() =>
      expect(list()).toEqual([
        `New work | Open · #20 ${REPO} · current branch`,
        `Base layer | Merged · #11 ${REPO} · stack 1 of 3`,
        `Middle layer | Draft · #12 ${REPO} · stack 2 of 3`,
        `Top layer | Open · #13 ${REPO} · stack 3 of 3`,
        `Fix the shim | Checks failing · #7 ${REPO}`
      ])
    )
  })

  it("links stack on each other's branches; a fork's branch of the same name is nobody's base", async () => {
    const gh = github([
      answer(1, 'From a fork', { headRefName: 'main', isCrossRepository: true }),
      answer(2, 'Top', { baseRefName: 'b3' }),
      answer(3, 'Bottom')
    ])
    const { host, opened } = pane({ linked: [link(1), link(2), link(3)] }, 'link_pull_request', gh)
    openPullList(host)

    await vi.waitFor(() =>
      expect(rows(tree(must(opened[0]).node('layer.pulls')))).toEqual([
        `Bottom | Open · #3 ${REPO} · stack 1 of 2`,
        `Top | Open · #2 ${REPO} · stack 2 of 2`,
        `From a fork | Open · #1 ${REPO}`
      ])
    )
  })

  it('a closed link leaves its stack to the open one on its branch; no branch names and an empty stack join nothing', async () => {
    const gh = github([
      answer(1, 'Base'),
      answer(2, 'Middle, closed', { baseRefName: 'b1', headRefName: 'middle', state: 'CLOSED' }),
      answer(3, 'Top', { baseRefName: 'middle' }),
      answer(4, 'Middle, again', { baseRefName: 'b1', headRefName: 'middle' }),
      answer(5, 'Nameless', { baseRefName: '', headRefName: '' }),
      answer(6, 'Nameless too', { baseRefName: '', headRefName: '' }),
      answer(7, 'Stack of none', { stack: { entries: { nodes: [] }, number: 1 } })
    ])
    const { host, opened } = pane({ linked: [1, 2, 3, 4, 5, 6, 7].map(link) }, 'link_pull_request', gh)
    openPullList(host)

    await vi.waitFor(() =>
      expect(rows(tree(must(opened[0]).node('layer.pulls')))).toEqual([
        `Stack of none | Open · #7 ${REPO}`,
        `Nameless too | Open · #6 ${REPO}`,
        `Nameless | Open · #5 ${REPO}`,
        `Base | Open · #1 ${REPO} · stack 1 of 3`,
        `Middle, again | Open · #4 ${REPO} · stack 2 of 3`,
        `Top | Open · #3 ${REPO} · stack 3 of 3`,
        `Middle, closed | Closed · #2 ${REPO}`
      ])
    )
  })

  it('/prs lists even one, and without gh the row stays as it was, with no notice', async () => {
    const gh = vi.fn(async () => '')
    const { host, opened } = pane({ linked: [link(7)] }, 'link_pull_request', gh)
    await must(localCommand('prs')).run(stub<CommandHost>(host), '')
    await vi.waitFor(() => expect(gh).toHaveBeenCalledTimes(2))
    await new Promise(setImmediate)

    expect(rows(tree(must(opened[0]).node('layer.pulls')))).toEqual([`#7 | ${REPO}`])
    expect(host.notice).not.toHaveBeenCalled()
  })

  it('one is a link on the pill; several are links in a sheet, newest first', async () => {
    expect(prsPill([A])).toMatchObject({ text: '#7', url: A.url })
    expect(prsPill([A, B])).toEqual({ text: '2 PRs', tone: 'muted' })

    const { host, opened } = pane({ linked: [A, B] })
    await openPrs(host)

    expect(links(tree(must(opened[0]).node('layer.pulls')))).toEqual([B.url, A.url])
  })

  it("a written guide opens, each stop's files linked to their place in the Files tab", () => {
    const stops = [{ files: ['agent/runtime_scope.py:41', 'AGENTS.md'], notes: 'n', questions: ['q?'], title: 'The shim' }]
    const { guides, host, opened } = pane(
      { guides: { 'nousresearch/hermes-agent#7': { head_sha: '1c52ab31cdbf', stops, summary: 's' } }, linked: [A], written: 'nousresearch/hermes-agent#7' },
      'write_review_guide'
    )

    expect(guides).toEqual([A])
    openGuide(host, A)

    // GitHub's anchor for a file is the SHA-256 of its path, `R41` the new side's line 41.
    expect(links(tree(must(opened[0]).node('layer.guide')))).toEqual([
      A.url,
      `${A.url}/files#diff-23f3722fd343ec1ee125a363a0f02523e265489aa453c9fb5f699bd0e8afced4R41`,
      `${A.url}/files#diff-a54ff182c7e8acf56acfd6e4b9c3ff41e2c41a31c9b211b2deb9df75d9a478f9`
    ])
  })
})

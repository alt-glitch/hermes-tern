// App tests: pull requests by key and by click. `tern`, `gh` and the browser opener are scripts on
// PATH that log what they were asked and answer what the test wrote, so each command line is the real one.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

import { Node } from '@stencil-hq/tern'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { storedSessionId } from '../core/ids.js'
import { prRef } from '../prs/links.js'
import { record } from '../wire/json.js'

import { settle, setup } from './appSetup.js'
import { given, key, spanTexts, topNodes } from './fakes.js'

vi.mock('@hermes/shared/prompt-history', () => ({ append: () => undefined, load: () => [] }))
vi.hoisted(() => {
  process.env['TERN_PANE'] = '41'
})

const REPO = 'nousresearch/hermes-agent'
const url = (number: number) => `https://github.com/${REPO}/pull/${number}`
const soon = { interval: 5, timeout: 4000 }

/** The folder of the running test: what each script was asked, and what it answers. */
let dir = ''
const put = (name: string, value: unknown) => writeFileSync(join(dir, name), typeof value === 'string' ? value : JSON.stringify(value))
const log = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').split('\n').slice(0, -1) : [])

// On PATH until this file's process ends, so nothing here can ever reach the real programs.
const bin = mkdtempSync(join(tmpdir(), 'hermes-tern-pulls-bin-'))
process.env['PATH'] = `${bin}${delimiter}${process.env['PATH']}`
process.env['TERN_PANE_SOCKET'] = '/tern.sock'

const script = (name: string, body: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`)
  chmodSync(join(bin, name), 0o755)
}

// A window that has yet to draw the node says so once, in its language.
script('tern', `printf '%s\\n' "$2" >> "$D/tern.log"; sleep 0.05
if [ -f "$D/late" ]; then rm "$D/late"; printf '{"ok":false,"error":"Kein Element: %s"}' "$(printf %s "$2" | tr -d '"')"; else cat "$D/tern"; fi
echo >> "$D/tern.done"`)
// A call answers what was set when it started, once the gate named then is open or the test is over.
script('gh', `out=$(cat "$D/gh.$1" 2>/dev/null); gate=$(cat "$D/gate" 2>/dev/null); echo "$1" >> "$D/gh.log"
while [ -n "$gate" ] && [ -d "$D" ] && [ ! -f "$D/$gate" ]; do sleep 0.02; done
printf '%s' "$out"; echo "$1" >> "$D/gh.done"`)

// One that hangs ends when the test's folder goes.
for (const opener of ['open', 'xdg-open']) {
  script(opener, `echo "$1" >> "$D/browser.log"; while [ -f "$D/hang" ]; do sleep 0.1; done; exit 0`)
}

beforeEach(() => {
  delete process.env['HERMES_TERN_LAUNCH']
  process.env['D'] = dir = mkdtempSync(join(tmpdir(), 'hermes-tern-pulls-'))
  put('tern', { ok: true })
})

afterEach(async () => {
  try {
    await vi.waitFor(() => expect([log('tern.done').length, log('gh.done').length]).toEqual([log('tern.log').length, log('gh.log').length]), soon)
  } finally {
    rmSync(dir, { force: true, recursive: true })
  }
})

const all = (n: Node): Node[] => [n, ...n.children.flatMap(c => (c instanceof Node ? all(c) : []))]

/** Pull request `number` of the repository as GitHub answers it, with its capitals. */
const answer = (number: number, title: string, more: Record<string, unknown> = {}) => ({
  baseRefName: 'main',
  headRefName: `b${number}`,
  isCrossRepository: false,
  number,
  state: 'OPEN',
  title,
  url: `https://github.com/NousResearch/hermes-agent/pull/${number}`,
  ...more
})

/** The app on a chat whose links are `linked`, in a folder; `s2` is another chat, with `other` linked. */
function chat(linked: readonly string[], { guides = {}, other = [] }: { guides?: Record<string, unknown>; other?: readonly string[] } = {}) {
  let sid = 's1'
  const app = setup(
    {
      'plugin.hermes-tern.pull_requests.linked': () => ({ guides, linked: (sid === 's1' ? linked : other).map(u => ({ url: u })) }),
      'session.resume': p => ({ info: { cwd: dir }, session_id: (sid = String(p['session_id'])), subscription_id: 'sub' })
    },
    { features: ['aside'] }
  )
  given.info(app.app, { cwd: dir })
  app.app.prs.adopt()

  const drawn = () => [...topNodes(app.tern.region('dock')), ...topNodes(app.tern.region('layer'))].flatMap(all)
  /** Each address a click opens, by its node's key, from every frame looked at. */
  const links = new Map<string, unknown>()

  const see = () => {
    const now = drawn().filter(n => record(n.props['actions'])?.['click'] === 'open')
    now.forEach(n => links.set(String(n.props['key']), n.props['href']))

    return now.map(n => n.props['href'])
  }

  return {
    ...app,
    /** What each key asked Tern to click, as the addresses of the nodes its selector matches. */
    clicked: () => {
      see()

      return log('tern.log').map(line => {
        const end = /^a11y click "\[data-id\$='(:[0-9a-f]+~41)'\]"$/.exec(line)?.[1]

        return end ? [...new Set([...links].filter(([k]) => k.endsWith(end)).map(([, href]) => href))].join() : `not one plain selector: ${line}`
      })
    },
    command: async (text: string) => {
      await app.type(text)
      await app.press(key('enter'))
    },
    /** The addresses the last frame links to. */
    links: see,
    notices: () => app.app.transcript.entries.flatMap(e => (e.kind === 'notice' ? [e.text] : [])),
    /** The first line of each row of the open sheet or sidebar. */
    rows: () => drawn().filter(n => n.kind === 'item').map(n => (Array.isArray(n.props['label']) ? spanTexts(n.props['label']).join('') : n.props['label'])),
    sheets: () => app.app.overlays.map(o => o.key)
  }
}

const GUIDE = { [`${REPO}#7`]: { stops: [{ files: ['a.py:3', 'b.py'], notes: 'n', title: 't' }], summary: 's' } }

describe('App: pull requests', () => {
  it('the list keeps the picked row while answers arrive above it, and Enter, ↑ and Esc act on it', async () => {
    const layers = [answer(19, 'Base'), answer(20, 'Mine')]
    put('gh.pr', { url: layers[1]?.url })
    const t = chat([])
    await t.command('/prs')
    // Its own answer is on screen before GitHub's stack, which puts a row above it.
    await vi.waitFor(() => expect(t.rows()).toEqual(['#20']), soon)
    put('gh.api', { data: { p0: { pullRequest: { ...layers[1], stack: { entries: { nodes: layers.map((p, i) => ({ position: i + 1, pullRequest: p })) }, number: 1 } } } } })
    await t.press(key('escape'))
    expect(t.sheets()).toEqual([])
    await t.command('/prs')
    await vi.waitFor(() => expect(t.rows()).toEqual(['Base', 'Mine']), soon)

    await t.press(key('enter'))
    await vi.waitFor(() => expect(t.clicked()).toEqual([url(20)]), soon)
    await t.press(key('up'))
    await t.press(key('enter'))
    await vi.waitFor(() => expect(t.clicked()).toEqual([url(20), url(19)]), soon)
  })

  it('/prs N of several clicks that one once it is drawn, in capitals or not, asks GitHub nothing and leaves no sheet', async () => {
    const t = chat(['https://github.com/NousResearch/hermes-agent/pull/7', url(9)])
    await vi.waitFor(() => expect(t.dockText()).toContain('2 PRs'), soon)
    put('late', '')
    await t.command('/prs 7')
    await vi.waitFor(() => expect(t.clicked()).toEqual([url(7), url(7)]), soon)
    await vi.waitFor(() => expect(t.sheets()).toEqual([]), soon)

    expect([log('gh.log'), log('browser.log'), t.notices()]).toEqual([[], [], []])
  })

  it("/guide and the guide's row open it; its keys walk the links, Enter opens one, Esc closes", async () => {
    const t = chat([url(7)], { guides: GUIDE })
    await vi.waitFor(() => expect(t.dockText()).toContain('#7'), soon)
    await t.command('/guide 7')
    expect(t.sheets()).toEqual(['guide'])
    await t.press(key('down'))
    await t.press(key('enter'))
    await vi.waitFor(() => expect(t.clicked()).toEqual([expect.stringMatching(/\/pull\/7\/files#diff-[0-9a-f]{64}R3$/)]), soon)
    await t.press(key('escape'))
    expect(t.sheets()).toEqual([])

    await t.command('/prs')
    await t.press(key('down'))
    await t.press(key('enter'))
    expect(t.sheets()).toEqual(['pulls', 'guide'])
  })

  it("the pill of an only pull request and its sidebar row are links, and ⌥P clicks the pill's", async () => {
    const t = chat([url(7)])
    await vi.waitFor(() => expect(t.links()).toEqual([url(7)]), soon)
    await t.press(key('p', { alt: true }))
    await vi.waitFor(() => expect(t.clicked()).toEqual([url(7)]), soon)
    expect(t.sheets()).toEqual([])

    await t.press(key('s', { alt: true }))
    await vi.waitFor(() => expect(t.links()).toEqual([url(7), url(7)]), soon)
  })

  it("an older look at GitHub shows nothing: not in the chat opened since, nor over a newer look's answer", async () => {
    const t = chat([], { other: [url(7)] })
    const branch = (n: number) => put('gh.pr', { url: url(n) })
    const open = (gate: string) => {
      const calls = log('gh.log').length
      put('gate', gate)

      return t.command('/prs').then(() => vi.waitFor(() => expect(log('gh.log').length).toBeGreaterThan(calls), soon))
    }
    const release = async (gate: string) => {
      put(gate, '')
      await vi.waitFor(() => expect(log('gh.done')).toHaveLength(log('gh.log').length), soon)
      await new Promise(resolve => setTimeout(resolve, 50))
      await settle()
    }

    branch(20)
    await open('')
    await vi.waitFor(() => expect(t.rows()).toEqual(['#20']), soon)
    await t.press(key('escape'))
    await open('first')
    await t.press(key('escape'))
    await t.app.resume(storedSessionId('s2'))
    rmSync(join(dir, 'gh.pr'))
    await release('first')
    // Its own look has not answered: a row more would be the other chat's branch.
    await open('own')
    expect(t.rows()).toEqual(['#7'])
    await release('own')
    expect(t.rows()).toEqual(['#7'])

    await t.press(key('escape'))
    branch(30)
    await open('second')
    await t.press(key('escape'))
    branch(31)
    await open('')
    await vi.waitFor(() => expect(t.rows()).toEqual(['#31', '#7']), soon)
    await release('second')
    expect(t.rows()).toEqual(['#31', '#7'])
  })

  it('an address that is not exactly a pull request is neither listed nor opened, from the gateway, gh or a branch', async () => {
    const hostile = [
      `${url(1)}'],button[title='Stop`,
      `${url(1)}"`,
      `${url(1)}\\`,
      `${url(1)} `,
      `${url(1)}\n`,
      `${url(1)}/files`,
      `${url(1)}?a=b`,
      `${url(1)}#x`,
      'http://github.com/a/b/pull/1',
      'https://user@github.com/a/b/pull/1',
      'https://git[hub].com/a/b/pull/1',
      'https://github.com/../b/pull/1',
      'https://github.com/a/b c/pull/1',
      'https://github.com/a/b/pull/0',
      'https://github.com/a/b/pull/12345678901'
    ]
    expect(hostile.flatMap(u => prRef(u) ?? [])).toEqual([])
    expect(prRef('https://GitHub.com/NousResearch/Hermes-Agent/pull/7')).toEqual(prRef(url(7)))

    const [first = ''] = hostile
    put('gh.pr', { url: first })
    put('gh.api', { data: { p0: { pullRequest: answer(7, 'Renamed', { url: first }) } } })
    const t = chat([...hostile, url(7)])
    await t.command('/prs')
    await vi.waitFor(() => expect(log('gh.done')).toHaveLength(2), soon)
    await vi.waitFor(() => expect(t.app.prs.looking).toBe(false), soon)
    await settle()

    expect(t.rows()).toEqual(['#7'])
    expect(new Set(t.links())).toEqual(new Set([url(7)]))
  })

  it('with no window here a key tries once, then a browser that never returns still gets its notice', async () => {
    put('tern', { error: 'no Tern window on this machine shows this pane', ok: false })
    put('hang', '')
    const t = chat([url(7), url(9)])
    await vi.waitFor(() => expect(t.dockText()).toContain('2 PRs'), soon)
    await t.command('/prs 9')
    await vi.waitFor(() => expect(log('browser.log')).toEqual([url(9)]), soon)
    // The keys are the composer's again while the opener runs.
    expect(t.sheets()).toEqual([])
    await vi.waitFor(() => expect(t.notices()).toEqual([expect.stringMatching(/^Opened #9 in the browser/)]), soon)
    expect(log('tern.log')).toHaveLength(1)
  })
})

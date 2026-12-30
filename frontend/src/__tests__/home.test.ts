import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'

import { Node, View } from '@stencil-hq/tern'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { type CommandHost, localCommand } from '../commands/local.js'
import { entryId } from '../core/ids.js'
import type { HomeCx } from '../home/cx.js'
import { homeOf, readHome, updateHome } from '../home/file.js'
import { catchUpPrompt } from '../home/catchup.js'
import { asksUser, briefing, durationLabel, isFresh, unattendedFor, whenLabel } from '../home/model.js'
import { HomeStore } from '../home/store.js'
import { homeActions, homeView } from '../home/wire.js'
import type { ListedSession } from '../hermes/sessionList.js'
import type { Entry } from '../model.js'
import { homeNodes } from '../view/home.js'
import { entryNode, type TranscriptContext } from '../view/transcript.js'
import { welcomeNode } from '../view/welcome.js'

import { must, spanTexts, stub, tree } from './fakes.js'

/** Noon on 30 Dec 2026, local time. */
const NOW = new Date(2026, 11, 30, 12, 0, 0).getTime()
const HOUR = 60 * 60 * 1000

function row(id: string, over: Partial<ListedSession> = {}): ListedSession {
  return {
    branch: '',
    conversation: id,
    cwd: '/work/app',
    id,
    lastActive: NOW - HOUR,
    lastReply: 'Done.',
    messages: 4,
    model: '',
    pinned: false,
    preview: '',
    running: false,
    source: 'tui',
    startedAt: NOW - 2 * HOUR,
    title: `Chat ${id}`,
    workspace: '/work/app',
    ...over
  }
}

const ids = (rows: readonly { id: string }[]) => rows.map(r => r.id)

/** The briefing over seen times and the times the user acted in each session. */
const brief = (rows: ListedSession[], seen: Record<string, number> = {}, now = NOW, current: string[] = [], touched: Record<string, number> = {}) =>
  briefing(rows, { seen, touched }, now, current)

describe('the briefing', () => {
  it('sorts each conversation into one section by what it waits on', () => {
    const seen = { asked: NOW - 3 * HOUR, done: NOW - 3 * HOUR, old: NOW }
    const b = brief(
      [
        row('asked', { lastReply: 'Should I merge it?' }),
        row('done'),
        row('run', { running: true }),
        row('old', { lastActive: NOW - 2 * HOUR }),
        row('never')
      ],
      seen,
      NOW
    )

    expect(b.sections.map(s => [s.id, ids(s.rows)])).toEqual([
      ['attention', ['asked']],
      ['review', ['done']],
      ['working', ['run']]
    ])
    // Seen after its last activity, or never shown here: nothing new to look at.
    expect(ids(b.recent)).toEqual(['old'])
    expect(b.next?.id).toBe('never')
    expect(b.focus).toMatchObject({ id: 'asked', why: 'attention' })
  })

  it('never lists the open session, empty ones, or old unseen activity', () => {
    const b = brief(
      [row('open'), row('empty', { messages: 0 }), row('stale', { lastActive: NOW - 5 * 24 * HOUR, lastReply: 'Ok?' })],
      { stale: NOW - 6 * 24 * HOUR },
      NOW,
      ['open']
    )

    expect(b.sections).toEqual([])
    expect(ids(b.recent)).toEqual([])
    expect(b.next?.id).toBe('stale')
    expect(b.focus).toMatchObject({ id: 'stale', why: 'continue' })
  })

  it('matches a seen time under either of a row’s ids', () => {
    const b = brief([row('live-1', { conversation: 'stored-1' })], { 'stored-1': NOW }, NOW)

    expect(b.sections).toEqual([])
  })

  it('names yesterday’s two newest and keeps the one to continue out of the recent list', () => {
    const yesterday = new Date(2026, 11, 29, 15).getTime()
    const b = brief(
      [row('y1', { lastActive: yesterday }), row('y2', { lastActive: yesterday - HOUR }), row('y3', { lastActive: yesterday - 2 * HOUR }), row('t1')],
      {},
      NOW
    )

    expect(ids(b.yesterday)).toEqual(['y1', 'y2'])
    expect(b.next?.id).toBe('t1')
    expect(ids(b.recent)).toEqual(['y1', 'y2', 'y3'])
  })

  it('shows the folder a chat ran in, but no place for the home folder', () => {
    const b = brief([row('a'), row('h', { cwd: homedir(), lastActive: NOW - 2 * HOUR, workspace: homedir() })], {}, NOW)

    expect(b.next?.place).toBe('app')
    expect(b.recent.map(r => r.place)).toEqual([''])
  })

  it('reads a question at the end of a reply', () => {
    expect(asksUser('Want me to open the PR?')).toBe(true)
    expect(asksUser('Shall I go on? **')).toBe(true)
    expect(asksUser('Why? Because it was broken. Fixed now.')).toBe(false)
  })

  it('labels times by day', () => {
    expect(whenLabel(NOW - HOUR, NOW)).toMatch(/^Today · /)
    expect(whenLabel(NOW - 24 * HOUR, NOW)).toBe('Yesterday')
    expect(whenLabel(new Date(2026, 11, 3).getTime(), NOW)).toBe('3 Dec')
    expect(whenLabel(new Date(2025, 11, 3).getTime(), NOW)).toBe('3 Dec 2025')
  })
})

describe('runs to catch up on', () => {
  it('counts an hour or more of work since the user last acted in it, and only last night’s', () => {
    const overnight = row('night', { lastActive: NOW - 3 * HOUR, startedAt: NOW - 9 * HOUR })

    // Prompted 8h ago, worked until 3h ago: 5h on its own.
    expect(unattendedFor(overnight, NOW - 8 * HOUR, NOW)).toBe(5 * HOUR)
    // Prompted 3.5h ago: half an hour is not a run to catch up on.
    expect(unattendedFor(overnight, NOW - 3.5 * HOUR, NOW)).toBeUndefined()
    // Never acted in here: it may have been watched elsewhere, so it does not count...
    expect(unattendedFor(overnight, undefined, NOW)).toBeUndefined()
    // ...but a cron job runs on its own from its start.
    expect(unattendedFor(row('cron', { lastActive: NOW - 3 * HOUR, source: 'cron', startedAt: NOW - 5 * HOUR }), undefined, NOW)).toBe(2 * HOUR)
    // Still running: counted to now.
    expect(unattendedFor(row('run', { running: true, startedAt: NOW - 4 * HOUR }), NOW - 2 * HOUR, NOW)).toBe(2 * HOUR)
    // Last week's is not.
    expect(unattendedFor(row('old', { lastActive: NOW - 30 * HOUR, startedAt: NOW - 40 * HOUR }), NOW - 40 * HOUR, NOW)).toBeUndefined()
  })

  it('lists them apart from the other sections and puts the catch-up first unless something asks', () => {
    const away = row('night', { conversation: 'stored-night', lastReply: 'Merged.', startedAt: NOW - 9 * HOUR })
    const touched = { 'stored-night': NOW - 8 * HOUR }
    const b = brief([away, row('run', { running: true })], { run: NOW - 10 * 60_000 }, NOW, [], touched)

    expect(b.away).toMatchObject([{ asked: false, conversation: 'stored-night', id: 'night', worked: 7 * HOUR }])
    expect(b.sections.map(s => s.id)).toEqual(['working'])
    expect(b.focus).toMatchObject({ id: 'night', why: 'away' })

    const asking = brief([away, row('q', { lastReply: 'Ship it?' })], { q: NOW - 3 * HOUR }, NOW, [], touched)
    expect(asking.focus).toMatchObject({ id: 'q', why: 'attention' })
  })

  it('asks for the brief in pstack’s shape, naming each run by its stored id', () => {
    const night = row('night', { conversation: 'stored-night', lastReply: 'Retry?', source: 'cron', startedAt: NOW - 9 * HOUR, title: 'Nightly e2e' })
    const prompt = catchUpPrompt([must(brief([night]).away[0])])

    expect(prompt).toContain('1. "Nightly e2e" (session_id stored-night) in app: worked 8h, last active')
    expect(prompt).toContain('its last reply asked me something')
    expect(prompt).toContain('session_search')
    expect(prompt).toContain('change nothing')
    for (const part of ['**Capsule**', '**Threads**', '`[open PR #N]`', '**Problems**', '**Next move**']) {
      expect(prompt).toContain(part)
    }
  })

  it('labels a run’s length', () => {
    expect(durationLabel(45 * 60_000)).toBe('45m')
    expect(durationLabel(2 * HOUR)).toBe('2h')
    expect(durationLabel(3 * HOUR + 20 * 60_000)).toBe('3h 20m')
  })
})

describe('home.json', () => {
  let dir = ''
  afterEach(() => {
    if (dir) {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  it('reads every part of the wrong shape as its default', () => {
    expect(homeOf({ mode: 'wide', notes: [{ id: 1 }, { id: 'n', text: 'hi' }], seen: { a: 'x', b: 2 }, touched: [3] })).toEqual({
      mode: 'daily',
      notes: [{ at: 0, id: 'n', text: 'hi' }],
      seen: { b: 2 },
      touched: {}
    })
    expect(homeOf('nope')).toEqual({ mode: 'daily', notes: [], seen: {}, touched: {} })
  })

  it('merges a change into what another pane wrote, and keeps the newest seen times', () => {
    dir = mkdtempSync(join(tmpdir(), 'home-test-'))
    const file = join(dir, 'home.json')
    writeFileSync(file, JSON.stringify({ mode: 'focus', notes: [], seen: Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`s${i}`, i])) }))

    const out = updateHome(file, h => ({ ...h, seen: { ...h.seen, fresh: 10_000 } }))

    expect(out.mode).toBe('focus')
    expect(Object.keys(out.seen)).toHaveLength(500)
    expect(out.seen['fresh']).toBe(10_000)
    expect(out.seen['s0']).toBeUndefined()
    expect(readHome(file)).toEqual(out)
  })
})

function store(dir: string) {
  const changed = vi.fn()
  const home = new HomeStore({ changed, current: () => [], enabled: () => true, file: join(dir, 'home.json'), gw: stub({}), now: () => NOW, visible: () => true })

  return { changed, home }
}

describe('the home store and its controls', () => {
  let dir = ''
  afterEach(() => {
    if (dir) {
      rmSync(dir, { force: true, recursive: true })
    }
  })

  it('keeps notes and the layout in the file, and moves a note into the composer', () => {
    dir = mkdtempSync(join(tmpdir(), 'home-test-'))
    const { changed, home } = store(dir)
    const composer = { set: vi.fn((t: string) => (composer.text = t)), text: '  ' }
    const w = { changed, composer, home, notice: vi.fn(), resume: vi.fn(async () => undefined), submit: vi.fn() }
    const on = homeActions(w)

    on.saveDraft()
    expect(home.notes).toEqual([])

    composer.text = 'ship the home'
    on.saveDraft()
    expect(home.notes.map(n => n.text)).toEqual(['ship the home'])
    expect(composer.set).toHaveBeenLastCalledWith('')

    on.useNote(must(home.notes[0]).id)
    expect(composer.text).toBe('ship the home')

    on.setMode('focus')
    on.dropNote(must(home.notes[0]).id)
    expect(readHome(join(dir, 'home.json'))).toMatchObject({ mode: 'focus', notes: [] })

    on.open('stored-9')
    expect(w.resume).toHaveBeenCalledWith('stored-9')

    const rev = home.rev
    composer.text = 'x'
    expect(homeView(w, on)(NOW).rev).toBe(rev * 2 + 1)

    // Nothing ran away: Catch me up sends nothing.
    on.catchUp()
    expect(w.submit).not.toHaveBeenCalled()

    // One did: the prompt goes, and the run is seen (it leaves the list).
    home.rows = [row('night', { conversation: 'stored-night', source: 'cron', startedAt: NOW - 9 * HOUR })]
    expect(home.briefing(NOW).away).toHaveLength(1)
    on.catchUp()
    expect(w.submit).toHaveBeenCalledWith(expect.stringContaining('session_id stored-night'))
    expect(home.briefing(NOW).away).toEqual([])
    home.dispose()
  })

  it('shows a conversation as opening until its resume lands, and ignores clicks meanwhile', async () => {
    dir = mkdtempSync(join(tmpdir(), 'home-test-'))
    const { changed, home } = store(dir)
    let land: () => void = () => undefined
    let fail: (e: Error) => void = () => undefined
    const resume = vi.fn(() => new Promise<void>((resolve, reject) => ((land = resolve), (fail = reject))))
    const w = { changed, composer: { set: vi.fn(), text: '' }, home, notice: vi.fn(), resume, submit: vi.fn() }
    const on = homeActions(w)

    on.open('stored-9')
    expect(homeView(w, on)(NOW).opening).toBe('stored-9')
    on.open('stored-8')
    expect(resume).toHaveBeenCalledTimes(1)

    land()
    await vi.waitFor(() => expect(home.opening).toBeUndefined())

    on.open('stored-8')
    fail(new Error('session not found'))
    await vi.waitFor(() => expect(home.opening).toBeUndefined())
    expect(w.notice).toHaveBeenCalledWith('Could not resume: session not found', 'error')
    home.dispose()
  })

  it('lists what the gateway answers, and says so when it cannot read', async () => {
    dir = mkdtempSync(join(tmpdir(), 'home-test-'))
    const request = vi.fn(async (method: string, params: { scope?: string }) =>
      method === 'session.list' && params.scope === 'stored'
        ? { next_cursor: null, sessions: [{ id: 'a', message_count: 2, session_id: 'a', title: 'Alpha' }] }
        : { sessions: [] }
    )
    const home = new HomeStore({ changed: vi.fn(), current: () => [], enabled: () => true, file: join(dir, 'home.json'), gw: stub({ request }), now: () => NOW, visible: () => true })

    await home.refresh()
    expect(home.state).toBe('ready')
    expect(home.rows.map(r => r.title)).toEqual(['Alpha'])
    home.dispose()

    const broken = new HomeStore({
      changed: vi.fn(),
      current: () => [],
      enabled: () => true,
      file: join(dir, 'home.json'),
      gw: stub({ request: vi.fn(async () => Promise.reject(new Error('down'))) }),
      visible: () => true
    })
    await broken.refresh()
    expect(broken.state).toBe('error')
    broken.dispose()
  })
})

function cx(over: Partial<HomeCx> = {}): HomeCx {
  const rows = [row('a', { lastReply: 'Merge?' }), row('b', { running: true }), row('c'), row('d'), row('e'), row('f')]
  const seen = { a: NOW - 3 * HOUR }

  return {
    brief: brief(rows, seen, NOW),
    draft: false,
    expanded: new Set(),
    mode: 'daily',
    notes: [{ at: NOW, id: 'n1', text: 'a note' }],
    now: NOW,
    on: { catchUp: vi.fn(), dropNote: vi.fn(), open: vi.fn(), saveDraft: vi.fn(), setMode: vi.fn(), toggle: vi.fn(), useNote: vi.fn() },
    rev: 1,
    state: 'ready',
    ...over
  }
}

function texts(n: ReturnType<typeof tree>): string[] {
  return [
    ...spanTexts(n.p?.['spans']),
    ...(typeof n.p?.['label'] === 'string' ? [n.p['label']] : []),
    ...(typeof n.p?.['text'] === 'string' ? [n.p['text']] : []),
    ...(n.c ?? []).flatMap(texts)
  ]
}

describe('the home view', () => {
  it('draws each layout through the renderer’s key check', () => {
    for (const mode of ['daily', 'focus', 'ask'] as const) {
      const el = welcomeNode(`w-${mode}`, { home: cx({ mode, rev: mode.length }), version: 'v1' })

      expect(() => View.from({ main: [el] })).not.toThrow()
    }
  })

  it('puts the greeting above the composer’s slot and the sections below it', () => {
    const [above, below] = homeNodes(cx()).map(tree)
    const words = texts(must(below))

    expect(texts(must(above))).toEqual(expect.arrayContaining(['Hey there,', 'welcome back.']))
    expect(words).toEqual(expect.arrayContaining(['Needs you', 'Working', 'Today', 'Notes', 'a note', 'Recent chats']))
  })

  it('leads with the catch-up card, its button sending the catch-up, also as the one thing', () => {
    const away = brief([row('night', { source: 'cron', startedAt: NOW - 9 * HOUR, title: 'Nightly e2e' })])
    const daily = cx({ brief: away })
    const [, below] = homeNodes(daily).map(tree)
    const card = must(must(below).c?.[0])

    expect(card.p?.['role']).toBe('hermes.home.away')
    expect(texts(card)).toEqual(expect.arrayContaining(['While you were away', '1 run worked 8h on its own', 'Catch me up', 'Nightly e2e']))
    expect(JSON.stringify(card)).toContain('8h · done')
    expect(texts(must(below))).not.toContain('You’re all caught up.')

    const [, one] = homeNodes(cx({ brief: away, mode: 'focus' })).map(tree)
    expect(must(one).c?.[0]?.p?.['role']).toBe('hermes.home.away')
  })

  it('keeps only the one thing in focus, and only the greeting when asking first', () => {
    const focus = homeNodes(cx({ mode: 'focus' })).map(tree)
    const ask = homeNodes(cx({ mode: 'ask' })).map(tree)

    expect(texts(must(focus[1]))).toEqual(expect.arrayContaining(['One thing', 'Chat a', 'It asked you something']))
    expect(ask).toHaveLength(1)
    expect(texts(must(ask[0]))).toContain('what’s on your mind?')
  })

  it('leaves the plain lockup once the session has a prompt', () => {
    const plain = tree(welcomeNode('w-plain', { version: 'v1' }))

    expect(JSON.stringify(plain)).not.toContain('hermes.home')
  })

  it('draws the card again when the home changed, and reuses it while nothing did', () => {
    const first = welcomeNode('w-memo', { home: cx({ rev: 1 }), version: 'v1' })

    expect(welcomeNode('w-memo', { home: cx({ rev: 1 }), version: 'v1' })).toBe(first)

    const next = welcomeNode('w-memo', { home: cx({ notes: [{ at: NOW, id: 'n2', text: 'newer note' }], rev: 2 }), version: 'v1' })

    expect(texts(tree(next))).toContain('newer note')
  })
})

describe('fresh sessions', () => {
  it('counts notices as fresh but not a prompt or a turn', () => {
    const welcome: Entry = { id: entryId('w'), kind: 'welcome' }

    expect(isFresh([welcome, stub<Entry>({ kind: 'notice' })])).toBe(true)
    expect(isFresh([welcome, stub<Entry>({ kind: 'user' })])).toBe(false)
  })
})

describe('Save as note', () => {
  it('is gone as /note, and is a right-click on a prompt and on a finished answer instead', () => {
    expect(localCommand('note')).toBeUndefined()

    const note = vi.fn()
    const cx: TranscriptContext = { copy: () => undefined, note, now: NOW, welcome: { version: '' } }
    const prompt = stub<Entry>({ at: NOW, id: entryId('u1'), kind: 'user', text: 'call the bank' })
    const answer = (status: 'done' | 'live'): Entry => ({
      blocks: [{ id: entryId('b1'), kind: 'text', text: 'Ship it on Friday.' }],
      end: status === 'done' ? { endedAt: NOW, status } : { status },
      id: entryId(`t-${status}`),
      kind: 'turn',
      rev: 0,
      startedAt: NOW - 1000
    })
    const menu = (e: Entry) => {
      const n = entryNode(e, 'main.x', cx)

      return n instanceof Node ? n.handlers?.onMenu?.['save-as-note'] : undefined
    }

    void menu(prompt)?.({ act: 'save-as-note', ev: 'action', id: 'x', raw: {}, sf: 'hermes' })
    expect(note).toHaveBeenLastCalledWith('call the bank')
    void menu(answer('done'))?.({ act: 'save-as-note', ev: 'action', id: 'x', raw: {}, sf: 'hermes' })
    expect(note).toHaveBeenLastCalledWith('Ship it on Friday.')
    // A streaming answer has no menu yet: its text is not final.
    expect(menu(answer('live'))).toBeUndefined()
  })

  it('pins each note to the home as a sticky, with its time, use and delete', () => {
    const [, below] = homeNodes(cx({ notes: [{ at: NOW - HOUR, id: 'n1', text: 'call the bank' }] })).map(tree)
    const board = JSON.stringify(below)

    expect(board).toContain('hermes.home.sticky')
    expect(board).toContain('call the bank')
    expect(board).toContain('Put this note in the composer')
    expect(board).toContain('Delete note')
    expect(texts(must(homeNodes(cx({ notes: [] })).map(tree)[1]))).toContain(
      'Nothing pinned yet. Right-click a message and choose Save as note, or save the draft you are typing.'
    )
  })
})
describe('the home experiment', () => {
  it('reads, keeps and records nothing while it is off', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'home-off-'))
    const request = vi.fn(async () => ({ sessions: [] }))
    const home = new HomeStore({ changed: vi.fn(), current: () => [], enabled: () => false, file: join(dir, 'home.json'), gw: stub({ request }), now: () => NOW, visible: () => true })

    await home.refresh()
    home.see(['a'])
    home.touch(['a'])
    expect(home.addNote('call the bank')).toBe(false)

    expect(request).not.toHaveBeenCalled()
    expect(existsSync(join(dir, 'home.json'))).toBe(false)
    home.dispose()
    rmSync(dir, { force: true, recursive: true })
  })

  it('is turned on and off with /experiments home on|off, and the picker without an argument', () => {
    const notice = vi.fn()
    const setExperiment = vi.fn()
    const open = vi.fn()
    const host = stub<CommandHost>({ experiments: { home: false }, open, setExperiment, transcript: { notice } })
    const command = must(localCommand('experiments'))

    void command.run(host, 'home on')
    expect(setExperiment).toHaveBeenLastCalledWith('home', true)
    void command.run(host, 'home off')
    expect(setExperiment).toHaveBeenLastCalledWith('home', false)
    void command.run(host, 'home maybe')
    expect(notice).toHaveBeenLastCalledWith('Usage: /experiments [home on|off]', 'warning')
    void command.run(host, '')
    expect(open).toHaveBeenCalledTimes(1)
  })
})

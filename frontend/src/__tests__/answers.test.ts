// An answer to a question sheet, through the whole app: keys in, gateway requests out, and what the
// sheet and the transcript say when the answer does not land, or is given somewhere else.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type Key, type NodeJson } from '@stencil-hq/tern'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TYPING_PAUSE_MS } from '../prompts/approval.js'

import { FakeGateway, fakeTern, key, must, settle, spanTexts, tree } from './fakes.js'

process.env['HERMES_HOME'] = mkdtempSync(join(tmpdir(), 'hermes-tern-answers-'))

const { App } = await import('../app/chat.js')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
})
afterEach(() => {
  vi.useRealTimers()
})

/** The app on session s1; `waiting` is what the gateway still asks, which every resume sends again. */
async function started() {
  const gw = new FakeGateway()
  const waiting: Record<string, unknown>[] = []
  const snapshot = () => ({ info: { stored_session_id: 's1' }, prompts: [...waiting], running: true, session_id: 's1', subscription_id: 'sub1' })
  gw.handlers.set('setup.status', () => ({ provider_configured: true }))
  gw.handlers.set('session.create', snapshot)
  gw.handlers.set('session.resume', snapshot)
  const ask = (prompt: Record<string, unknown>) => gw.event({ payload: prompt, session_id: 's1', type: 'approval.request' })
  gw.hydrateSharedPrompts = () => waiting.forEach(ask)

  const tern = fakeTern()
  const app = new App(tern.session, gw.client, '')
  void app.run()
  gw.event({ payload: {}, type: 'gateway.ready' })
  await settle(gw)

  const press = async (k: Key | string) => {
    tern.press(k)
    await settle(gw)
  }

  const nodes = (n: NodeJson): NodeJson[] => [n, ...(n.c ?? []).flatMap(nodes)]
  /** The open sheet's nodes, and every text it shows. */
  const sheet = () => nodes(tree(must(app.overlays.at(-1), 'an open sheet').node('layer.sheet')))
  const text = () => sheet().flatMap(n => [n.p?.['text'], ...spanTexts(n.p?.['spans'])]).filter(t => typeof t === 'string').join(' ')
  const notices = () => app.transcript.entries.flatMap(e => (e.kind === 'notice' ? [e.text] : []))

  return {
    app,
    /** The gateway asks, and the user stops typing long enough for a key to be an answer. */
    ask: (prompt: Record<string, unknown>) => {
      waiting.push(prompt)
      ask(prompt)
      vi.setSystemTime(Date.now() + TYPING_PAUSE_MS)
    },
    gw,
    notices,
    press,
    sheet,
    text
  }
}

describe('an answer that does not land', () => {
  it('keeps the sheet and the choice across a dropped connection, sends nothing by itself, and closes with a line once another screen answers', async () => {
    const { app, ask, gw, notices, press, sheet, text } = await started()
    const scope = () => sheet().flatMap(n => (n.k === 'tool' ? [n.p?.['ask']] : []))
    let drop: (error: Error) => void = () => undefined
    gw.handlers.set('approval.respond', () => new Promise((_, reject) => (drop = reject)))
    ask({ command: 'rm -rf build', execution_generation: 3, prompt_id: 'p1' })
    await press('down')
    await press('enter')

    drop(new Error('gateway exited'))
    gw.emit('exit', null)
    await settle(gw)
    expect(text()).toMatch(/Disconnected from Hermes/)
    await press('enter')

    gw.event({ payload: {}, type: 'gateway.ready' })
    await settle(gw)
    expect(text()).toMatch(/Not answered \(For this session\): the connection dropped/)
    expect(scope()).toEqual([expect.objectContaining({ scope: 'session' })])
    expect(gw.sent('approval.respond')).toHaveLength(1)

    gw.event({ payload: { execution_generation: 3, prompt_id: 'p1' }, session_id: 's1', type: 'approval.settled' })
    expect(app.overlays).toEqual([])
    expect(notices()).toContain('Approval answered or stopped on another screen.')
  })

  it('a Deny stays a Deny whatever is pressed while it is on its way, and says why it failed once the sheet is gone', async () => {
    const { ask, gw, notices, press } = await started()
    let fail: (error: Error) => void = () => undefined
    gw.handlers.set('approval.respond', () => new Promise((_, reject) => (fail = reject)))
    ask({ command: 'rm -rf build', execution_generation: 3, prompt_id: 'p1' })
    await press('n')
    await press('a')
    fail(new Error('busy'))
    await settle(gw)
    await press('enter')
    expect(gw.sent('approval.respond').map(p => p['choice'])).toEqual(['deny', 'deny'])

    gw.event({ payload: { execution_generation: 3, prompt_id: 'p1' }, session_id: 's1', type: 'approval.settled' })
    fail(new Error('stale_generation'))
    await settle(gw)
    expect(notices()).toContain('Not answered (Deny): the turn that asked has ended.')
  })

  it('keeps a typed password on the sheet when the write is refused, and sends it once when asked again', async () => {
    const { app, gw, press, text } = await started()
    const respond = vi.fn<(result: Record<string, unknown>) => boolean>().mockReturnValueOnce(false).mockReturnValue(true)
    gw.emit('request', { fail: () => undefined, id: 'srq-1', method: 'sudo', params: { session_id: 's1' }, respond })

    for (const ch of 'hunter2') {
      await press(key(ch, { text: ch }))
    }

    await press('enter')
    expect(text()).toMatch(/Not answered: there is no connection/)
    expect(text()).not.toContain('hunter2')

    await press('enter')
    expect(respond.mock.calls).toEqual([[{ value: 'hunter2' }], [{ value: 'hunter2' }]])
    expect(app.overlays).toEqual([])
  })
})

describe('a card of several jobs', () => {
  it('allows exactly the jobs still picked, and none when none is', async () => {
    const { ask, gw, press } = await started()
    const jobs = ['digest', 'backup', 'watch'].map((name, i) => ({ index: i + 1, name, summary: `"${name}" (every 30m)` }))
    gw.handlers.set('approval.respond', () => ({ status: 'resolved' }))
    ask({ approval_kind: 'schedule', choices: ['once', 'deny', 'session', 'always'], execution_generation: 3, jobs, prompt_id: 'p1' })

    for (const k of ['1', '2', '3', 'enter', 'a']) {
      await press(k)
    }

    expect(gw.sent('approval.respond')).toEqual([])

    for (const k of ['1', '3', 'enter']) {
      await press(k)
    }

    expect(gw.sent('approval.respond')).toEqual([{ choice: 'once', execution_generation: 3, include: [1, 3], prompt_id: 'p1', session_id: 's1' }])
  })
})

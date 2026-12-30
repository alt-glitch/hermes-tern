// App tests: Enter while a turn runs (busy_input_mode) and prompts around a compaction.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { storedSessionId } from '../core/ids.js'

import { type App, busy, settle, setup } from './appSetup.js'
import { given, key, must, type Reply } from './fakes.js'

vi.mock('@hermes/shared/prompt-history', () => ({ append: () => undefined, load: () => [] }))

beforeEach(() => {
  delete process.env['HERMES_TERN_LAUNCH']
})

afterEach(() => {
  vi.useRealTimers()
})

const session = (mode: string): Record<string, Reply> => ({
  'config.get': p => (p['key'] === 'busy' ? { key: 'busy', value: mode } : {}),
  'session.create': () => ({ info: {}, session_id: 's1', subscription_id: 'sub1' }),
  'session.resume': () => ({ execution_generation: 7 }),
  'setup.status': () => ({ provider_configured: true })
})

const users = (app: InstanceType<typeof App>) => app.transcript.entries.flatMap(e => (e.kind === 'user' ? [e.text] : []))

describe('App: compaction', () => {
  const status = (kind: string, text = '') => ({ payload: { kind, text }, session_id: 's1', type: 'status.update' })

  it('a prompt sent while /compress runs (no turn) waits in the queue, with no Steer, and shows in the dock', async () => {
    const { app, emit, press, queuedRows, sent, type } = setup({ 'prompt.submit': () => ({ admission_id: 'a1', status: 'queued' }) })
    emit('event', status('compressing', '⠋ compressing 12 messages (~40,000 tok)…'))
    await type('after it')
    await press(key('enter'))

    expect(sent('prompt.submit')).toMatchObject([{ queued: true, text: 'after it' }])
    expect(users(app)).toEqual([])
    expect(queuedRows()).toEqual([{ actions: ['edit'], text: 'after it' }])
    expect(JSON.stringify(app.transcript.entries)).toContain('"status":"running"')
  })

  it('a compaction inside a turn still offers Steer on a queued prompt (Hermes holds it until the compaction ends)', async () => {
    const { app, emit, press, queuedRows, type } = setup({ 'prompt.submit': () => ({ admission_id: 'a1', status: 'queued' }) })
    given.busy(app.stores, { ...busy })
    emit('event', { payload: {}, session_id: 's1', type: 'message.start' })
    emit('event', status('compacting', '🗜️ Compacting context — summarizing earlier conversation so I can continue...'))
    await settle()
    expect(app.stores.activity.busy?.label).toBe('Compacting context…')

    await type('look at the tests too')
    await press(key('enter'))
    expect(queuedRows()).toEqual([{ actions: ['steer', 'edit'], text: 'look at the tests too' }])
  })
})

describe('App: Enter while a turn runs (busy_input_mode)', () => {
  it('queue: admits the prompt to the gateway at once, shows it queued, and paints its bubble when it starts', async () => {
    const { app, attach, emit, press, queuedRows, sent, type } = setup({ 'prompt.submit': () => ({ admission_id: 'a1', status: 'queued' }) })
    given.busy(app.stores, { ...busy })
    await attach()
    await type('next one')
    await press(key('enter'))

    const [submit] = sent('prompt.submit')
    expect(submit).toMatchObject({ attachments: [{ path: '/uploads/1.png' }], queued: true, session_id: 's1', text: 'next one' })
    expect(app.stores.queue.held).toEqual([])
    expect(users(app)).toEqual([])
    expect(queuedRows()).toEqual([{ actions: ['edit'], note: 'has images: waits for this turn', text: 'next one ↵ 📎 1 image' }])

    const row = { admission_id: 'a1', input_id: must(submit)['submission_id'], status: 'queued', user: 'next one' }
    emit('event', { payload: { pending_submissions: [row] }, session_id: 's1', type: 'session.info' })
    emit('event', { payload: { text: 'first reply' }, session_id: 's1', type: 'message.complete' })
    emit('event', { payload: {}, session_id: 's1', type: 'message.start' })
    emit('event', { payload: { pending_submissions: [{ ...row, status: 'started' }] }, session_id: 's1', type: 'session.info' })
    await settle()

    // After the reply it waited for, before the turn it opened; and only once.
    expect(users(app)).toEqual(['next one'])
    expect(app.transcript.entries.findLast(e => e.kind === 'user')).toMatchObject({ attachments: [{ kind: 'image' }] })
    expect(app.transcript.entries.map(e => e.kind).slice(-2)).toEqual(['user', 'turn'])
    expect(queuedRows()).toEqual([])
  })

  it('a skill invoked while a turn runs is queued like a prompt: the queue and its bubble show the invocation, not the body', async () => {
    const body = '[IMPORTANT: The user has invoked the "fanout" skill…]\n\n…the skill body…'
    const { app, emit, press, queuedRows, sent, type } = setup({
      'prompt.submit': () => ({ admission_id: 'a1', status: 'queued' }),
      'slash.exec': () => ({ display: '/fanout if needed', message: body, name: 'fanout', type: 'skill' })
    })
    given.busy(app.stores, { ...busy })
    await type('/fanout if needed')
    await press(key('enter'))
    await settle()

    const [submit] = sent('prompt.submit')
    expect(submit).toMatchObject({ queued: true, text: body })
    expect(users(app)).toEqual([])
    expect(queuedRows()).toEqual([{ actions: ['steer', 'edit'], text: '/fanout if needed' }])

    const row = { admission_id: 'a1', input_id: must(submit)['submission_id'], status: 'queued', user: body }
    emit('event', { payload: { pending_submissions: [row] }, session_id: 's1', type: 'session.info' })
    emit('event', { payload: { text: 'first reply' }, session_id: 's1', type: 'message.complete' })
    emit('event', { payload: {}, session_id: 's1', type: 'message.start' })
    emit('event', { payload: { pending_submissions: [{ ...row, status: 'started' }] }, session_id: 's1', type: 'session.info' })
    await settle()

    expect(users(app)).toEqual(['/fanout if needed'])
    expect(app.transcript.entries.map(e => e.kind).slice(-2)).toEqual(['user', 'turn'])
  })

  it('a prompt sent while idle gets one bubble, even when the gateway reports it queued then started', async () => {
    const { app, emit, press, sent, type } = setup()
    await type('hello')
    await press(key('enter'))
    const row = { admission_id: 'a1', input_id: must(sent('prompt.submit')[0])['submission_id'], status: 'queued', user: 'hello' }

    emit('event', { payload: { pending_submissions: [row] }, session_id: 's1', type: 'session.info' })
    emit('event', { payload: { pending_submissions: [{ ...row, status: 'started' }] }, session_id: 's1', type: 'session.info' })
    await settle()

    expect(users(app)).toEqual(['hello'])
  })

  it("shows another window's queued prompt read-only, and its bubble when it starts", async () => {
    const { app, emit, queuedRows } = setup()
    given.busy(app.stores, { ...busy })
    const row = { admission_id: 'b1', input_id: 'theirs', status: 'queued', user: 'from desktop' }

    emit('event', { payload: { pending_submissions: [row] }, session_id: 's1', type: 'session.info' })
    await settle()
    expect(queuedRows()).toEqual([{ actions: [], text: 'from desktop' }])

    emit('event', { payload: { pending_submissions: [{ ...row, status: 'started' }] }, session_id: 's1', type: 'session.info' })
    await settle()
    expect(users(app)).toEqual(['from desktop'])
  })

  it("a queued row's Steer withdraws it from the gateway's queue and steers the turn; its cancelled completion does not end the turn", async () => {
    const { app, emit, press, queuedRows, sent, type } = setup({
      'prompt.cancel': () => ({ admission_id: 'a1', outcome: 'cancelled', status: 'terminal' }),
      'prompt.submit': () => ({ admission_id: 'a1', status: 'queued' }),
      'session.resume': () => ({ execution_generation: 7 }),
      'session.steer': () => ({ status: 'queued' })
    })
    given.busy(app.stores, { ...busy })
    app.transcript.messageStart()
    await type('use tabs')
    await press(key('enter'))
    const row = { admission_id: 'a1', input_id: must(sent('prompt.submit')[0])['submission_id'], status: 'queued', user: 'use tabs' }
    emit('event', { payload: { pending_submissions: [row] }, session_id: 's1', type: 'session.info' })
    await settle()
    expect(queuedRows()).toEqual([{ actions: ['steer', 'edit'], text: 'use tabs' }])

    await press(key('enter', { alt: true }))
    await vi.waitFor(() => expect(sent('session.steer')).toHaveLength(1))
    emit('event', { payload: { admission_id: 'a1', content: '', outcome: 'cancelled', text: '' }, session_id: 's1', type: 'message.complete' })
    emit('event', { payload: { pending_submissions: [] }, session_id: 's1', type: 'session.info' })
    await settle()

    expect(sent('prompt.cancel')).toEqual([{ admission_id: 'a1', session_id: 's1' }])
    expect(sent('session.steer')[0]).toMatchObject({ execution_generation: 7, session_id: 's1', text: 'use tabs' })
    expect(app.transcript.live?.blocks.map(b => b.kind)).toEqual(['steer'])
    expect(app.stores.activity.busy).not.toBeNull()
    expect(queuedRows()).toEqual([])
  })

  it("a queued row's Edit takes it out of the gateway's queue and back into the composer", async () => {
    const { app, emit, press, sent, type } = setup({
      'prompt.cancel': () => ({ status: 'terminal' }),
      'prompt.submit': () => ({ admission_id: 'a1', status: 'queued' })
    })
    given.busy(app.stores, { ...busy })
    await type('fix me')
    await press(key('enter'))
    const row = { admission_id: 'a1', input_id: must(sent('prompt.submit')[0])['submission_id'], status: 'queued', user: 'fix me' }
    emit('event', { payload: { pending_submissions: [row] }, session_id: 's1', type: 'session.info' })

    await press(key('up', { alt: true }))
    await vi.waitFor(() => expect(app.stores.composer.text).toBe('fix me'))
    expect(sent('prompt.cancel')).toHaveLength(1)
  })

  it('steer: injects the prompt into the turn; a refused steer is queued instead', async () => {
    let steer = { status: 'queued' }
    const { app, emit, press, sent, type } = setup({
      ...session('steer'),
      'prompt.submit': () => ({ admission_id: 'a1', status: 'queued' }),
      'session.steer': () => steer
    })
    emit('event', { payload: {}, type: 'gateway.ready' })
    await vi.waitFor(() => expect(sent('config.get')).toContainEqual({ key: 'busy', session_id: 's1' }))
    await settle()
    given.busy(app.stores, { ...busy })
    app.transcript.messageStart()

    await type('look at the tests too')
    await press(key('enter'))
    await vi.waitFor(() => expect(sent('session.steer')).toHaveLength(1))
    expect(sent('session.steer')[0]).toMatchObject({ execution_generation: 7, text: 'look at the tests too' })
    expect(app.transcript.live?.blocks.at(-1)).toMatchObject({ kind: 'steer', text: 'look at the tests too' })
    expect(sent('prompt.submit')).toEqual([])

    steer = { status: 'rejected' }
    await type('then this')
    await press(key('enter'))
    await vi.waitFor(() => expect(sent('prompt.submit')).toHaveLength(1))
    expect(sent('prompt.submit')[0]).toMatchObject({ queued: true, text: 'then this' })
  })

  it('interrupt: redirects the turn with the prompt (session.redirect)', async () => {
    const { app, emit, press, sent, type } = setup({ ...session('interrupt'), 'session.redirect': () => ({ status: 'redirected' }) })
    emit('event', { payload: {}, type: 'gateway.ready' })
    await vi.waitFor(() => expect(sent('config.get')).toContainEqual({ key: 'busy', session_id: 's1' }))
    await settle()
    given.busy(app.stores, { ...busy })

    await type('no, use rust')
    await press(key('enter'))
    await vi.waitFor(() => expect(sent('session.redirect')).toHaveLength(1))
    expect(sent('session.redirect')[0]).toEqual({ execution_generation: 7, session_id: 's1', text: 'no, use rust' })
    expect(sent('prompt.submit')).toEqual([])
  })

  it('/queue queues behind the turn whatever the mode says', async () => {
    const { app, emit, press, sent, type } = setup({ ...session('steer'), 'prompt.submit': () => ({ admission_id: 'a1' }) })
    emit('event', { payload: {}, type: 'gateway.ready' })
    await vi.waitFor(() => expect(sent('config.get')).toContainEqual({ key: 'busy', session_id: 's1' }))
    await settle()
    given.busy(app.stores, { ...busy })

    await type('/queue later please')
    await press(key('enter'))
    await vi.waitFor(() => expect(sent('prompt.submit')).toHaveLength(1))
    expect(sent('session.steer')).toEqual([])
  })
})

describe('App: prompts during a model pick', () => {
  it('steers and redirects the running turn while the pick is on its way, and queues at the deferred receipt rather than turn end', async () => {
    const receipt = Promise.withResolvers<unknown>()
    const { app, emit, press, sent, type } = setup({
      'prompt.submit': () => ({ admission_id: 'a1', status: 'queued' }),
      'session.mutate': () => receipt.promise,
      'session.redirect': () => ({ status: 'redirected' }),
      'session.resume': () => ({ execution_generation: 7, revision: 1 }),
      'session.steer': () => ({ status: 'queued' })
    })
    given.info(app, { model: 'original' })
    given.busy(app.stores, { ...busy })
    await type('/model next')
    await press(key('enter'))
    await type('later')
    await press(key('enter'))
    app.stores.state.busyMode = 'steer'
    await type('now')
    await press(key('enter'))
    app.stores.state.busyMode = 'interrupt'
    await type('instead')
    await press(key('enter'))
    expect.soft(sent('session.steer')).toMatchObject([{ text: 'now' }])
    expect.soft(sent('session.redirect')).toMatchObject([{ text: 'instead' }])
    expect(sent('prompt.submit')).toEqual([])
    receipt.resolve({ model: 'next', status: 'deferred' })
    await settle()
    expect.soft(sent('prompt.submit')).toMatchObject([{ queued: true, text: 'later' }])
    app.stores.state.busyMode = 'queue'
    await type('another')
    await press(key('enter'))
    expect.soft(sent('prompt.submit')[1]).toMatchObject({ queued: true, text: 'another' })
    emit('event', { payload: { model: 'original', operation: 'model', status: 'refused', target_model: 'next' }, session_id: 's1', type: 'session.updated' })
    await settle()
    expect(app.transcript.entries).toContainEqual(expect.objectContaining({ text: expect.stringMatching(/queued.*original/i) }))
  })

  it('returns a waiting message and its images to their own chat only, whether the view leaves, the gateway drops or the chat was never stored', async () => {
    const picks: PromiseWithResolvers<unknown>[] = []
    const opening: Promise<unknown>[] = []
    const { app, attach, emit, press, sent, type } = setup({
      'session.mutate': () => {
        const pick = Promise.withResolvers<unknown>()
        picks.push(pick)

        return pick.promise
      },
      'session.resume': async p => {
        await opening.at(-1)

        return { execution_generation: 1, revision: 1, session_id: crypto.randomUUID(), stored_session_id: p['session_id'] }
      }
    })
    const { attachments, composer, life } = app.stores
    const wait = async (text: string) => {
      await type('/model next')
      await press(key('enter'))
      await type(text)
      await press(key('enter'))
    }

    // Never stored: no id opens this chat again.
    await wait('fresh')
    emit('exit', null)
    await settle()
    expect(composer.take()).toBe('fresh')
    expect(app.transcript.entries).not.toContainEqual(expect.objectContaining({ text: expect.stringContaining('Reopen') }))

    const original = storedSessionId('original')
    await life.reload(original)

    for (const outcome of ['refused', 'applied', 'dropped']) {
      await attach()
      await wait('first')
      await type('second')
      await press(key('enter'))
      await type('newer')
      const gate = Promise.withResolvers<unknown>()
      opening.push(gate.promise)

      if (outcome === 'dropped') {
        emit('exit', null)
      }

      const leaving = life.reload(storedSessionId('other'))
      must(picks.at(-1)).resolve(outcome === 'applied' ? { model: 'next' } : { status: 'refused' })
      await settle()
      expect(composer.text, outcome).toBe('newer')
      gate.resolve(undefined)
      await leaving
      await settle()
      expect(composer.take(), outcome).toBe('newer')
      expect(attachments.items, outcome).toEqual([])
      await life.reload(original)
      expect(composer.take(), outcome).toBe('first\nsecond')
      expect(attachments.take(), outcome).toHaveLength(1)
    }

    expect(sent('prompt.submit')).toEqual([])
  })
})

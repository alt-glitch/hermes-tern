// App tests: switching the model from the picker, `/model` or a guarded model's question, and what
// the prompts entered meanwhile do.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { localCommand } from '../commands/local.js'
import { storedSessionId } from '../core/ids.js'
import { openModelPicker } from '../overlays/models.js'

import { busy, settle, setup } from './appSetup.js'
import { given, key, must, type Reply } from './fakes.js'

vi.mock('@hermes/shared/prompt-history', () => ({ append: () => undefined, load: () => [] }))

beforeEach(() => {
  delete process.env['HERMES_TERN_LAUNCH']
})

/** The app on a gateway that queues prompts; `answers` holds each request of a method until the test settles it. */
function start(replies: Record<string, Reply> = {}, held: readonly string[] = ['session.mutate']) {
  const answers: Record<string, PromiseWithResolvers<unknown>[]> = {}

  const hold = (method: string) => () => {
    const answer = Promise.withResolvers<unknown>()
    answers[method] = [...(answers[method] ?? []), answer]

    return answer.promise
  }

  const t = setup({
    'prompt.submit': () => ({ admission_id: 'a1', status: 'queued' }),
    'session.resume': () => ({ execution_generation: 7, revision: 1 }),
    ...Object.fromEntries(held.map(method => [method, hold(method)])),
    ...replies
  })
  given.info(t.app, { model: 'old', reasoning_effort: 'medium' })

  return {
    ...t,
    /** Answers the oldest open request of `method`: an error rejects it. */
    answer: async (method: string, reply: unknown) => {
      const open = must(answers[method]?.shift())

      if (reply instanceof Error) {
        open.reject(reply)
      } else {
        open.resolve(reply)
      }

      await settle()
    },
    enter: async (text: string) => {
      await t.type(text)
      await t.press(key('enter'))
    },
    /** Waits for the dock's next frame to have, or not have, `text`. */
    hides: (text: string) => vi.waitFor(() => expect(t.dockText()).not.toContain(text)),
    shows: (text: string) => vi.waitFor(() => expect(t.dockText()).toContain(text)),
    notices: () => t.app.transcript.entries.flatMap(e => (e.kind === 'notice' ? [e.text] : [])),
    texts: (method: string) => t.sent(method).map(p => p['text']),
    updated: async (payload: Record<string, unknown>) => {
      t.emit('event', { payload: { operation: 'model', ...payload }, session_id: 's1', type: 'session.updated' })
      await settle()
    }
  }
}

describe('App: a model switch', () => {
  it('shows the picked model on Enter; messages wait for the answer, then go in the order typed, each once the one before it is out', async () => {
    const { answer, app, enter, hides, press, queuedRows, sent, shows, texts } = start(
      {
        'config.set': () => new Promise(() => undefined),
        'model.options': () => ({
          model: 'old',
          providers: [{ capabilities: { next: { fast: true, reasoning: true } }, models: ['old', 'next'], name: 'P', slug: 'p' }]
        })
      },
      ['session.mutate', 'shell.exec']
    )
    openModelPicker(app)
    await settle()
    await press(key('down'))
    await press(key('e', { ctrl: true }))
    await press(key('f', { ctrl: true }))
    await press(key('enter'))
    expect(app.overlays).toHaveLength(0)
    await shows('next · pending')
    expect(sent('session.mutate')).toMatchObject([{ operation: 'model', payload: { model: 'next', provider: 'p', reasoning: 'high' } }])

    await enter('one {!date}')
    await enter('/steer two')
    expect([...texts('prompt.submit'), ...sent('shell.exec')]).toEqual([])
    await answer('session.mutate', { model: 'next' })
    expect(app.session.info).toMatchObject({ model: 'next', provider: 'p' })
    await hides('pending')
    // Fast went out, and nothing waits for its answer.
    expect(sent('config.set')).toMatchObject([{ key: 'fast', value: 'fast' }])
    await vi.waitFor(() => expect(queuedRows()).toEqual([{ actions: ['edit'], note: 'waits for the message before it', text: 'two' }]))

    // Another pick while the first message's command runs does not let the second one pass.
    await enter('/model later')
    await answer('session.mutate', { model: 'later' })
    expect(texts('prompt.submit')).toEqual([])
    await answer('shell.exec', { code: 0, stderr: '', stdout: 'Monday' })
    expect(sent('prompt.submit')).toMatchObject([{ text: 'one Monday' }, { queued: true, text: 'two' }])
  })

  it('during a turn: steers and redirects go at once, the rest until the gateway keeps the pick; then its events alone say what came of it', async () => {
    let steer = 'queued'
    const { answer, app, enter, hides, notices, press, queuedRows, sent, shows, texts, updated } = start({
      'session.redirect': () => ({ status: 'redirected' }),
      'session.steer': () => ({ status: steer }),
      'shell.exec': () => ({ code: 0, stderr: '', stdout: 'Monday' })
    })
    given.busy(app.stores, { ...busy })
    await enter('/model reset')
    await enter('later {!date}')
    await enter('after')
    app.stores.state.busyMode = 'steer'
    await enter('now')
    app.stores.state.busyMode = 'interrupt'
    await enter('instead')
    expect(texts('session.steer')).toEqual(['now'])
    expect(texts('session.redirect')).toEqual(['instead'])
    await vi.waitFor(() => expect(queuedRows()[0]).toEqual({ actions: ['edit'], note: 'waits for the model switch', text: 'later {!date}' }))
    await press(key('enter', { alt: true }))
    expect(texts('session.steer')).toEqual(['now'])
    expect(texts('prompt.submit')).toEqual([])

    await answer('session.mutate', { model: 'default-model', status: 'deferred' })
    expect(sent('prompt.submit')).toMatchObject([{ queued: true, text: 'later Monday' }, { queued: true, text: 'after' }])
    // The dock names the model that runs, with nothing left to clear if the gateway never says more.
    await shows('old')
    await hides('pending')
    expect(notices().at(-1)).toBe('Model switches to default-model from the next turn.')

    // A steer the turn no longer takes is queued as it went out: its command ran once.
    steer = 'rejected'
    app.stores.state.busyMode = 'steer'
    await enter('too late {!date}')
    expect(texts('prompt.submit').at(-1)).toBe('too late Monday')
    expect(sent('shell.exec')).toHaveLength(2)

    await updated({ detail: 'no such route', model: 'old', status: 'refused', target_model: 'gone' })
    expect(notices().at(-1)).toBe('Could not switch to gone: no such route')
  })

  it('any window asks about a guarded model from the event, closes the question once it is settled, and asks once', async () => {
    const { answer, app, enter, notices, press, sent, updated } = start()
    const payload = { model: 'pricey', provider: 'p', reasoning: 'high' }
    const ask = { confirm: 'tok-1', confirm_message: 'Pricey model', payload, status: 'confirmation_required', target_model: 'pricey' }
    await updated(ask)
    expect(app.overlays).toHaveLength(1)
    await updated({ model: 'other' })
    expect(app.overlays).toHaveLength(0)

    await updated(ask)
    await press(key('enter'))
    expect(sent('session.mutate')).toMatchObject([{ operation: 'model', payload: { ...payload, confirm: 'tok-1' } }])
    await enter('behind it')
    await answer('session.mutate', { confirm: 'tok-2', confirm_message: 'Pricey again', status: 'confirmation_required' })
    expect(app.overlays).toHaveLength(0)
    expect(notices()).toContain('Could not switch to pricey: Pricey again')
    expect(app.stores.composer.take()).toBe('behind it')

    // The question belongs to its chat.
    await updated(ask)
    given.session(app, 's2')
    await press(key('enter'))
    expect(sent('session.mutate')).toHaveLength(1)
  })

  it('a switch that fails, or a gateway that goes away, returns what did not go to the composer; the view stays until then', async () => {
    const { answer, app, attach, emit, enter, notices, queuedRows, sent, shows, type } = start({}, ['session.mutate', 'session.steer', 'prompt.submit'])
    const { attachments, composer } = app.stores
    await enter('/model next')
    await attach()
    await enter('first')
    await enter('second')
    await type('newer')
    await app.resume(storedSessionId('other'))
    expect(notices().at(-1)).toContain('Wait for your messages')
    await answer('session.mutate', new Error('route unavailable'))
    expect(notices().slice(-2)).toEqual(['Could not switch to next: route unavailable', 'Not sent. Your message is back in the composer.'])
    expect(composer.take()).toBe('first\nsecond\nnewer')
    expect(attachments.take()).toHaveLength(1)
    expect(app.session.info?.model).toBe('old')

    // Waiting for a pick, on its way as a steer, or on its way into the queue.
    for (const [method, mode] of [['session.mutate', 'queue'], ['session.steer', 'steer'], ['prompt.submit', 'queue']] as const) {
      given.session(app, 's1')

      if (method === 'session.mutate') {
        await enter('/model next')
      }

      given.busy(app.stores, { ...busy })
      app.stores.state.busyMode = mode
      await enter(method)
      expect(sent(method).length, method).toBeGreaterThan(0)

      if (method === 'session.steer') {
        app.stores.activity.endBusy()
        await app.resume(storedSessionId('other'))
        expect(notices().at(-1)).toContain('Wait for your messages')
      }

      emit('exit', null)
      await answer(method, new Error('disconnected'))
      await shows(method)
      expect(composer.take(), method).toBe(method)
      app.stores.activity.endBusy()
    }

    // One entered while the gateway is away is for the next session: a turn of its own there.
    app.stores.state.busyMode = 'steer'
    await enter('meanwhile')
    given.session(app, 's1')
    given.busy(app.stores, { ...busy })
    app.stores.queue.drain()
    await settle()
    await vi.waitFor(() => expect(queuedRows()).toEqual([{ actions: ['steer', 'edit'], text: 'meanwhile' }]))
  })

  it('messages entered for a chat never reach the next one: a lost gateway, or a new runtime session, returns them to the composer', async () => {
    const { answer, app, emit, enter, sent } = start({}, ['session.mutate', 'shell.exec'])
    const { composer, queue, state } = app.stores
    state.busyMode = 'steer'
    await enter('first {!slow}')
    // No turn runs yet: there is nothing to steer, so it waits too.
    await enter('second')
    expect(sent('session.steer')).toEqual([])
    emit('exit', null)
    await answer('shell.exec', new Error('disconnected'))
    expect(composer.take()).toBe('first {!slow}\nsecond')
    // One entered while no chat is open is for the next.
    await enter('new chat')
    queue.giveBack()
    given.session(app, 'another')
    queue.drain()
    await settle()
    expect(sent('prompt.submit').map(p => p['text'])).toEqual(['new chat'])
    app.stores.activity.endBusy()
    state.busyMode = 'queue'

    await enter('/model next')
    await enter('for next')
    await app.stores.life.reload(storedSessionId('stored'))
    await settle()
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(composer.take()).toBe('for next')
  })

  it('during a turn a slow {!cmd} holds back the messages queued after it, not a steer', async () => {
    const { answer, app, enter, texts } = start({ 'session.steer': () => ({ status: 'queued' }) }, ['shell.exec'])
    given.busy(app.stores, { ...busy })
    await enter('check {!slow}')
    await enter('after')
    app.stores.state.busyMode = 'steer'
    await enter('stop that')
    expect(texts('session.steer')).toEqual(['stop that'])
    expect(texts('prompt.submit')).toEqual([])
    await answer('shell.exec', { code: 0, stderr: '', stdout: 'done' })
    expect(texts('prompt.submit')).toEqual(['check done', 'after'])
  })

  it('sends quick picks one after the other, and an answer that comes after the view moved changes nothing there', async () => {
    const { answer, app, enter, hides, notices, sent, shows } = start({}, ['session.mutate', 'config.set', 'cli.exec'])
    await enter('/model first')
    await enter('/model second')
    await shows('second · pending')
    expect(sent('session.mutate')).toHaveLength(1)
    await answer('session.mutate', { execution_generation: 8, model: 'first', revision: 2 })
    expect(sent('session.mutate')[1]).toMatchObject({ expected_revision: 2, payload: { model: 'second' } })
    await answer('session.mutate', { model: 'second' })
    expect(notices()).toEqual(['Switched to second.'])

    const model = must(localCommand('model'))
    void model.run(app, 'third --global')
    void must(localCommand('fast')).run(app, 'on')
    void app.setEffort('high', 'global')
    await settle()
    await answer('session.mutate', { model: 'third' })
    void model.run(app, 'fourth')
    void must(localCommand('fast')).run(app, 'on')
    void app.setEffort('low', 'global')
    await settle()
    given.session(app, 's2')
    given.info(app, { model: 'another', reasoning_effort: 'medium' })
    const before = notices()
    await answer('session.mutate', { model: 'fourth' })
    await answer('config.set', { value: 'fast' })
    await answer('config.set', {})
    await answer('config.set', new Error('late'))
    await answer('config.set', new Error('late'))
    await answer('cli.exec', { code: 0 })
    expect(notices()).toEqual(before)
    expect(app.session.info).toEqual({ model: 'another', reasoning_effort: 'medium' })
    await hides('pending')
  })
})

// App tests: switching the model from the picker, `/model` or a guarded model's question, and what
// the prompts entered meanwhile do.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { localCommand } from '../commands/local.js'
import { openModelPicker } from '../overlays/models.js'

import { busy, settle, setup } from './appSetup.js'
import { given, key, must, stub } from './fakes.js'

vi.mock('@hermes/shared/prompt-history', () => ({ append: () => undefined, load: () => [] }))

beforeEach(() => {
  delete process.env['HERMES_TERN_LAUNCH']
})

describe('App: a model switch', () => {
  it('shows the pending model on Enter; the first message waits for model, effort and Fast, the next one for the turn it starts', async () => {
    const model = Promise.withResolvers<unknown>()
    const fast = Promise.withResolvers<unknown>()
    const { app, dockText, emit, press, sent, type } = setup({
      'config.set': () => fast.promise,
      'model.options': () => ({
        model: 'old',
        providers: [{ capabilities: { next: { fast: true, reasoning: true } }, models: ['old', 'next'], name: 'P', slug: 'p' }]
      }),
      'session.mutate': () => model.promise,
      'session.resume': () => ({ execution_generation: 1, revision: 1 }),
      'session.steer': () => ({ status: 'queued' })
    })
    given.info(app, { model: 'old', reasoning_effort: 'medium' })
    app.stores.state.busyMode = 'steer'
    openModelPicker(app)
    await settle()
    await press(key('down'))
    await press(key('e', { ctrl: true }))
    await press(key('f', { ctrl: true }))
    await press(key('enter'))
    expect(app.overlays).toHaveLength(0)
    expect(dockText()).toContain('next · pending')
    await type('one')
    await press(key('enter'))
    await type('two')
    await press(key('enter'))
    expect(sent('session.mutate')).toMatchObject([{ operation: 'model', payload: { model: 'next', provider: 'p', reasoning: 'high' } }])
    model.resolve({ effort: 'high', model: 'next' })
    await settle()
    expect(sent('config.set')).toMatchObject([{ key: 'fast', value: 'fast' }])
    expect(sent('prompt.submit')).toEqual([])
    fast.resolve({ value: 'fast' })
    await settle()
    expect(dockText()).not.toContain('pending')
    expect(app.session.info).toMatchObject({ model: 'next', reasoning_effort: 'high' })
    await type('three')
    await press(key('enter'))
    expect(sent('prompt.submit')).toMatchObject([{ session_id: 's1', text: 'one' }])
    expect(sent('session.steer')).toEqual([])
    emit('event', { payload: {}, session_id: 's1', type: 'message.start' })
    await settle()
    expect(sent('session.steer')).toMatchObject([{ text: 'two' }, { text: 'three' }])
    expect(sent('prompt.submit')).toHaveLength(1)
  })

  it('a pick the gateway kept for the turn end takes its full name, with Fast and the default; another window’s model is reported', async () => {
    const { app, dockText, emit, press, sent, type } = setup({
      'cli.exec': p => {
        const [, verb, name] = stub<string[]>(p['argv'])
        const known = verb === 'set' || name === 'model_aliases.work.model'

        return { blocked: false, code: known ? 0 : 1, output: known ? 'deployment-7\n' : '' }
      },
      'config.set': () => ({ value: 'fast' }),
      'model.options': () => ({
        model: 'old',
        providers: [{ capabilities: { 'claude-opus-5.5': { fast: true, reasoning: true } }, models: ['old', 'claude-opus-5.5'], name: 'P', slug: 'p' }]
      }),
      'prompt.submit': () => ({ admission_id: 'a1', status: 'queued' }),
      'session.mutate': p => {
        const { model } = stub<{ model: string }>(p['payload'])

        // An event that comes before the receipt: this pick's (the turn ended at once), or an older one's.
        if (model.startsWith('gpt')) {
          emit('event', { payload: { model: 'openai/gpt-5.5', operation: 'model', revision: model === 'gpt5' ? 3 : 1 }, session_id: 's1', type: 'session.updated' })
        }

        return { model, revision: 2, status: 'deferred' }
      },
      'session.resume': () => ({ execution_generation: 1, revision: 1 })
    })
    const land = async (model: string) => {
      emit('event', { payload: { model, operation: 'model', provider: 'p' }, session_id: 's1', type: 'session.updated' })
      await settle()
    }
    const failed = () => app.transcript.entries.filter(e => e.kind === 'notice' && e.tone === 'error')
    given.info(app, { model: 'old', reasoning_effort: 'medium' })
    given.busy(app.stores, { ...busy })
    openModelPicker(app, true)
    await settle()
    await press(key('down'))
    await press(key('f', { ctrl: true }))
    await press(key('enter'))
    await type('later')
    await press(key('enter'))
    expect(sent('prompt.submit')).toEqual([])
    await land('anthropic/claude-opus-5.5')
    expect(failed()).toEqual([])
    expect(sent('config.set')).toMatchObject([{ key: 'fast', value: 'fast' }])
    expect(sent('cli.exec')).toContainEqual({ argv: ['config', 'set', 'model.default', 'anthropic/claude-opus-5.5'] })
    expect(sent('prompt.submit')).toMatchObject([{ queued: true, text: 'later' }])

    for (const [asked, got] of [['sonnet', 'anthropic/claude-sonnet-4.6'], ['work', 'deployment-7']] as const) {
      await must(localCommand('model')).run(app, asked)
      await land(got)
      expect(failed()).toEqual([])
      expect(app.transcript.entries.at(-1)).toMatchObject({ text: `Switched to ${got}.` })
    }

    await must(localCommand('model')).run(app, 'gpt5')
    await settle()
    expect(app.transcript.entries.at(-1)).toMatchObject({ text: 'Switched to openai/gpt-5.5.' })
    await must(localCommand('model')).run(app, 'gpt-5.5')
    await settle()
    expect(dockText()).toContain('gpt-5.5 · pending')
    await land('openai/gpt-5.5-mini')
    expect(failed()).toMatchObject([{ text: expect.stringContaining('changed to openai/gpt-5.5-mini instead') }])
  })

  it('a window that never picked can answer the gateway’s question about a guarded model, and sees its warning', async () => {
    const { app, emit, press, sent } = setup({
      'session.mutate': () => ({ model: 'pricey', warning: 'The next turn may compact.' }),
      'session.resume': () => ({ execution_generation: 1, revision: 1 })
    })
    given.info(app, { model: 'original' })
    const payload = { model: 'pricey', provider: 'p', reasoning: 'high' }
    const ask = { committed_model: 'original', confirm: 'tok-9', confirm_message: 'Pricey model', operation: 'model', payload, status: 'confirmation_required' }
    emit('event', { payload: ask, session_id: 's1', type: 'session.updated' })
    await settle()
    expect(app.overlays).toHaveLength(1)
    // Another window answered: the question goes. Asked again, this one answers.
    emit('event', { payload: { model: 'other', operation: 'model' }, session_id: 's1', type: 'session.updated' })
    await settle()
    expect(app.overlays).toHaveLength(0)
    emit('event', { payload: ask, session_id: 's1', type: 'session.updated' })
    await settle()
    await press(key('enter'))
    expect(sent('session.mutate')).toMatchObject([{ operation: 'model', payload: { ...payload, confirm: 'tok-9' } }])
    expect(app.session.info?.model).toBe('pricey')
    expect(app.transcript.entries).toContainEqual(expect.objectContaining({ text: 'The next turn may compact.', tone: 'warning' }))
  })
})

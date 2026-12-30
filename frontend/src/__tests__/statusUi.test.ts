// The dock's status: the goal and loop line, the reconnect line, the fast bolt and the effort chip,
// through the app on a fake Tern and gateway.

import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type Key, plain } from '@stencil-hq/tern'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { liveSessionId } from '../core/ids.js'

import { FakeGateway, fakeTern, given, key, must, type Reply } from './fakes.js'

vi.mock('@hermes/shared/prompt-history', () => ({ append: () => undefined, load: () => [] }))

process.env['HERMES_HOME'] = mkdtempSync(join(tmpdir(), 'hermes-tern-status-'))

const { App } = await import('../app/chat.js')
const { localCommand } = await import('../commands/local.js')
const { fastValue, fastTier } = await import('../session/fast.js')
const { forgetCaps, rememberCaps } = await import('../modelCaps.js')
const { effortText, levelsFor, nextEffort } = await import('../session/effort.js')
const { openModelPicker } = await import('../overlays/models.js')

const settle = () => new Promise(resolve => setTimeout(resolve, 5))

function setup(replies: Record<string, Reply> = {}) {
  const gw = new FakeGateway({ replies })
  const tern = fakeTern({ cols: 100, draws: true })
  /** The last frame's dock. */
  const shown = () => tern.region('dock') ?? []

  const app = new App(tern.session, gw.client, '1.0.0')
  void app.run()
  given.session(app, 's1')

  const press = async (k: Key) => {
    await vi.waitFor(() => expect(tern.reading).toBe(true))
    tern.press(k)
    await settle()
  }

  const emit = (name: string, arg: unknown) => gw.emit(name, arg)
  const sent = (method: string) => gw.sent(method)
  /** The dock as the pane would read it, after the pending render. */
  const dock = async () => {
    await settle()

    return plain({ dock: shown() }, 200)
  }

  /** The dock's nodes as JSON, for what plain text leaves out (icons). */
  const raw = async () => {
    await settle()

    return JSON.stringify(shown())
  }

  return { app, dock, emit, press, raw, sent }
}

const goal = { contract: {}, gates: [], max_turns: 10, status: 'active', subgoals: [], title: 'Fix the flaky test', turns_used: 4 }
const control = (over: Record<string, unknown>) => ({ goal: null, heartbeat: null, loop: null, revision: 'r', updated_at: 1, ...over })

afterEach(() => forgetCaps())

describe('App: the goal and loop line', () => {
  it('reads the snapshot when a session is adopted', async () => {
    const { dock, emit, sent } = setup({
      'session.control.read': () => ({ control: control({ goal }) }),
      'session.create': () => ({ info: { model: 'm' }, session_id: 's1' }),
      'setup.status': () => ({ provider_configured: true })
    })

    emit('event', { payload: {}, type: 'gateway.ready' })
    await vi.waitFor(() => expect(sent('session.control.read')).toEqual([{ session_id: 's1' }]))
    expect(await dock()).toContain('Fix the flaky test')
  })

  it('follows session.control.update, and drops the line once nothing stands', async () => {
    const { app, dock, emit } = setup()

    app.automation.adopt('s1')
    emit('event', { payload: { control: control({ goal }) }, session_id: 's1', type: 'session.control.update' })
    expect(await dock()).toMatch(/Goal Fix the flaky test .* 4\/10/)

    emit('event', { payload: { control: control({ goal: { ...goal, status: 'paused' } }) }, session_id: 's1', type: 'session.control.update' })
    expect(await dock()).toContain('Goal paused')

    emit('event', { payload: { control: control({}) }, session_id: 's1', type: 'session.control.update' })
    expect(await dock()).not.toContain('Goal')
  })

  it('ignores another session\'s update', async () => {
    const { app, dock, emit } = setup()

    app.automation.adopt('s1')
    emit('event', { payload: { control: control({ goal }) }, session_id: 's2', type: 'session.control.update' })
    expect(await dock()).not.toContain('Fix the flaky test')
  })

  it('opens the sheet from the keyboard and pauses the goal', async () => {
    const { app, emit, press, sent } = setup({ 'session.control': () => ({ control: control({ goal: { ...goal, status: 'paused' } }), dispatch: {} }) })

    app.automation.adopt('s1')
    emit('event', { payload: { control: control({ goal }) }, session_id: 's1', type: 'session.control.update' })
    await settle()
    await press(key('down'))
    await press(key('enter'))
    expect(app.overlays.at(-1)?.key).toBe('automation:goal')

    await press(key('p', { text: 'p' }))
    expect(sent('session.control')).toEqual([{ action: 'goal.pause', session_id: 's1' }])
    expect(app.automation.goal?.state).toBe('paused')
  })

  it('closes the sheet once the goal no longer stands (cleared here or by another viewer)', async () => {
    const { app, emit, press } = setup()

    app.automation.adopt('s1')
    emit('event', { payload: { control: control({ goal }) }, session_id: 's1', type: 'session.control.update' })
    await settle()
    await press(key('down'))
    await press(key('enter'))
    expect(app.overlays.at(-1)?.key).toBe('automation:goal')

    emit('event', { payload: { control: control({}) }, session_id: 's1', type: 'session.control.update' })
    await settle()
    expect(app.overlays.map(o => o.key)).not.toContain('automation:goal')
  })
})

describe('App: reconnecting', () => {
  it('shows one line with the try and its countdown, replaced per try and gone on ready', async () => {
    const { dock, emit } = setup()

    emit('event', { payload: { attempt: 1, delay_ms: 1000 }, type: 'gateway.reconnecting' })
    expect(await dock()).toContain('Reconnecting to Hermes · attempt 1 · next try in')

    emit('event', { payload: { attempt: 2, delay_ms: 2000 }, type: 'gateway.reconnecting' })
    const second = await dock()
    expect(second).toContain('attempt 2')
    expect(second).not.toContain('attempt 1')

    emit('event', { payload: {}, type: 'gateway.ready' })
    expect(await dock()).not.toContain('Reconnecting')
  })
})

describe('App: fast mode', () => {
  it('puts a bolt on the model chip while the session runs fast', async () => {
    expect(fastTier({ fast: true, service_tier: 'priority' })).toBe('fast')
    expect(fastTier({ fast: true, service_tier: 'ultrafast' })).toBe('ultrafast')
    // A tier the route does not apply is not fast.
    expect(fastTier({ fast: false, service_tier: 'priority' })).toBeUndefined()

    const { app, raw } = setup()
    given.info(app, { model: 'gpt-5' })
    app.changed()
    expect(await raw()).not.toContain('"bolt"')

    given.info(app, { fast: true, model: 'gpt-5', service_tier: 'priority' })
    app.changed()
    expect(await raw()).toContain('"bolt"')
  })

  it('/fast toggles through config.set and patches the info from the reply', async () => {
    const { app, sent } = setup({ 'config.set': p => ({ key: 'fast', value: p['value'] === 'toggle' ? 'fast' : 'normal' }) })
    given.info(app, { model: 'gpt-5' })

    await must(localCommand('fast')).run(app, '')
    expect(sent('config.set')).toEqual([{ key: 'fast', session_id: 's1', value: 'toggle' }])
    expect(app.session.info).toMatchObject({ fast: true, service_tier: 'priority' })

    await must(localCommand('fast')).run(app, 'off')
    expect(sent('config.set').at(-1)).toEqual({ key: 'fast', session_id: 's1', value: 'normal' })
    expect(app.session.info).toMatchObject({ fast: false, service_tier: '' })
  })

  it('says when the route has no fast mode, and takes only its words', async () => {
    const { app } = setup({
      'config.set': () => {
        throw new Error('fast_unavailable')
      }
    })

    await must(localCommand('fast')).run(app, 'on')
    expect(app.transcript.entries.at(-1)).toMatchObject({ text: 'This model has no fast mode on its current route.' })
    expect(fastValue('ultrafast')).toBe('ultrafast')
    expect(fastValue('warp')).toBeNull()
  })

  it('the model picker\'s Fast sets the tier after the switch, for a model that has one', async () => {
    const { app, press, sent } = setup({
      'config.set': () => ({ key: 'fast', value: 'fast' }),
      'model.options': () => ({
        model: 'a',
        provider: 'p',
        providers: [{ capabilities: { b: { fast: true, reasoning: true } }, is_current: true, models: ['a', 'b'], name: 'P', slug: 'p' }]
      }),
      'session.mutate': () => ({ model: 'b', status: 'applied' }),
      'session.resume': () => ({ execution_generation: 1, revision: 1 })
    })
    given.info(app, { model: 'a', reasoning_effort: 'medium' })

    openModelPicker(app)
    await settle()
    await press(key('down'))
    await press(key('f', { ctrl: true }))
    await press(key('enter'))
    await vi.waitFor(() => expect(sent('config.set')).toEqual([{ key: 'fast', session_id: 's1', value: 'fast' }]))
    expect(sent('session.mutate')[0]).toMatchObject({ operation: 'model', payload: { model: 'b', provider: 'p' } })
  })

  it('closes on Enter, shows the pending model and sends only after the model, effort and Fast land', async () => {
    const model = Promise.withResolvers<unknown>()
    const effort = Promise.withResolvers<unknown>()
    const fast = Promise.withResolvers<unknown>()
    const { app, dock, press, sent } = setup({
      'config.set': () => fast.promise,
      'model.options': () => ({
        model: 'old',
        providers: [{ capabilities: { next: { fast: true, reasoning: true } }, models: ['old', 'next'], name: 'P', slug: 'p' }]
      }),
      'session.mutate': p => p['operation'] === 'model' ? model.promise : effort.promise,
      'session.resume': () => ({ execution_generation: 1, revision: 1 })
    })
    given.info(app, { model: 'old', reasoning_effort: 'medium' })
    openModelPicker(app)
    await settle()
    await press(key('down'))
    await press(key('e', { ctrl: true }))
    await press(key('f', { ctrl: true }))
    await press(key('enter'))
    expect(app.overlays).toHaveLength(0)
    expect(await dock()).toContain('next · pending')
    await press(key('x', { text: 'x' }))
    await press(key('enter'))
    expect(sent('session.mutate')).toMatchObject([{ operation: 'model', payload: { model: 'next', provider: 'p' } }])
    expect(sent('prompt.submit')).toEqual([])
    model.resolve({ model: 'next' })
    await settle()
    expect(sent('session.mutate')[1]).toMatchObject({ operation: 'reasoning', payload: { effort: 'high' } })
    expect(sent('config.set')).toEqual([])
    effort.resolve({})
    await settle()
    expect(sent('config.set')).toMatchObject([{ key: 'fast', value: 'fast' }])
    expect(sent('prompt.submit')).toEqual([])
    fast.resolve({ value: 'fast' })
    await settle()
    expect(sent('prompt.submit')).toMatchObject([{ session_id: 's1', text: 'x' }])
    expect(await dock()).not.toContain('pending')
  })

  it('keeps a refused switch and its waiting prompt off the old route', async () => {
    const reply = Promise.withResolvers<unknown>()
    const { app, dock, press, sent } = setup({
      'session.mutate': () => reply.promise,
      'session.resume': () => ({ execution_generation: 1, revision: 1 })
    })
    given.info(app, { model: 'original' })
    const switching = must(localCommand('model')).run(app, 'guarded')
    expect(await dock()).toContain('guarded · pending')
    await press(key('x', { text: 'x' }))
    await press(key('enter'))
    reply.reject(new Error('route unavailable'))
    await switching
    expect(await dock()).toContain('original')
    expect(sent('prompt.submit')).toEqual([])
    expect(app.stores.composer.text).toBe('x')
    expect(app.transcript.entries).toContainEqual(expect.objectContaining({ text: expect.stringContaining('route unavailable') }))
  })

  it('orders competing writes, and never paints an old session’s late receipt', async () => {
    const first = Promise.withResolvers<unknown>()
    const last = Promise.withResolvers<unknown>()
    const replies = [first.promise, { model: 'second' }, last.promise]
    const { app, dock, sent } = setup({
      'session.mutate': () => replies.shift(),
      'session.resume': () => ({ execution_generation: 1, revision: 1 })
    })
    const model = must(localCommand('model'))
    void model.run(app, 'first')
    await settle()
    const second = model.run(app, 'second')
    expect(await dock()).toContain('second · pending')
    expect(sent('session.mutate')).toHaveLength(1)
    first.resolve({ execution_generation: 2, model: 'first', revision: 2 })
    await second
    expect(sent('session.mutate')[1]).toMatchObject({ expected_revision: 2, payload: { model: 'second' } })
    expect(app.session.info?.model).toBe('second')
    const late = model.run(app, 'third')
    await settle()
    given.session(app, 's2')
    given.info(app, { model: 'another' })
    last.resolve({ model: 'third' })
    await late
    expect(await dock()).toContain('another')
    expect(await dock()).not.toContain('third')
  })

  it('the model picker Save as default (Ctrl+S) persists model.provider and model.default after switching', async () => {
    const save = Promise.withResolvers<unknown>()
    const { app, press, sent } = setup({
      'cli.exec': () => save.promise,
      'config.set': () => ({ key: 'reasoning', scope: 'global', value: 'high' }),
      'model.options': () => ({
        model: 'a',
        provider: 'p',
        providers: [{ capabilities: { b: { fast: false, reasoning: true } }, is_current: true, models: ['a', 'b'], name: 'P', slug: 'p' }]
      }),
      'session.mutate': () => ({ model: 'b', provider: 'p', status: 'applied' }),
      'session.resume': () => ({ execution_generation: 1, revision: 1 })
    })
    given.info(app, { model: 'a', reasoning_effort: 'medium' })

    openModelPicker(app)
    await settle()
    await press(key('down'))
    await press(key('s', { ctrl: true }))
    await press(key('e', { ctrl: true }))
    await press(key('enter'))
    expect(app.transcript.entries).toContainEqual(expect.objectContaining({ text: 'Switched to b.' }))
    save.resolve({ blocked: false, code: 0, output: 'ok' })
    await vi.waitFor(() =>
      expect(sent('cli.exec')).toEqual([
        { argv: ['config', 'set', 'model.provider', 'p'] },
        { argv: ['config', 'set', 'model.default', 'b'] }
      ])
    )
    expect(app.transcript.entries).toContainEqual(expect.objectContaining({ text: 'Saved b as default.' }))
    expect(sent('config.set')).toEqual([{ key: 'reasoning', scope: 'global', session_id: 's1', value: 'high' }])
  })

  it('does not write config when an expensive model switch awaits confirmation', async () => {
    const replies = [{ confirm: 'tok-1', confirm_message: 'Pricey model', status: 'confirmation_required' }, { model: 'pricey' }]
    const { app, press, sent } = setup({
      'cli.exec': () => ({ blocked: false, code: 0, output: 'ok' }),
      'model.options': () => ({
        model: 'a',
        provider: 'p',
        providers: [{ is_current: true, models: ['a', 'pricey'], name: 'P', slug: 'p' }]
      }),
      'session.mutate': () => replies.shift(),
      'session.resume': () => ({ execution_generation: 1, revision: 1 })
    })
    given.info(app, { model: 'a', reasoning_effort: 'medium' })

    openModelPicker(app, true)
    await settle()
    await press(key('down'))
    await press(key('enter'))
    await settle()
    expect(sent('cli.exec')).toEqual([])
    expect(app.session.info?.model).toBe('a')
    expect(app.overlays).toHaveLength(1)
    await press(key('enter'))
    expect(sent('session.mutate')[1]).toMatchObject({ payload: { confirm: 'tok-1', model: 'pricey' } })
    expect(app.session.info?.model).toBe('pricey')
  })

  it('re-opens the model picker immediately from cache while refreshing in the background', async () => {
    let resolveRefresh!: (v: unknown) => void
    let calls = 0
    const { app, press } = setup({
      'model.options': () => {
        calls += 1

        if (calls === 1) {
          return {
            model: 'a',
            provider: 'p',
            providers: [{ is_current: true, models: ['a', 'b'], name: 'P', slug: 'p' }]
          }
        }

        return new Promise(resolve => {
          resolveRefresh = resolve
        })
      }
    })
    given.info(app, { model: 'a', reasoning_effort: 'medium' })

    openModelPicker(app)
    await settle()
    await press(key('escape'))

    openModelPicker(app)
    expect(app.overlays.at(-1)?.node('layer.models')).toMatchObject({ props: { state: 'ready', total: 2 } })

    resolveRefresh({
      model: 'a',
      provider: 'p',
      providers: [{ is_current: true, models: ['a', 'b', 'c'], name: 'P', slug: 'p' }]
    })
    await settle()
    expect(app.overlays.at(-1)?.node('layer.models')).toMatchObject({ props: { state: 'ready', total: 3 } })
  })

  it('shares cached rows but not the current mark or in-flight request across sessions', async () => {
    const pending = new Map<string, (v: unknown) => void>()
    const { app, press } = setup({
      'model.options': p => {
        const sid = String(p['session_id'] ?? '')

        return new Promise(resolve => {
          pending.set(sid, resolve)
        })
      }
    })
    given.info(app, { model: 'a', reasoning_effort: 'medium' })

    openModelPicker(app)
    expect(pending.has('s1')).toBe(true)

    await press(key('escape'))
    pending.get('s1')?.({
      model: 'a',
      provider: 'p',
      providers: [{ is_current: true, models: ['a'], name: 'P', slug: 'p' }]
    })
    await settle()
    expect(app.overlays).toHaveLength(0)

    app.session.ref = { ...app.session.ref, live: liveSessionId('s2') }
    openModelPicker(app)
    expect(app.overlays.at(-1)?.node('layer.models')).toMatchObject({ props: { current: [], state: 'ready', total: 1 } })
    expect(pending.has('s2')).toBe(true)

    pending.get('s2')?.({
      model: 'b',
      provider: 'p',
      providers: [{ is_current: true, models: ['b'], name: 'P', slug: 'p' }]
    })
    await settle()
    expect(app.overlays.at(-1)?.node('layer.models')).toMatchObject({ props: { current: ['p\tb'], state: 'ready' } })
  })
})

describe('the effort chip and its levels', () => {
  it('shows the default level when none is set, and a clamped level as what the route sends', () => {
    expect(effortText('')).toBe('medium')
    expect(effortText('none')).toBe('off')
    expect(effortText('ultra', 'max')).toBe('ultra→max')
    expect(effortText('high', 'high')).toBe('high')
  })

  it('offers no levels without reasoning, and no off where it cannot be turned off', () => {
    expect(levelsFor({ fast: false, reasoning: false })).toEqual([])
    expect(levelsFor({ can_disable_reasoning: false, fast: false, reasoning: true }).map(l => l.id)).not.toContain('none')
    expect(levelsFor(undefined).map(l => l.id)).toContain('ultra')
  })

  it('steps up the cycle from any level, the default reading as medium', () => {
    expect(nextEffort('')).toBe('high')
    expect(nextEffort('xhigh')).toBe('none')
    expect(nextEffort('minimal')).toBe('low')
    expect(nextEffort('ultra')).toBe('none')
    expect(nextEffort('xhigh', { can_disable_reasoning: false, fast: false, reasoning: true })).toBe('low')
    expect(nextEffort('low', { fast: false, reasoning: false })).toBeUndefined()
  })

  it('is hidden for a model without reasoning, muted at the default', async () => {
    const { app, dock } = setup()
    given.info(app, { model: 'plain-model', provider: 'p', reasoning_effort: '' })
    app.changed()
    expect(await dock()).toContain('medium')

    rememberCaps([{ capabilities: { 'plain-model': { fast: false, reasoning: false } }, models: ['plain-model'], name: 'P', slug: 'p' }])
    app.changed()
    expect(await dock()).not.toContain('medium')
  })
})

describe('App: setting the effort', () => {
  const mutation = (fail = false): Record<string, Reply> => ({
    'session.mutate': () => {
      if (fail) {
        throw new Error('stale_revision')
      }

      return { status: 'applied' }
    },
    'session.resume': () => ({ execution_generation: 2, revision: 7 })
  })

  it('sends the session level as the reasoning mutation on the shared gateway', async () => {
    const { app, sent } = setup(mutation())
    given.info(app, { model: 'm', reasoning_effort: 'low' })

    await app.setEffort('high', 'session')
    expect(sent('session.mutate')).toEqual([
      expect.objectContaining({ expected_generation: 2, expected_revision: 7, operation: 'reasoning', payload: { effort: 'high' }, session_id: 's1' })
    ])
    expect(sent('config.set')).toEqual([])
    expect(app.session.info?.reasoning_effort).toBe('high')
  })

  it('keeps config.set scope=global for Save as default', async () => {
    const { app, sent } = setup(mutation())
    await app.setEffort('max', 'global')
    expect(sent('config.set')).toEqual([{ key: 'reasoning', scope: 'global', session_id: 's1', value: 'max' }])
    expect(sent('session.mutate')).toEqual([])
  })

  it('rolls the chip back when the change is refused', async () => {
    const { app } = setup(mutation(true))
    given.info(app, { model: 'm', reasoning_effort: 'low', reasoning_effort_wire: 'low' })

    await app.setEffort('high', 'session')
    expect(app.session.info).toMatchObject({ reasoning_effort: 'low', reasoning_effort_wire: 'low' })
    expect(app.transcript.entries.at(-1)).toMatchObject({ text: expect.stringContaining('stale_revision'), tone: 'error' })
  })

  it('/reasoning <level> sets it the same way; its other forms stay the backend\'s', async () => {
    const { app, sent } = setup(mutation())
    given.info(app, { model: 'm' })

    await must(localCommand('reasoning')).run(app, 'ultra')
    await settle()
    expect(sent('session.mutate')[0]).toMatchObject({ operation: 'reasoning', payload: { effort: 'ultra' } })
    expect(must(localCommand('reasoning')).run(app, 'show')).toBe(false)
  })
})

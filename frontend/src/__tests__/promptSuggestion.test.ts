import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { settle, setup } from './appSetup.js'
import { given, key, stubOverlay, topNodes } from './fakes.js'

vi.mock('@hermes/shared/prompt-history', () => ({ append: () => undefined, load: () => ['review old work'] }))

beforeEach(() => {
  delete process.env['HERMES_TERN_LAUNCH']
})

afterEach(() => {
  vi.useRealTimers()
})

function chat() {
  const pane = setup()
  const frame = (type: string, turn = 'one', text = 'review the diff', session = 's1') => {
    pane.emit('event', { payload: { text, turn_id: turn }, session_id: session, type })
  }
  const ghost = () => topNodes(pane.tern.region('dock')).find(n => n.props['role'] === 'omp.editor')?.children
    .find(n => n.props['key'] === 'line')?.children.find(n => n.props['key'] === 'input')?.props['ghost']

  frame('message.start')
  frame('message.complete')

  return { ...pane, frame, ghost }
}

describe('App: gateway next-prompt suggestions', () => {
  it.each(['tab', 'right'])('paints the prediction and accepts %s into an editable draft only', async name => {
    const { app, frame, ghost, press, sent } = chat()
    frame('prompt.suggestion')
    await settle()
    expect(ghost()).toBe('review the diff')
    await press(key('enter'))
    expect(app.stores.composer.text).toBe('')
    await press(key(name))
    await settle()
    expect(app.stores.composer.text).toBe('review the diff')
    expect(app.stores.composer.cursor).toBe('review the diff'.length)
    expect(ghost()).toBeUndefined()
    expect(sent('prompt.submit')).toEqual([])
  })

  it('hides while typing, never autocompletes from history, and dismisses until the next turn', async () => {
    const { app, frame, ghost, press, type } = chat()
    frame('prompt.suggestion')
    await settle()
    expect(ghost()).toBe('review the diff')
    await type('rev')
    await settle()
    expect(app.stores.composer.text).toBe('rev')
    expect(ghost()).toBeUndefined()
    for (let i = 0; i < 3; i++) {
      await press(key('backspace'))
    }
    // The async input loop requests its setImmediate render after consuming the key.
    await settle()
    expect(app.stores.composer.text).toBe('')
    expect(ghost()).toBe('review the diff')
    await press(key('escape'))
    await settle()
    expect(ghost()).toBeUndefined()
    frame('message.start', 'two')
    frame('message.complete', 'two')
    frame('prompt.suggestion', 'two', 'next')
    await settle()
    expect(ghost()).toBe('next')
  })

  it('rejects stale, foreign and premature frames and clears the offer on a session switch', async () => {
    const { app, frame, ghost } = chat()
    frame('message.start', 'two')
    frame('prompt.suggestion', 'two')
    frame('message.complete', 'two')
    frame('prompt.suggestion', 'one')
    frame('prompt.suggestion', 'two', 'other', 's2')
    await settle()
    expect(ghost()).toBeUndefined()
    frame('prompt.suggestion', 'two')
    await settle()
    expect(ghost()).toBe('review the diff')
    given.session(app, 's2')
    await settle()
    expect(ghost()).toBeUndefined()
  })

  it('never offers executable commands or paints under a modal', async () => {
    const { app, frame, ghost } = chat()
    for (const text of ['/new', '!date', 'check {!date}']) {
      frame('prompt.suggestion', 'one', text)
      await settle()
      expect(ghost()).toBeUndefined()
    }
    app.open(stubOverlay('picker', { modal: true }))
    frame('prompt.suggestion')
    await settle()
    expect(ghost()).toBeUndefined()
  })
})

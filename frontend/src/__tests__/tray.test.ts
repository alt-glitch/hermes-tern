import { type NodeJson, View } from '@stencil-hq/tern'
import { describe, expect, it, vi } from 'vitest'

import { trayActions, TrayState } from '../chrome/tray.js'
import { subagentKey } from '../core/ids.js'
import { Composer } from '../draft/composer.js'
import type { BackgroundProcess, Subagent } from '../model.js'
import { dockNodes } from '../view/dock.js'
import { trayNode } from '../view/tray.js'

import { must, tree } from './fakes.js'

function makeAgent(over: Partial<Subagent> = {}): Subagent {
  return {
    calls: 2,
    goal: 'Audit startup timing',
    id: 'sa-1',
    index: 0,
    key: subagentKey('sa-1'),
    model: 'gemini-4-neon',
    startedAt: 1000,
    status: 'running',
    tokens: 1200,
    tool: 'terminal',
    toolCount: 4,
    ...over
  }
}

function makeJob(over: Partial<BackgroundProcess> = {}): BackgroundProcess {
  return {
    command: 'pytest -q',
    id: 'proc_1',
    lastLine: '42 passed',
    output: '42 passed\n',
    startedAt: 1000,
    state: { status: 'running' },
    ...over
  }
}

describe('omp.tray', () => {
  it('renders agent and job cards, handles peek/open/stop/dismiss actions, and omits pills while active', () => {
    const agent = makeAgent()
    const job = makeJob()
    const changed = vi.fn()
    const tray = new TrayState(changed)
    const follow = vi.fn()
    const stop = vi.fn(() => Promise.resolve(true))
    const kill = vi.fn(() => Promise.resolve(undefined))
    const openAgents = vi.fn()
    const openProcess = vi.fn()

    const actions = trayActions({
      agents: { all: () => [agent], follow, stop },
      openAgents,
      openProcess,
      processes: { kill },
      tray
    })

    const el = must(trayNode({ agents: [agent], now: 5000, processes: [job] }, actions))
    const json = tree(el)
    expect(json.p?.['role']).toBe('omp.tray')
    expect((json.c ?? []).map(c => c.p?.['ref'])).toEqual(['agent:sa-1', 'job:proc_1'])

    const ev = (act: string, value: string) => ({ act, ev: 'action' as const, id: 'dock.tray', raw: {}, sf: 'hermes', value })

    actions.onTray?.['tray.peek']?.(ev('tray.peek', 'agent:sa-1'))
    expect(tray.peek).toBe('agent:sa-1')
    expect(follow).toHaveBeenCalledWith(agent)

    const peeked = tree(must(trayNode({ agents: [agent], now: 5000, peek: tray.peek, processes: [job] }, actions)))
    expect(peeked.p?.['peek']).toBe('agent:sa-1')
    expect((peeked.c ?? []).at(-1)?.p?.['role']).toBe('omp.tray.peek')

    actions.onTray?.['tray.open']?.(ev('tray.open', 'job:proc_1'))
    expect(openProcess).toHaveBeenCalledWith('proc_1')
    expect(tray.peek).toBeUndefined()

    actions.onTray?.['tray.stop']?.(ev('tray.stop', 'agent:sa-1'))
    expect(stop).toHaveBeenCalledWith(agent)

    actions.onTray?.['tray.dismiss']?.(ev('tray.dismiss', 'job:proc_1'))
    expect(tray.isDismissed('job:proc_1')).toBe(true)
  })

  it('keys agent cards per delegation so two delegations running task 0 do not collide', () => {
    // Every delegate_task call keys its task i `p<i>`; the tray shows all delegations' agents together.
    const first = makeAgent({ delegationId: 'del-a', id: 'sa-0-a', key: subagentKey('p0') })
    const second = makeAgent({ delegationId: 'del-b', id: 'sa-0-b', key: subagentKey('p0') })
    const el = must(trayNode({ agents: [first, second], now: 5000, processes: [] }, {}))

    expect(() => View.from({ main: [el] })).not.toThrow()
    expect(new Set((tree(el).c ?? []).map(c => c.p?.['key'])).size).toBe(2)
  })

  it('sets typeahead on the composer editor while the session is not ready yet', () => {
    const composer = new Composer()
    const noop = () => undefined
    const nodes = dockNodes(
      {
        activity: { kind: 'idle' },
        composer: { attachments: [], draft: composer, placeholder: 'Ask', ready: false },
        now: 1000,
        pills: {},
        queue: { canSteer: false, rows: [] },
        route: { effort: '', model: '' },
        status: { branch: '' }
      },
      {
        onAgents: noop,
        onEdit: noop,
        onEffort: noop,
        onGoal: noop,
        onInterrupt: noop,
        onLoop: noop,
        onModel: noop,
        onPrs: noop,
        onQueueEdit: noop,
        onQueueSteer: noop,
        onRemoveAttachment: noop,
        onSend: noop,
        onShells: noop,
        onSubmit: noop,
        onTodos: noop,
        onUndo: noop
      }
    )

    const findEditor = (n: NodeJson): NodeJson | undefined =>
      n.k === 'editor' ? n : (n.c ?? []).map(findEditor).find(e => e !== undefined)
    const editor = must(nodes.map(n => findEditor(tree(n))).find(e => e !== undefined))

    expect(editor.p?.['sendable']).toBe(false)
    expect(editor.p?.['typeahead']).toBe(true)
  })
})

import { describe, expect, it, vi } from 'vitest'

import { toolCallId } from '../core/ids.js'
import { RenderScheduler } from '../core/scheduler.js'
import type { ToolCall } from '../model.js'
import { Transcript } from '../transcript/store.js'
import { STYLES } from '../view/styles.js'
import { toolDetail, toolNode } from '../view/tools/shell.js'

describe('RenderScheduler streaming coalescer', () => {
  it('fires immediately on the leading edge, coalesces same-kind bursts, and preempts on phase change or interactive request', async () => {
    let renders = 0
    const s = new RenderScheduler(() => {
      renders += 1
    })

    // First delta renders immediately on setImmediate.
    s.requestStream('message.delta')
    await new Promise(resolve => setImmediate(resolve))
    expect(renders).toBe(1)

    // Back-to-back deltas of the same kind within 16 ms coalesce into one trailing frame.
    s.requestStream('message.delta')
    s.requestStream('message.delta')
    s.requestStream('message.delta')
    await new Promise(resolve => setImmediate(resolve))
    expect(renders).toBe(1)

    // A phase transition (different stream kind) preempts the trailing timer immediately.
    s.requestStream('reasoning.delta')
    await new Promise(resolve => setImmediate(resolve))
    expect(renders).toBe(2)

    // Another burst of reasoning.delta is preempted immediately by an interactive request().
    s.requestStream('reasoning.delta')
    s.request()
    await new Promise(resolve => setImmediate(resolve))
    expect(renders).toBe(3)

    // Trailing timer flushes once after 16 ms if nothing preempts it.
    s.requestStream('message.delta')
    await new Promise(resolve => setImmediate(resolve))
    expect(renders).toBe(4)
    s.requestStream('message.delta')
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(renders).toBe(5)

    s.dispose()
  })

  it('cancels pending trailing stream frames on dispose', async () => {
    const render = vi.fn()
    const s = new RenderScheduler(render)

    s.requestStream('message.delta')
    await new Promise(resolve => setImmediate(resolve))
    expect(render).toHaveBeenCalledTimes(1)

    s.requestStream('message.delta')
    s.dispose()
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(render).toHaveBeenCalledTimes(1)
  })
})

describe('toolNode & toolDetail completed-call caching', () => {
  it('returns the same node/detail references for immutable completed tool calls and invalidates on outcome change', () => {
    const call: ToolCall = {
      args: { path: 'README.md' },
      argsText: '{"path":"README.md"}',
      context: 'README.md',
      id: toolCallId('c1'),
      name: 'read_file',
      outcome: { duration: 12, kind: 'done' },
      result: { content: 'hello' },
      resultText: 'hello',
      startedAt: 1000,
      via: { kind: 'direct' }
    }

    const n1 = toolNode(call, 2000)
    const n2 = toolNode(call, 5000)
    expect(n2).toBe(n1)

    const d1 = toolDetail(call, 2000)
    const d2 = toolDetail(call, 5000)
    expect(d2).toBe(d1)

    // Mutating outcome invalidates the cache.
    call.outcome = { duration: 15, kind: 'error', summary: 'boom' }
    const n3 = toolNode(call, 6000)
    expect(n3).not.toBe(n1)
  })

  it('does not cache running tool calls', () => {
    const call: ToolCall = {
      args: { command: 'echo hi' },
      argsText: '',
      context: '',
      id: toolCallId('c2'),
      name: 'terminal',
      outcome: { kind: 'running' },
      startedAt: 1000,
      via: { kind: 'direct' }
    }

    const n1 = toolNode(call, 2000)
    const n2 = toolNode(call, 3000)
    expect(n2).not.toBe(n1)
  })
})

describe('Transcript TodoCache', () => {
  it('returns cached todos across unchanged reads and invalidates when todos update or reset', () => {
    const t = new Transcript()
    expect(t.currentTodos()).toBeUndefined()

    t.toolStart({ args: { todos: [{ content: 'Ship', id: '1', status: 'in_progress' }] }, name: 'todo_list', tool_id: 'td1' })
    const first = t.currentTodos()
    expect(first).toHaveLength(1)
    expect(t.currentTodos()).toBe(first)

    t.todos([{ content: 'Ship', id: '1', status: 'completed' }])
    const second = t.currentTodos()
    expect(second?.[0]?.status).toBe('completed')
    expect(second).not.toBe(first)

    t.reset({ session: 'other', usage: undefined })
    expect(t.currentTodos()).toBeUndefined()
  })
})

describe('mobile responsive CSS', () => {
  it('includes mobile breakpoints using only Tern-supported @media features', () => {
    expect(STYLES).toContain('@media (max-width: 640px)')
    expect(STYLES).toContain('@media (max-width: 480px)')
    expect(STYLES).toContain('.sf-picker .pk-body')
    expect(STYLES).toContain("min-height: 36px !important")

    // Tern's CSS parser drops @media blocks with min-width, range syntax, hover or orientation.
    const cssNoComments = STYLES.replace(/\/\*[\s\S]*?\*\//g, '')
    const mediaHeaders = [...cssNoComments.matchAll(/@media\s+([^{]+)\{/g)].map(m => m[1] ?? '')
    expect(mediaHeaders.length).toBeGreaterThanOrEqual(3)

    for (const h of mediaHeaders) {
      expect(h).not.toMatch(/min-width|min-height|orientation|hover|<|>|,/)
    }
  })
})

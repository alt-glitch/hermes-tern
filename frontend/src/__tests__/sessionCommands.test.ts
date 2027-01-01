import { describe, expect, it, vi } from 'vitest'

import { compressReport, SESSION_COMMANDS, type SessionHost } from '../commands/session.js'
import { liveSessionId } from '../core/ids.js'
import { mutateSession, rememberFence } from '../hermes/mutate.js'
import { lastTurnRewind, retryText, retryTurnRewind } from '../hermes/rewind.js'

import { must, stub } from './fakes.js'

const MESSAGES = [
  { content: 'first', role: 'user', row_id: 1 },
  { content: 'one', role: 'assistant', row_id: 2 },
  { content: 'fix the bug', role: 'user', row_id: 3 },
  { content: 'done', role: 'assistant', row_id: 4 },
  { content: '[CONTEXT SUMMARY]: earlier work', role: 'user', row_id: 5 },
  { content: 'note', display_kind: 'notice', role: 'user', row_id: 6 }
]

const run = (name: string, host: SessionHost, arg = '') =>
  must(SESSION_COMMANDS.find(c => c.name === name || c.aliases?.includes(name))).run(host, arg)

function host(over: Partial<SessionHost> = {}, replies: Record<string, unknown> = {}) {
  const request = vi.fn(async (method: string, _params?: Record<string, unknown>, _timeoutMs?: number) => {
    const r = replies[method]

    if (r instanceof Error) {
      throw r
    }

    return method === 'session.resume' ? { execution_generation: 7, messages: MESSAGES, revision: 3, ...(typeof r === 'object' ? r : {}) } : r
  })

  const h = {
    busy: false,
    enqueue: vi.fn(),
    gw: stub<SessionHost['gw']>({ request }),
    notice: vi.fn(),
    open: vi.fn(async () => true),
    panel: vi.fn(),
    compressing: vi.fn(),
    queued: 0,
    reload: vi.fn(async () => undefined),
    send: vi.fn(),
    sid: liveSessionId('sid-1'),
    stale: () => false,
    submit: vi.fn(),
    ...over
  }

  return { h, request }
}

const mutation = (request: ReturnType<typeof host>['request']) =>
  request.mock.calls.find(([method]) => method === 'session.mutate')?.[1]

describe('rewind targets', () => {
  it('names the newest human user turn, skipping compaction carriers and display rows', () => {
    expect(lastTurnRewind({ messages: MESSAGES })).toEqual({ target_message_id: 3 })
    expect(lastTurnRewind({ messages: [] })).toBeNull()
    // The stored rows win over a display projection.
    expect(lastTurnRewind({ messages: MESSAGES, stored_messages: [{ content: 'x', role: 'user', row_id: 9 }] })).toEqual({
      target_message_id: 9
    })
  })

  it('refuses to retry a turn that carries media, before anything is rewound', () => {
    expect(retryText([{ text: 'hi', type: 'text' }])).toBe('hi')
    expect(retryText([{ type: 'image_url', image_url: 'x' }])).toBeNull()
    expect(() => retryTurnRewind({ messages: [{ content: [{ type: 'image' }], role: 'user', row_id: 1 }] })).toThrow(
      /media/
    )
  })
})

describe('session.mutate', () => {
  it('fences a rename by revision only, and a payload function sees the snapshot', async () => {
    const { request } = host({}, { 'session.mutate': { title: 'Bug hunt' } })

    await mutateSession(stub({ request }), 'sid-1', 'rename', { title: 'Bug hunt' })
    expect(mutation(request)).toMatchObject({ expected_revision: 3, operation: 'rename', payload: { title: 'Bug hunt' } })
    expect(mutation(request)).not.toHaveProperty('expected_generation')
    expect(request).toHaveBeenCalledWith('session.mutate', expect.objectContaining({ operation: 'rename' }))

    const seen = vi.fn(() => null)
    expect(await mutateSession(stub({ request }), 'sid-1', 'rewind', seen)).toBeNull()
    expect(seen).toHaveBeenCalledWith(expect.objectContaining({ revision: 3 }))
  })

  it('reuses a cached fence without a second session.resume, and retries once on revision_conflict', async () => {
    let resumes = 0
    let mutates = 0
    const request = vi.fn(async (method: string) => {
      if (method === 'session.resume') {
        resumes += 1

        return { execution_generation: 7, revision: resumes === 1 ? 3 : 5 }
      }

      mutates += 1

      if (mutates === 2) {
        throw new Error('revision_conflict')
      }

      return { execution_generation: 7, revision: mutates === 1 ? 4 : 6, status: 'applied' }
    })
    const gw = stub<SessionHost['gw']>({ request })

    await mutateSession(gw, 'sid-1', 'model', { model: 'm1' })
    expect(resumes).toBe(1)

    // Second mutation uses cached revision 4 -> hits revision_conflict -> refreshes once via session.resume -> retries with 5.
    await mutateSession(gw, 'sid-1', 'model', { model: 'm2' })
    expect(resumes).toBe(2)
    expect(mutates).toBe(3)

    // Third mutation reuses revision 6 returned by the second mutation with no extra session.resume.
    await mutateSession(gw, 'sid-1', 'model', { model: 'm3' })
    expect(resumes).toBe(2)
    expect(mutates).toBe(4)
  })

  it('ignores delayed non-authoritative session.info fences that would regress revision or generation', async () => {
    const request = vi.fn(async (method: string) => {
      if (method === 'session.resume') {
        return { execution_generation: 2, revision: 5 }
      }

      return { execution_generation: 2, revision: 6, status: 'applied' }
    })
    const gw = stub<SessionHost['gw']>({ request })

    rememberFence(gw, 'sid-1', 5, 2)
    // Delayed session.info from an earlier revision/generation must not regress the cached fence.
    rememberFence(gw, 'sid-1', 3, 1)

    await mutateSession(gw, 'sid-1', 'model', { model: 'm1' })
    expect(mutation(request)).toMatchObject({ expected_generation: 2, expected_revision: 5 })
  })
})

describe('session commands', () => {
  it('/undo rewinds the newest user turn at the current revision and reloads the transcript', async () => {
    const { h, request } = host({}, { 'session.mutate': { rewound_count: 2 } })

    await run('undo', h)

    expect(mutation(request)).toMatchObject({
      expected_generation: 7,
      expected_revision: 3,
      operation: 'rewind',
      payload: { target_message_id: 3 },
      session_id: 'sid-1'
    })
    expect(h.reload).toHaveBeenCalled()
    expect(h.notice).toHaveBeenCalledWith('Undid 2 messages.')
  })

  it('/undo with no user turn writes nothing', async () => {
    const { h, request } = host({}, { 'session.resume': { messages: [] } })

    await run('undo', h)

    expect(mutation(request)).toBeUndefined()
    expect(h.notice).toHaveBeenCalledWith('Nothing to undo.')
  })

  it('/retry rewinds, then resends the rewound turn its own text', async () => {
    const { h } = host({}, { 'session.mutate': { rewound_count: 2, target_message: { content: 'fix the bug' } } })

    await run('retry', h)

    expect(h.reload).toHaveBeenCalled()
    expect(h.send).toHaveBeenCalledWith('fix the bug')
  })

  it('/compress sends the raw argument as focus, runs the compaction rule, and reloads', async () => {
    const summary = { headline: 'Compressed 12 messages', token_line: '40k → 8k tokens' }
    const reply = { after_tokens: 8000, before_tokens: 40000, status: 'compressed', summary }
    const { h, request } = host({}, { 'session.mutate': reply })

    await run('compress', h, 'here 3')

    expect(mutation(request)).toMatchObject({ operation: 'compress', payload: { focus: 'here 3' } })
    expect(h.compressing).toHaveBeenNthCalledWith(1, 'start')
    expect(h.compressing).toHaveBeenNthCalledWith(2, { after: 8000, before: 40000 })
    expect(h.reload).toHaveBeenCalled()
    // The rule says it; a report with a note still prints.
    expect(h.notice).not.toHaveBeenCalled()

    // The shared gateway's receipt gives the counts only in its token line.
    const lined = host({}, { 'session.mutate': { status: 'applied', summary: { headline: 'Compressed: 6 → 4 messages', token_line: 'Approx request size: ~1,248 → ~831 tokens' } } })
    await run('compress', lined.h)
    expect(lined.h.compressing).toHaveBeenLastCalledWith({ after: 831, before: 1248 })

    const noted = host({}, { 'session.mutate': { status: 'compressed', summary: { ...summary, note: 'Note: estimate rose' } } })
    await run('compress', noted.h)
    expect(noted.h.notice).toHaveBeenCalledWith('✓ Compressed 12 messages\n  40k → 8k tokens\n  Note: estimate rose')
  })

  it('/compress that changed nothing or failed takes its rule back', async () => {
    const aborted = host({}, { 'session.mutate': { status: 'aborted', summary: { aborted: true, headline: 'Compression aborted' } } })
    await run('compress', aborted.h)
    expect(aborted.h.compressing).toHaveBeenLastCalledWith('none')
    expect(aborted.h.notice).toHaveBeenCalledWith('✓ Compression aborted')

    const failing = host({}, { 'session.mutate': new Error('boom') })
    await run('compress', failing.h)
    expect(failing.h.compressing).toHaveBeenLastCalledWith('none')
    expect(failing.h.notice).toHaveBeenCalledWith('/compress failed: boom', 'error')
  })

  it('/compress waits 660s on both sides of a fence refresh, but not for the refresh itself', async () => {
    const { h, request } = host({}, { 'session.mutate': { status: 'noop' } })
    rememberFence(h.gw, 'sid-1', 2, 7)
    request.mockRejectedValueOnce(new Error('revision_conflict'))

    await run('compress', h)

    expect(request).toHaveBeenNthCalledWith(1, 'session.mutate', expect.objectContaining({ expected_revision: 2 }), 660_000)
    expect(request).toHaveBeenNthCalledWith(2, 'session.resume', { session_id: h.sid })
    expect(request).toHaveBeenNthCalledWith(3, 'session.mutate', expect.objectContaining({ expected_revision: 3 }), 660_000)
  })

  it('/compress warns without retrying when the client stops waiting for the mutation', async () => {
    const { h, request } = host({}, { 'session.mutate': new Error('request timed out after 660s: session.mutate') })
    rememberFence(h.gw, 'sid-1', 3, 7)

    await run('compress', h)

    expect(request).toHaveBeenCalledTimes(1)
    expect(h.compressing).toHaveBeenLastCalledWith('none')
    expect(h.notice).toHaveBeenCalledTimes(1)
    expect(h.notice).toHaveBeenCalledWith(expect.stringMatching(/^Compression is still running/), 'warning')
  })

  it('/compress does not claim work started when session.resume times out', async () => {
    const { h, request } = host({}, { 'session.resume': new Error('request timed out after 120s: session.resume') })

    await run('compress', h)

    expect(mutation(request)).toBeUndefined()
    expect(h.notice).toHaveBeenCalledWith('/compress failed: request timed out after 120s: session.resume', 'error')
  })

  it('/compress --preview and a no-op compression leave the transcript alone', async () => {
    const preview = host({}, { 'session.mutate': { lines: ['would remove 4'], status: 'preview' } })
    await run('compress', preview.h, '--preview')
    expect(preview.h.notice).toHaveBeenCalledWith('would remove 4')
    expect(preview.h.reload).not.toHaveBeenCalled()
    expect(preview.h.compressing).not.toHaveBeenCalled()

    const noop = host({}, { 'session.mutate': { status: 'noop', summary: { headline: 'No changes', noop: true } } })
    await run('compact', noop.h)
    expect(mutation(noop.request)).toMatchObject({ payload: {} })
    expect(noop.h.reload).not.toHaveBeenCalled()
    expect(noop.h.notice).toHaveBeenCalledWith('No changes')
    expect(noop.h.compressing).toHaveBeenLastCalledWith('none')
    expect(compressReport(undefined)).toBe('✓ Transcript compressed.')
  })

  it('/branch opens the branched session and names it', async () => {
    const { h, request } = host({}, { 'session.info': { title: 'Bug hunt #2' }, 'session.mutate': { branched_session_id: 'child' } })

    await run('fork', h, 'try B')

    expect(mutation(request)).toMatchObject({ operation: 'branch', payload: { title: 'try B' } })
    expect(h.open).toHaveBeenCalledWith('child')
    expect(h.notice).toHaveBeenCalledWith('Branched → Bug hunt #2')
  })

  it('reports a refusal as the command failing', async () => {
    const { h } = host({}, { 'session.mutate': new Error('session_busy') })

    await run('undo', h)

    expect(h.notice).toHaveBeenCalledWith('/undo failed: session_busy', 'error')
  })


  it('/save, /reload and /reload-skills call their RPCs with the session', async () => {
    const { h, request } = host(
      {},
      { 'reload.env': { updated: 1 }, 'session.save': { file: '/tmp/a.json' }, 'skills.reload': { output: 'Added: x' } }
    )

    await run('save', h)
    await run('reload', h)
    await run('reload_skills', h)

    expect(request).toHaveBeenCalledWith('session.save', { session_id: 'sid-1' })
    expect(request).toHaveBeenCalledWith('reload.env', { session_id: 'sid-1' })
    expect(request).toHaveBeenCalledWith('skills.reload', { session_id: 'sid-1' })
    expect(h.notice).toHaveBeenCalledWith('Conversation saved to: /tmp/a.json', 'info')
    expect(h.notice).toHaveBeenCalledWith('Reloaded .env (1 var updated).')
    expect(h.panel).toHaveBeenCalledWith('Reload Skills', 'Added: x')
  })

  it('/reload and /reload-skills send nothing without a session: the gateway reloads only for one', async () => {
    const { h, request } = host({ sid: null })

    await run('reload', h)
    await run('reload_skills', h)

    expect(request).not.toHaveBeenCalled()
    expect(h.notice).toHaveBeenCalledTimes(2)
    expect(h.notice).toHaveBeenCalledWith('No active session.', 'warning')
    expect(h.panel).not.toHaveBeenCalled()
  })

  it('/reload-mcp calls reload.mcp, confirmed, and names the servers that did not connect', async () => {
    const { h, request } = host(
      {},
      { 'reload.mcp': { message: 'MCP servers reconciled (added: argus)', session: 'applied', status: 'reloaded', unavailable: ['linear'] } }
    )

    await run('reload_mcp', h)

    expect(request).toHaveBeenCalledWith('reload.mcp', { confirm: true, session_id: 'sid-1' })
    expect(h.panel).toHaveBeenCalledWith('Reload MCP', 'MCP servers reconciled (added: argus)')
    expect(h.notice).toHaveBeenCalledWith('Did not connect: linear.', 'warning')
  })

  it('/rollback lists, diffs and restores checkpoints', async () => {
    const { h, request } = host(
      {},
      {
        'rollback.diff': { diff: '-a\n+b', stat: '1 file changed' },
        'rollback.list': { checkpoints: [{ hash: 'abcdef1234567', message: 'before edit', timestamp: 't1' }], enabled: true },
        'rollback.restore': { history_removed: 2, message: 'restored to abcdef1', success: true }
      }
    )

    await run('rollback', h)
    expect(h.panel).toHaveBeenCalledWith('Rollback checkpoints', '1. abcdef1234  t1 · before edit')

    await run('rollback', h, 'diff 1')
    expect(request).toHaveBeenCalledWith('rollback.diff', { hash: '1', session_id: 'sid-1' })
    expect(h.panel).toHaveBeenCalledWith('Rollback diff', '1 file changed\n\n-a\n+b')

    await run('rollback', h, '1 src/a.ts')
    expect(request).toHaveBeenCalledWith('rollback.restore', { file_path: 'src/a.ts', hash: '1', session_id: 'sid-1' })
    expect(h.reload).toHaveBeenCalled()
    expect(h.notice).toHaveBeenCalledWith('Rollback restored src/a.ts: restored to abcdef1')
  })

})

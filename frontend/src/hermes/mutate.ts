// Session controls on the shared gateway: one revision-fenced `session.mutate`
// (gateway/session_mutations.py). Ported from Hermes' ui-tui/src/app/slash/canonicalSessionControls.ts
// (mutateCanonical, modelPayload) without its Ink stores; the CAS tuple comes from a fresh
// `session.resume`, as there.
import { randomUUID } from 'node:crypto'

import type { CompressionSummary, SessionMutateResult } from '@hermes/shared/gateway-events'
import type { GatewayClient } from '@hermes/shared/gateway-client'

import { errorText } from '../core/errors.js'
import { type AdaptedSnapshot, rpc } from '../wire/rpc.js'

type Gw = Pick<GatewayClient, 'request'>

interface SessionFence {
  revision?: number
  execution_generation?: number
  maxRevision: number
  maxGeneration: number
}

const fences = new WeakMap<Gw, Map<string, SessionFence>>()

function fenceFor(gw: Gw, sid: string): SessionFence | undefined {
  return fences.get(gw)?.get(sid)
}

/**
 * Records a gateway-reported revision and/or execution generation for `(gw, sid)`.
 * Non-authoritative updates (async `session.info` events) are monotonic so delayed events never
 * regress a newer fence; authoritative updates (`session.resume` / `session.mutate`) set the exact
 * tuple returned by the gateway.
 */
export function rememberFence(
  gw: Gw,
  sid: string,
  revision: unknown,
  generation: unknown,
  authoritative = false
): void {
  if (!sid) {
    return
  }

  let bySession = fences.get(gw)

  if (!bySession) {
    bySession = new Map()
    fences.set(gw, bySession)
  }

  const prev = bySession.get(sid) ?? { maxGeneration: -1, maxRevision: -1 }
  const rev = isSafeInteger(revision) ? revision : undefined
  const gen = isSafeInteger(generation) ? generation : undefined

  if (rev === undefined && gen === undefined) {
    return
  }

  if (!authoritative) {
    if ((rev !== undefined && rev < prev.maxRevision) || (gen !== undefined && gen < prev.maxGeneration)) {
      return
    }
  }

  const genAdvanced = gen !== undefined && prev.execution_generation !== undefined && gen > prev.execution_generation
  const nextRev = rev !== undefined ? rev : genAdvanced ? undefined : prev.revision
  const nextGen = gen !== undefined ? gen : prev.execution_generation
  const next: SessionFence = {
    ...(nextRev !== undefined ? { revision: nextRev } : {}),
    ...(nextGen !== undefined ? { execution_generation: nextGen } : {}),
    maxGeneration: authoritative && gen !== undefined ? gen : Math.max(prev.maxGeneration, gen ?? -1),
    maxRevision: authoritative && rev !== undefined ? rev : Math.max(prev.maxRevision, rev ?? -1)
  }

  bySession.set(sid, next)
}

function clearFence(gw: Gw, sid: string): void {
  const bySession = fences.get(gw)
  const prev = bySession?.get(sid)

  if (!bySession || !prev) {
    return
  }

  bySession.set(sid, { maxGeneration: prev.maxGeneration, maxRevision: prev.maxRevision })
}

function isFenceConflict(error: unknown): boolean {
  const msg = errorText(error)

  return msg.includes('revision_conflict') || msg.includes('stale_revision') || msg.includes('stale_generation')
}

export type SessionOperation = 'model' | 'reasoning' | 'delete' | 'rename' | 'rewind' | 'compress' | 'branch'

/**
 * What `session.mutate` answers: the contract's fields, and those of the operations this frontend
 * sends, which the contract leaves open (a model switch's `confirm`, a branch's child, a rename's title).
 */
export type MutationResult = SessionMutateResult & {
  status?: string
  model?: string
  confirm?: string
  confirm_message?: string
  target_model?: string
  execution_generation?: number
  /** A `branch`'s child session. */
  branched_session_id?: string
  /** A `rename`'s stored title. */
  title?: string
  /** A `compress`'s report, as the classic `session.compress` result carries it. */
  summary?: CompressionSummary | null
}

type Payload = Record<string, unknown>

/** Number.isSafeInteger as a guard. */
const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value)

/** Runs `fn` with session `sid`'s execution generation, using the cached fence when available and retrying once on `stale_generation`. */
export async function withGeneration<T>(gw: Gw, sid: string, fn: (generation: number) => Promise<T>): Promise<T> {
  const cached = fenceFor(gw, sid)?.execution_generation

  if (cached !== undefined) {
    try {
      return await fn(cached)
    } catch (error) {
      clearFence(gw, sid)

      if (!errorText(error).includes('stale_generation')) {
        throw error
      }
    }
  }

  const generation = await currentGeneration(gw, sid)

  try {
    return await fn(generation)
  } catch (error) {
    clearFence(gw, sid)
    throw error
  }
}

/** Session `sid`'s current execution generation (the fence for steer/interrupt). */
export async function currentGeneration(gw: Gw, sid: string): Promise<number> {
  const cached = fenceFor(gw, sid)?.execution_generation

  if (cached !== undefined) {
    return cached
  }

  const snapshot = await rpc(gw, 'session.resume', { session_id: sid })
  const generation = snapshot && 'execution_generation' in snapshot ? snapshot.execution_generation : undefined

  if (!isSafeInteger(generation)) {
    throw new Error('The session did not report its execution generation; try again.')
  }

  rememberFence(gw, sid, 'revision' in snapshot ? snapshot.revision : undefined, generation, true)

  return generation
}

// Match Hermes Desktop's wait for the summary call, which can outlast the client's 120s default.
const COMPRESS_TIMEOUT_MS = 660_000

async function sendMutation(
  gw: Gw,
  sid: string,
  operation: SessionOperation,
  body: Payload,
  revision: number,
  generation: number | undefined
): Promise<MutationResult> {
  const result = await rpc(gw, 'session.mutate', {
    session_id: sid,
    request_id: randomUUID(),
    expected_revision: revision,
    ...(operation === 'rename' || generation === undefined ? {} : { expected_generation: generation }),
    operation,
    payload: body
  }, operation === 'compress' ? COMPRESS_TIMEOUT_MS : undefined)

  if (!result) {
    throw new Error('session.mutate returned nothing')
  }

  rememberFence(
    gw,
    sid,
    'revision' in result ? result['revision'] : undefined,
    'execution_generation' in result ? result['execution_generation'] : undefined,
    true
  )

  return result
}

/**
 * Mutates session `sid` at its current revision and generation; throws the owner's refusal.
 * `payload` may be a function of the same snapshot (a rewind names its target row from it); its
 * null means "nothing to do" and resolves null without a write. A rename (metadata) carries no
 * generation fence, as mutateCanonical sends it.
 */
export async function mutateSession(
  gw: Gw,
  sid: string,
  operation: SessionOperation,
  payload: Payload
): Promise<MutationResult>
export async function mutateSession(
  gw: Gw,
  sid: string,
  operation: SessionOperation,
  payload: Payload | ((snapshot: AdaptedSnapshot) => Payload | null)
): Promise<MutationResult | null>
export async function mutateSession(
  gw: Gw,
  sid: string,
  operation: SessionOperation,
  payload: Payload | ((snapshot: AdaptedSnapshot) => Payload | null)
): Promise<MutationResult | null> {
  if (typeof payload !== 'function') {
    const cached = fenceFor(gw, sid)
    const rev = cached?.revision
    const gen = cached?.execution_generation

    if (rev !== undefined && (operation === 'rename' || gen !== undefined)) {
      try {
        return await sendMutation(gw, sid, operation, payload, rev, gen)
      } catch (error) {
        clearFence(gw, sid)

        if (!isFenceConflict(error)) {
          throw error
        }
      }
    }
  }

  const snapshot = await rpc(gw, 'session.resume', { session_id: sid })

  if (!snapshot || !('revision' in snapshot) || !isSafeInteger(snapshot.revision) || !isSafeInteger(snapshot.execution_generation)) {
    throw new Error('The session did not report its revision; try again.')
  }

  rememberFence(gw, sid, snapshot.revision, snapshot.execution_generation, true)

  const body = typeof payload === 'function' ? payload(snapshot) : payload

  if (!body) {
    return null
  }

  try {
    return await sendMutation(gw, sid, operation, body, snapshot.revision, snapshot.execution_generation)
  } catch (error) {
    clearFence(gw, sid)
    throw error
  }
}

/** Parsed `/model` arguments: the session mutation payload plus whether `--global` saves the default. */
export interface ParsedModelArg {
  global: boolean
  payload: { model: string; provider?: string }
}

/** Parses `<model> [--provider <slug>] [--session] [--global]`. */
export function parseModelArg(arg: string): ParsedModelArg {
  const parts = arg.trim().split(/\s+/)
  const model = parts.shift() ?? ''

  if (!model || model.startsWith('--')) {
    throw new Error('Usage: /model <name> [--provider <slug>] [--global]')
  }

  const payload: ParsedModelArg['payload'] = { model }
  let global = false

  for (let flag = parts.shift(); flag !== undefined; flag = parts.shift()) {
    if (flag === '--session' || flag === '--tui-session') {
      continue
    }

    if (flag === '--global') {
      global = true

      continue
    }

    const value = parts[0]

    if (flag === '--provider' && value && !value.startsWith('--')) {
      payload.provider = value
      parts.shift()

      continue
    }

    throw new Error(`/model: ${flag} is not supported here`)
  }

  return { global, payload }
}

// What the question sheets share: their option list, the answer they give and the line that says
// how it went, their key hints, the ↑/↓ wrap and Ctrl+C. Each sheet is a modal bottom sheet in the
// shapes and roles omp's ask sheet uses (`omp.overlay.ask`, its options and action row), which
// Tern's chat styles size like the composer and read to show the pane as waiting for input.

import type { ServerRequest } from '../wire/requests.js'
import type { JSX, Key } from '@stencil-hq/tern'

import { optional } from '../core/assert.js'
import { errorText } from '../core/errors.js'
import { describeRpcError } from '../hermes/rpcErrors.js'
import type { Overlay, OverlayHost } from '../overlays/overlay.js'

/** One row of a sheet's option list. */
export interface Option {
  id: string
  label: string
  detail?: string
  recommended?: boolean
  checked?: boolean
  /** The key that picks it, drawn at the row's end. */
  key?: string
  /** A radio (the default), a checkbox, or the Other row (with a checkbox in a multiple choice). */
  role?: 'omp.ask.check' | 'omp.ask.option' | 'omp.ask.other' | 'omp.ask.other.check'
}

/** Ctrl+C on a question sheet declines it, as Esc does (the TUI's `cancelOverlayFromCtrlC`). */
export const isCtrlC = (k: Key) => k.ctrl && k.name === 'c'

/** The option list `listKey`, its items keyed under node `id`; a click selects, a double click or Enter picks. */
export function optionList(
  listKey: string,
  id: string,
  options: Option[],
  selected: number,
  select: (i: number) => void,
  pick: (i: number) => void
): JSX.Element {
  const at = (item: string) => options.findIndex(o => `${id}.${o.id}` === item)

  return (
    <list
      key={listKey}
      onActivate={ev => {
        const i = at(ev.item)

        if (i >= 0) {
          pick(i)
        }
      }}
      onSelect={ev => {
        const i = at(ev.item)

        if (i >= 0) {
          select(i)
        }
      }}
      role="omp.ask.options"
      {...optional('selected', options[selected] ? `${id}.${options[selected].id}` : undefined)}
    >
      {options.map(o => (
        <item
          key={o.id}
          {...optional('detail', o.detail ? [o.role?.startsWith('omp.ask.other') ? { s: 'dim', t: o.detail } : { t: o.detail }] : undefined)}
          {...optional('hint', o.key ? [o.key] : undefined)}
          {...optional('icon', o.checked ? 'check' : undefined)}
          label={[{ t: o.label }]}
          role={o.role ?? 'omp.ask.option'}
          {...optional('tone', o.checked ? 'success' : undefined)}
          {...optional('value', o.recommended ? [{ s: 'accent', t: 'Recommended' }] : undefined)}
        />
      ))}
    </list>
  )
}

/**
 * How the answer to a sheet's request stands. `what` names the answer a line speaks of ('' for one
 * the sheet does not name: a typed value never goes in).
 */
type Delivery =
  | { readonly kind: 'open' }
  | { readonly kind: 'sending'; readonly what: string }
  | { readonly kind: 'failed'; readonly what: string; readonly reason: string }
  /** No connection to answer on. `unconfirmed` is the answer that was given but never confirmed. */
  | { readonly kind: 'offline'; readonly unconfirmed: string | undefined }

/** Refusal codes the gateway answers a prompt with, in words. */
const REFUSALS: Readonly<Record<string, string>> = {
  invalid_params: 'Hermes refused this answer (invalid_params)',
  permission_denied: 'Hermes does not let this pane answer (permission_denied)',
  stale_generation: 'the turn that asked has ended'
}

/** What a drop did to an answer already given, once the gateway is seen to wait still. */
const DROPPED = 'the connection dropped before Hermes got it'

/** Why an answer failed, as a clause: no full stop at its end. */
const reasonOf = (error: unknown) => REFUSALS[errorText(error)] ?? describeRpcError(error).replace(/\.$/, '')

/**
 * The one answer a sheet gives its request. The sheet closes only once the answer is taken: a
 * channel request says so by its write (`false`: nothing was sent), a shared prompt by its RPC
 * (hermes/sharedPrompts.ts). Anything else keeps the sheet, and what the user picked or typed in
 * it, to answer again. Nothing is ever sent again on its own.
 */
export class Answering {
  #req: ServerRequest
  #state: Delivery = { kind: 'open' }
  #written = false
  /** Set once the sheet is gone while its answer was on its way: says there why it failed. */
  #late: ((line: string) => void) | undefined
  readonly #host: Pick<OverlayHost, 'changed'>
  readonly #close: () => void

  constructor(req: ServerRequest, host: Pick<OverlayHost, 'changed'>, close: () => void) {
    this.#req = req
    this.#host = host
    this.#close = close
  }

  /** An answer is on its way: its own reply says how it went. */
  get sending(): boolean {
    return this.#state.kind === 'sending'
  }

  /** No answer can go out now: one is on its way, or there is no connection. */
  get busy(): boolean {
    return this.#state.kind === 'sending' || this.#state.kind === 'offline'
  }

  /** The sheet goes while its answer is on its way: should that fail, `notice` says so instead. */
  leave(notice: (line: string) => void) {
    this.#late = notice
  }

  /** The last answer failed, or none can go now: Esc closes the sheet without answering. */
  get stuck(): boolean {
    return this.#state.kind === 'failed' || this.#state.kind === 'offline'
  }

  /** An answer was given on a connection that dropped before Hermes confirmed it. */
  get unconfirmed(): boolean {
    return this.#state.kind === 'offline' && this.#state.unconfirmed !== undefined
  }

  /** The answer went out on a wire that never says it arrived: the gateway asking again means it did not. */
  get written(): boolean {
    return this.#written
  }

  /** Starts a sheet whose request was answered before, and is asked again because that answer was lost. */
  lost() {
    this.#become({ kind: 'failed', reason: DROPPED, what: '' })
  }

  /** Answers with `result`, which a failure line calls `what`. One at a time, and none while disconnected. */
  give(result: Record<string, unknown>, what = '') {
    if (this.busy) {
      return
    }

    const sent: unknown = this.#req.respond(result)

    if (!isThenable(sent)) {
      if (sent === false) {
        return this.#become({ kind: 'failed', reason: 'there is no connection to Hermes right now', what })
      }

      this.#written = true

      return this.#close()
    }

    const sending: Delivery = { kind: 'sending', what }
    this.#become(sending)
    sent.then(
      () => this.#close(),
      (error: unknown) => {
        // A drop already said what became of it.
        if (this.#state === sending) {
          this.#become({ kind: 'failed', reason: reasonOf(error), what })
          this.#late?.(`Not answered${what ? ` (${what})` : ''}: ${reasonOf(error)}.`)
        }
      }
    )
  }

  /** The connection went away: the sheet keeps what it holds until the request comes back or is known to be gone. */
  disconnect() {
    if (this.#state.kind !== 'offline') {
      this.#become({ kind: 'offline', unconfirmed: this.#state.kind === 'sending' ? this.#state.what : undefined })
    }
  }

  /** The gateway sent the same request again (after a reconnect): it still waits, so it is answered through `req` now. */
  rejoin(req: ServerRequest) {
    this.#req = req

    if (this.#state.kind === 'offline') {
      this.#become(
        this.#state.unconfirmed === undefined
          ? { kind: 'open' }
          : { kind: 'failed', reason: DROPPED, what: this.#state.unconfirmed }
      )
    }
  }

  /** The line under the question: the answer in flight, why it failed and what to do (`retry`), or that none can go now. */
  line(retry = 'Answer again'): JSX.Element | null {
    const s = this.#state

    switch (s.kind) {
      case 'open':
        return null
      case 'sending':
        return <text key="sending" spans={[{ s: 'dim', t: 'Sending…' }]} />
      case 'failed':
        return this.#error(`Not answered${s.what ? ` (${s.what})` : ''}: ${s.reason}. ${retry}, or Esc to close without answering.`)
      case 'offline':
        return this.#error('Disconnected from Hermes. Your choice is kept: answer once it reconnects, or Esc to close without answering.')
    }
  }

  #error(t: string): JSX.Element {
    return <text key="sending" spans={[{ s: 'error', t }]} wrap="word" />
  }

  #become(state: Delivery) {
    this.#state = state
    this.#host.changed()
  }
}

/** A question sheet: an overlay, and the answer it gives. */
export interface PromptSheet extends Overlay {
  readonly answer: Answering
}

const isThenable = (v: unknown): v is PromiseLike<unknown> =>
  typeof v === 'object' && v !== null && 'then' in v && typeof v.then === 'function'

/** An answer no sheet waits on: a refusal has nowhere to show, and must not surface as an unhandled rejection. */
export function settleQuietly(sent: unknown) {
  if (isThenable(sent)) {
    sent.then(undefined, () => undefined)
  }
}

/** One key hint beside the buttons: the keys that do one thing (each a combo), then what they do. */
export type KeyHint = readonly [keys: readonly (readonly string[])[], does: string]

/** The keys the sheet takes right now, in a quiet line beside its buttons. */
export function keysLine(hints: readonly KeyHint[]): JSX.Element {
  return (
    <row align="center" gap="md" key="keys" role="hermes.ask.keys">
      {hints.map(([alternatives, does], i) => (
        <row align="center" gap="xs" key={`k${i}`}>
          {alternatives.flatMap((keys, j) => [
            ...(j ? [<text key={`or${j}`} spans={[{ s: 'dim', t: '/' }]} wrap="none" />] : []),
            <kbd key={`k${j}`} keys={[...keys]} />
          ])}
          <text key="t" spans={[{ s: 'dim', t: does }]} wrap="none" />
        </row>
      ))}
    </row>
  )
}

/** ↑/↓ (⌃P/⌃N) through `count` rows, wrapping; undefined when `key` isn't a move. */
export function moved(key: Key, at: number, count: number): number | undefined {
  if (key.name === 'up' || (key.ctrl && key.name === 'p')) {
    return (at - 1 + count) % count
  }

  if (key.name === 'down' || (key.ctrl && key.name === 'n')) {
    return (at + 1) % count
  }

  return undefined
}

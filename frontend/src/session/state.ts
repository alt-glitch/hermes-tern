// The open session's state, in one place: its ids, the gateway's session.info and usage, and what
// Enter does while a turn runs. Each write asks for a render. Work that awaits on the shown session
// takes a ticket from here and checks it after each await.

import type { Usage } from '@hermes/shared/gateway-events'
import type { SessionInfo } from '@hermes/shared/gateway-types'
import { EMPTY_PROMPT_SUGGESTION } from '@hermes/shared/prompt-suggestion'

import type { SessionView } from '../app/ports.js'
import { Epoch, type Ticket } from '../core/epoch.js'
import { type LiveSessionId, NO_SESSION, type SessionIds, type StoredSessionId } from '../core/ids.js'
import type { ParsedModelArg } from '../hermes/mutate.js'
import type { BusyMode } from '../turn/serverQueue.js'
import type { ModelOutcome } from '../wire/schemas.js'

/** A ticket for the session shown when it was taken (`sid`, null for none). */
export interface SessionTicket extends Ticket {
  /** The runtime id shown when the ticket was taken. */
  readonly sid: LiveSessionId | null
  /** Its stored id then: null for a chat the gateway had not named one for. */
  readonly stored: StoredSessionId | null
}

/**
 * A ticket for the session `shown()` names now: current while it names that session again. A
 * reattach that keeps the runtime id makes it current again; `signal` stays aborted once it ended.
 */
export function sessionTicket(shown: () => LiveSessionId | null, signal: AbortSignal, stored: StoredSessionId | null = null): SessionTicket {
  const sid = shown()

  return { isCurrent: () => shown() === sid, signal, sid, stored }
}

/** What a pick asks for: the model, and what was chosen beside it. */
export interface ModelTarget extends ParsedModelArg {
  effort?: string | undefined
  fast?: 'fast' | 'normal' | undefined
  /** The gateway's token for a guarded model the user said yes to. */
  confirm?: string | undefined
}

/** A model picked for the shown session that is not its model yet. */
export interface PendingModel {
  readonly target: ModelTarget
  /** Its requests in flight ended; a later pick writes after them. */
  readonly done: Promise<void>
  /** The model the gateway's receipt names, while the gateway keeps the pick for the running turn's end. */
  deferred?: string | undefined
  /** What the gateway last said of a pick while this one's request was out: its events can overtake the receipt. */
  overtook?: ModelOutcome | undefined
}

/**
 * Whether prompts wait for `pick`: until the gateway has it on record. Fast is not in that record,
 * so with Fast picked too they wait until it is set, after the model.
 */
export function holdsPrompts(pick: PendingModel | undefined): boolean {
  return pick !== undefined && (!pick.deferred || pick.target.fast !== undefined)
}

/** The open session: ids, info, usage and busy-input mode; every write asks for a render. */
export class SessionState implements SessionView {
  readonly #changed: () => void
  #ref: SessionIds = NO_SESSION
  #info: SessionInfo | null = null
  #usage: Usage | null = null
  #busyMode: BusyMode = 'queue'
  pendingModel?: PendingModel
  suggestion = EMPTY_PROMPT_SUGGESTION
  /** One generation per shown runtime id: a ticket's signal aborts once the view leaves its session. */
  readonly #shown = new Epoch()

  constructor(changed: () => void) {
    this.#changed = changed
  }

  /** The open session's ids: the runtime id requests name, and the stored id it is saved under. */
  get ref(): SessionIds {
    return this.#ref
  }

  set ref(ref: SessionIds) {
    if (ref.live !== this.#ref.live) {
      delete this.pendingModel
      this.suggestion = EMPTY_PROMPT_SUGGESTION
      this.#shown.next()
    }

    this.#ref = ref
    this.#changed()
  }

  /** The gateway's session.info, merged; null before the first session. */
  get info(): SessionInfo | null {
    return this.#info
  }

  set info(info: SessionInfo | null) {
    this.#info = info
    this.#changed()
  }

  /** The session's token and context counters. */
  get usage(): Usage | null {
    return this.#usage
  }

  set usage(usage: Usage | null) {
    this.#usage = usage
    this.#changed()
  }

  /** What Enter does while a turn runs (`display.busy_input_mode`); queue until the gateway says. */
  get busyMode(): BusyMode {
    return this.#busyMode
  }

  set busyMode(mode: BusyMode) {
    this.#busyMode = mode
    this.#changed()
  }

  /** A ticket for the session shown now: current while the view shows it. */
  ticket(): SessionTicket {
    return sessionTicket(() => this.#ref.live, this.#shown.current().signal, this.#ref.stored)
  }
}

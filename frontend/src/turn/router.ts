// Where a prompt goes: sent now, through the busy path (steer, redirect or queue, as
// busy_input_mode says), behind a turn or a compaction, or held until a session is adopted. One
// router for the composer's prompts, a slash command's, the queue's drain and the session
// commands' sends. Two gates read the session's state: canSend (where a prompt goes) and
// canSwitch (whether the view may move to another session); each entry point reads one of them.

import type { GatewayClient } from '@hermes/shared/gateway-client'

import { type LiveSessionId, newInputId } from '../core/ids.js'
import { holdsPrompts, type PendingModel, type SessionTicket } from '../session/state.js'
import type { Transcript } from '../transcript/store.js'
import { rpc } from '../wire/rpc.js'

import type { Activity } from './activity.js'
import { redirectTurn, steerTurn } from './control.js'
import { EXPANDING_LABEL, expand, type Expanded, hasCommands } from './expand.js'
import { IMAGE_ONLY_PROMPT, type Prompt, shownText, userImages } from './prompt.js'
import type { PromptQueue } from './queue.js'
import type { BusyMode } from './serverQueue.js'

/** What the gates read: the shown session's state when a prompt arrives. */
export interface GateState {
  /** The session's runtime id; null before the first session and while the gateway is down. */
  sid: LiveSessionId | null
  /** A session switch is in flight: the prompt belongs to the session it adopts. */
  switching: boolean
  /** The model picked and not in place yet: prompts may wait for it (holdsPrompts). */
  pendingModel?: PendingModel | undefined
  /** A turn runs, or a send's `{!cmd}`s do. */
  busy: boolean
  /** A compaction runs. */
  compacting: boolean
  /** The launcher's --image still waits for the first session. */
  awaitingStartup: boolean
}

/** What the session is doing: a turn (it wins over a compaction inside it), a compaction, or nothing. */
type Doing = 'turn' | 'compaction' | 'nothing'

function doing(s: GateState): Doing {
  if (s.busy) {
    return 'turn'
  }

  return s.compacting ? 'compaction' : 'nothing'
}

/**
 * Where a prompt can go now. `hold`: no session yet, or a switch in flight (it belongs to the
 * session adopted next); `busy`: a turn runs (the busy path); `behind`: a compaction runs (no turn
 * to steer, so it waits behind it); `send`: the session is idle.
 */
export type SendGate =
  | { kind: 'hold' }
  | { kind: 'busy'; sid: LiveSessionId }
  | { kind: 'behind'; sid: LiveSessionId }
  | { kind: 'send'; sid: LiveSessionId }

/** Where a prompt can go now, read from the whole state once: every entry point asks here. */
export function canSend(s: GateState): SendGate {
  if (!s.sid || s.switching) {
    return { kind: 'hold' }
  }

  const { sid } = s

  switch (doing(s)) {
    case 'turn':
      return { kind: 'busy', sid }

    case 'compaction':
      return { kind: 'behind', sid }

    case 'nothing':
      return { kind: 'send', sid }
  }
}

/** Whether the oldest held prompt may go: the session can take a send, and no model pick or startup image holds it. */
export function canDrain(s: GateState): boolean {
  return canSend(s).kind === 'send' && !s.awaitingStartup && !holdsPrompts(s.pendingModel)
}

/** Whether the view may move to another session: `wait` says why not. */
export type SwitchGate = { kind: 'switch' } | { kind: 'wait'; notice: string }

/**
 * A switch waits while a turn or a compaction runs: the prompts queued behind it, and its result,
 * are this session's. A switch in flight may be superseded by another.
 */
export function canSwitch(s: GateState): SwitchGate {
  switch (doing(s)) {
    case 'turn':
      return { kind: 'wait', notice: 'Wait for the current turn to finish (or press Esc twice) before switching sessions.' }

    case 'compaction':
      return { kind: 'wait', notice: 'Wait for the compaction to finish before switching sessions.' }

    case 'nothing':
      return { kind: 'switch' }
  }
}

/** What the router reaches of the app. */
export interface RouterHost {
  readonly gw: Pick<GatewayClient, 'request'>
  readonly activity: Activity
  readonly queue: PromptQueue
  readonly transcript: Pick<Transcript, 'notice' | 'steer' | 'user'>
  /** The session's state, for the gates. */
  gates(): GateState
  /** A ticket for the shown session, to check after an await: stale once a switch away from it begins. */
  ticket(): SessionTicket
  /** Puts a prompt that did not go back into the composer. */
  restore(prompt: Prompt): void
  /** Asks for a render. */
  changed(): void
}

/** How a prompt is sent: `display` is what the transcript shows; `queued` marks a drained queue entry. */
export interface SendOptions {
  display?: string | undefined
  queued?: boolean
}

/** Routes each prompt through the gates. */
export class PromptRouter {
  readonly #host: RouterHost

  constructor(host: RouterHost) {
    this.#host = host
  }

  /**
   * Sends, queues or holds `prompt` (a typed one, or a slash command's) as canSend says; while a
   * turn runs, as `mode` says.
   */
  route(prompt: Prompt, mode: BusyMode) {
    const host = this.#host
    const gates = host.gates()
    const { kind } = canSend(gates)
    // A model pick is the next turn's: what joins the running one goes at once.
    const joins = kind === 'busy' && mode !== 'queue' && !prompt.images.length

    if (kind !== 'hold' && (holdsPrompts(gates.pendingModel) ? !joins : host.queue.behindModel)) {
      return host.queue.holdForModel(host.ticket(), prompt, mode)
    }

    switch (kind) {
      case 'hold':
        return host.queue.hold(prompt)

      case 'busy':
        return void this.#busyInput(prompt, mode)

      case 'behind':
        return this.behind(prompt)

      case 'send':
        return this.send(prompt)
    }
  }

  /**
   * Sends what is held and can go. Once the turn the first prompt behind a model pick started runs,
   * the ones after it go as if they were entered now.
   */
  drain() {
    const { queue } = this.#host

    // The turn it starts does not run yet: a steer now would find none.
    if (queue.drain()) {
      return
    }

    for (;;) {
      const gates = this.#host.gates()
      const next = canSend(gates).kind === 'busy' && !holdsPrompts(gates.pendingModel) ? queue.takeBehindModel() : undefined

      if (!next) {
        return
      }

      void this.#busyInput(next.prompt, next.mode)
    }
  }

  /**
   * A prompt entered while a turn runs, as Ink's handleBusyInput: `steer` injects it into the turn,
   * `interrupt` redirects the turn with it, `queue` puts it behind the turn. A steer or redirect
   * carries no images, and one the gateway refuses is queued instead.
   */
  async #busyInput(prompt: Prompt, mode: BusyMode) {
    const host = this.#host
    const ticket = host.ticket()
    const { sid } = ticket

    if (!sid || mode === 'queue') {
      return this.behind(prompt)
    }

    // A steer and a redirect carry text only: the images would be dropped, so the prompt waits for
    // its own turn, and the pane says so rather than queueing it silently.
    if (prompt.images.length) {
      host.transcript.notice(
        `Images cannot join a running turn (a ${mode === 'steer' ? 'steer' : 'redirect'} carries text only), so this prompt waits for the turn to end. Esc Esc stops the turn to send it now.`,
        'info'
      )

      return this.behind(prompt)
    }

    const ready = await this.expanded(sid, prompt)

    if (!ready) {
      return
    }

    if (ticket.signal.aborted || !ticket.isCurrent()) {
      return host.queue.recover(ticket, prompt)
    }

    const r = await (mode === 'steer' ? steerTurn : redirectTurn)(host.gw, sid, ready.text)

    if (ticket.signal.aborted || !ticket.isCurrent()) {
      if (!r.ok) {
        host.queue.recover(ticket, prompt)
      }

      return
    }

    if (r.ok) {
      host.transcript.steer(shownText(prompt), Date.now(), { redirect: mode !== 'steer' })
    } else {
      if (r.error) {
        host.transcript.notice(`${mode === 'steer' ? 'Steer' : 'Redirect'} failed: ${r.error}. Queued instead.`, 'warning')
      }

      this.behind(prompt)
    }

    host.changed()
  }

  /**
   * Puts `prompt` behind the running turn: into the gateway's queue at once, or held here for the
   * next session while none is adopted; `first` holds it ahead of the prompts held already (it was
   * sent before any of them).
   */
  behind(prompt: Prompt, { first = false }: { first?: boolean } = {}) {
    const host = this.#host
    const gates = host.gates()
    const gate = canSend(gates)

    if (gate.kind === 'hold') {
      if (first) {
        host.queue.holdFirst(prompt)
      } else {
        host.queue.hold(prompt)
      }

      host.queue.drain()

      return host.changed()
    }

    if (holdsPrompts(gates.pendingModel)) {
      return host.queue.holdForModel(host.ticket(), prompt, 'queue', { first })
    }

    void host.queue.admit(gate.sid, prompt)
  }

  /** `prompt` with its `{!cmd}`s run (a typed prompt's); undefined when one failed (the prompt is back in the composer). */
  expanded(sid: LiveSessionId, prompt: Prompt): Promise<Expanded | undefined> {
    return expand(this.#host, sid, prompt)
  }

  /**
   * Sends `prompt` now; `queued` marks a drained queue entry (the gateway must queue it, never steer
   * with it). A typed prompt's `{!cmd}`s run first and their output takes their place; `display` is
   * what the transcript shows.
   */
  send(prompt: Prompt, { display = prompt.kind === 'command' ? prompt.display : undefined, queued = false }: SendOptions = {}) {
    const host = this.#host
    const gates = host.gates()
    const gate = canSend(gates)

    // No session, or a switch in flight: the prompt belongs to the session it adopts. A turn or a
    // compaction does not stop it (a drained prompt, or one the busy path already chose to send).
    if (gate.kind === 'hold') {
      host.queue.holdFirst(prompt)

      return
    }

    // A model picked while this prompt's `{!cmd}`s ran: it was entered before those already waiting.
    if (holdsPrompts(gates.pendingModel)) {
      const shown: Prompt = display === undefined ? prompt : { display, images: prompt.images, kind: 'command', text: prompt.text }

      return host.queue.holdForModel(host.ticket(), shown, 'queue', { first: true })
    }

    const { sid } = gate

    if (prompt.kind === 'typed' && hasCommands(prompt)) {
      // The expansion counts as busy: the working line says so, and nothing else is sent meanwhile.
      // A turn that starts meanwhile takes the row, and the expansion's end leaves it; the expanded
      // prompt then goes behind that turn, not into it, ahead of those held while it expanded (the
      // shared gateway's queue only appends).
      const row = host.activity.startBusy(EXPANDING_LABEL)
      host.changed()
      void this.expanded(sid, prompt).then(ready => {
        const overtaken = !row.isCurrent()
        host.activity.endBusy(row)

        if (ready && overtaken) {
          this.behind({ images: ready.images, kind: 'app', text: ready.text }, { first: true })
        } else if (ready) {
          this.send({ images: ready.images, kind: 'app', text: ready.text }, { display: prompt.text, queued })
        } else {
          // A command that could not run refuses the whole prompt: it is back in the composer to edit.
          host.queue.drain()
          host.changed()
        }
      })

      return
    }

    const ticket = host.ticket()
    const { images } = prompt
    const text = prompt.text || (images.length ? IMAGE_ONLY_PROMPT : '')
    const attachments = images.map(({ mime, path }) => ({ mime, path }))
    const submission = newInputId()
    host.transcript.user({ attachments: userImages(images), text: display?.trim() || prompt.text })
    // Its bubble is up: the gateway's queued → started for it owes none.
    host.queue.server.shown(submission)
    const row = host.activity.startBusy('Working…')
    host.changed()
    // The shared gateway admits a prompt by its submission id (a retry with the same id is one turn).
    rpc(host.gw, 'prompt.submit', {
      session_id: sid,
      submission_id: submission,
      text,
      ...(queued ? { queued } : {}),
      ...(attachments.length ? { attachments } : {})
    }).catch((error: Error) => {
      // Back to the composer, not re-sent: a timeout may come after the gateway admitted it. Once
      // its turn started (message.start took the row), the row is the turn's and stays.
      host.activity.endBusy(row)

      if (ticket.signal.aborted || !ticket.isCurrent()) {
        return host.queue.recover(ticket, prompt)
      }

      host.transcript.notice(`Not sent: ${error.message}. Your message is back in the composer.`, 'error')
      host.restore(prompt)
      host.queue.drain()
      host.changed()
    })
  }
}

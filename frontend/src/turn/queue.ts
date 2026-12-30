// The prompts waiting behind the turn, as one store: those this pane holds (no session yet, or a
// switch in flight) and this pane's admissions into the gateway's queue, with the other viewers'
// rows of it. The dock's queued rows, Alt+Up and Edit (back into the composer), Alt+Enter and
// Steer (into the running turn) and the drain once the session is idle all act here. App decides when a prompt is held or admitted.

import { type LiveSessionId, newInputId } from '../core/ids.js'
import { errorText } from '../core/errors.js'
import type { Image } from '../draft/attachments.js'
import type { NoticeEntry } from '../model.js'
import { internalNotice } from '../transcript/messages.js'
import type { SessionTicket } from '../session/state.js'
import { admissionOf, type Requester, rpc } from '../wire/rpc.js'

import { steerTurn } from './control.js'
import { IMAGE_ONLY_PROMPT, type Prompt, shownText, userText } from './prompt.js'
import { type BusyMode, type OwnAdmission, ServerQueue, type ServerQueued } from './serverQueue.js'

/** A prompt this pane admitted into the shared gateway's queue: as entered (for Edit), and the text sent. */
export interface Admitted {
  prompt: Prompt
  sent: string
}

/** One of this pane's rows in the shared gateway's queue that the gateway named: it can be withdrawn. */
type Mine = Extract<ServerQueued<Admitted>, { kind: 'mine' }>

/**
 * A prompt held here until it can go. Each is made once, so it is its own id. `mode`: how it goes if
 * a turn runs, for one entered for the shown session; without it, a turn of its own in the session
 * adopted next.
 */
export interface Held {
  readonly prompt: Prompt
  readonly mode?: BusyMode | undefined
}

/**
 * A prompt waiting behind the turn (t3code's queued row). `local`: held by this pane; `mine`: this
 * pane's row in the shared gateway's queue. Both have Edit, and Steer while `steer` says so.
 * `sending`: this pane's row still on its way to the gateway; `foreign`: another window's row
 * (`elsewhere`: queued there or before a reconnect; `unknown`: its turn's outcome is unknown).
 * The last two are shown, not acted on, except that an `unknown` row offers Discard. `why`: why a row that cannot steer waits, shown on it (a
 * prompt with images, Hermes' own follow-up turn); a row that can steer says nothing.
 */
export type QueuedRow =
  | { kind: 'local'; text: string; steer: boolean; why?: string | undefined }
  | { kind: 'mine'; text: string; steer: boolean; why?: string | undefined }
  | { kind: 'sending'; text: string; why?: string | undefined }
  | { kind: 'foreign'; text: string; note: 'elsewhere' | 'unknown'; why?: string | undefined }

/** Why a prompt with images waits: a steer (and a redirect) carries text only (session.steer). */
export const IMAGES_WAIT = 'has images: waits for this turn'

/** What the prompt queue reaches of the app. */
export interface QueueHost {
  readonly gw: Requester
  readonly transcript: {
    notice(text: string, tone?: NoticeEntry['tone']): void
    steer(text: string): void
  }
  /** A ticket for the shown session (its runtime id is null before the first one). */
  ticket(): SessionTicket
  /** A turn runs (Steer is offered, and acts). */
  busy(): boolean
  /** Whether `held` may go now. */
  canDrain(held: Held): boolean
  /** Whether `held` goes into the turn that runs. */
  joins(held: Held): boolean
  /** Asks for a render. */
  changed(): void
  /** Puts a prompt that did not go back into the composer. */
  restore(prompt: Prompt): void
  /** Sends a held prompt now; settles once it is out (its `{!cmd}`s run) and the next may go. */
  send(held: Held): Promise<void>
}

/** The prompts waiting behind the turn: held here, then the shared gateway's queue. */
export class PromptQueue {
  /** Prompts held here until they can go: no session yet, a switch in flight, a model pick, or one before them. */
  #held: Held[] = []
  /** A held prompt on its way out: the next one waits for it, but one for the turn it left behind (`turn`) does not. */
  #sending: { readonly turn: boolean } | undefined
  /** The shared gateway's queue for this session: its FIFO, this pane's admissions, the bubbles they owe. */
  readonly server = new ServerQueue<Admitted>()
  readonly #host: QueueHost

  constructor(host: QueueHost) {
    this.#host = host
  }

  /** The held prompts, oldest first. */
  get held(): readonly Prompt[] {
    return this.#held.map(h => h.prompt)
  }

  /** Whether prompts entered for the shown session have not gone yet. */
  get unsent(): boolean {
    return this.#sending !== undefined || this.#held.some(h => h.mode)
  }

  /** Holds `prompt` behind the others, to go as `mode` says (Held). */
  hold(prompt: Prompt, mode?: BusyMode) {
    this.#held.push({ mode, prompt })
  }

  /**
   * Puts the prompts entered for the shown session back in the composer, before any newer draft:
   * their model pick failed, or that session is gone. Those for the session adopted next stay.
   */
  giveBack() {
    const back = this.#held.filter(h => h.mode)
    this.#held = this.#held.filter(h => !h.mode)

    // Each goes ahead of what is there, so the oldest goes last.
    for (const { prompt } of back.toReversed()) {
      this.#host.restore(prompt)
    }

    if (back.length) {
      this.#host.transcript.notice('Not sent. Your message is back in the composer.', 'warning')
    }
  }

  /**
   * Holds `prompt` ahead of the others: a send that found a switch in flight, or one a turn
   * overtook while its `{!cmd}`s ran.
   */
  holdFirst(prompt: Prompt) {
    this.#held.unshift({ prompt })
  }

  /**
   * The startup image goes to the startup query at the queue's head, into its images in place;
   * false when nothing is held.
   */
  attachToHead(image: Image): boolean {
    const head = this.#held[0]?.prompt
    head?.images.push(image)

    return Boolean(head)
  }

  /** Prompts waiting behind the turn: this pane's own queue, then the shared gateway's. */
  count(): number {
    return this.#held.length + this.server.queued().length
  }

  /** The dock's queued rows, in count()'s order, with what each one's Edit and Steer can do. */
  rows(): QueuedRow[] {
    const busy = this.#host.busy()
    const own = (images: number) => ({ steer: busy && !images, why: busy && images ? IMAGES_WAIT : undefined })

    return [
      ...this.#held.map(({ mode, prompt: p }): QueuedRow => ({
        kind: 'local',
        ...(mode ? { steer: false, why: this.#sending ? 'waits for the message before it' : 'waits for the model switch' } : own(p.images.length)),
        text: userText(shownText(p), p.images)
      })),
      ...this.server.queued().map((q): QueuedRow => {
        switch (q.kind) {
          case 'theirs': {
            // Hermes' own row (a delegation's or a process's completion) is a whole turn of its own:
            // the gateway never steers it into the running one.
            const notice = internalNotice(q.text)
            const why = notice ? (busy ? 'Hermes picks it up after this turn' : 'Hermes picks it up next') : undefined

            return { kind: 'foreign', note: q.row.status === 'unknown' ? 'unknown' : 'elsewhere', text: notice ?? q.text, why }
          }

          // Withdrawing it needs the gateway's id for it: until prompt.submit answers it is on its way.
          case 'sending':
            return { kind: 'sending', text: q.text }

          case 'mine':
            return { kind: 'mine', ...own(q.own.item.prompt.images.length), text: q.text }
        }
      })
    ]
  }

  /**
   * Admits `prompt` into session `sid`'s FIFO now (Ink's busy-time admission): crash-durable, and in
   * every viewer's queue. Its bubble waits until the gateway starts it; a refusal puts it back in
   * the composer. `sent`: its text with the `{!cmd}`s run.
   */
  async admit(sid: LiveSessionId, prompt: Prompt, sent = prompt.text) {
    const host = this.#host
    // Every caller passes the shown session's id: the ticket guards the await below.
    const ticket = host.ticket()
    const own: OwnAdmission<Admitted> = {
      admission: { kind: 'submitting' },
      display: userText(shownText(prompt), prompt.images),
      inputId: newInputId(),
      item: { prompt, sent }
    }
    const attachments = prompt.images.map(({ mime, path }) => ({ mime, path }))
    this.server.admit(own)
    host.changed()

    try {
      const r = await rpc(host.gw, 'prompt.submit', {
        queued: true,
        session_id: sid,
        submission_id: own.inputId,
        text: sent || (attachments.length ? IMAGE_ONLY_PROMPT : ''),
        ...(attachments.length ? { attachments } : {})
      })
      // Only the shared gateway admits into a queue; its receipt names the admission.
      const id = admissionOf(r)

      if (id !== undefined) {
        this.server.admitted(own, id)
      }
    } catch (error) {
      // Back to the composer only while it was still being submitted: one the FIFO listed meanwhile
      // waits there still (a late timeout; its row stays this pane's), one it started runs as its
      // own turn, and one withdrawn left the queue on purpose.
      if (own.admission.kind === 'submitting') {
        this.server.drop(own)

        // With no session shown the gateway went away, and this chat comes back.
        if (ticket.isCurrent() || !host.ticket().sid) {
          host.transcript.notice(`Not queued: ${errorText(error)}. Your message is back in the composer.`, 'error')
          host.restore(prompt)
        }
      }
    }

    host.changed()
  }

  /** Alt+Up / a queued row's Edit: queued prompt `index` (the oldest by default) back into the composer. */
  dequeue(index = 0) {
    const host = this.#host

    if (index < this.#held.length) {
      const [next] = this.#held.splice(index, 1)

      if (next) {
        host.restore(next.prompt)
        host.changed()
      }

      return
    }

    const ticket = host.ticket()
    const { sid } = ticket
    const q = this.#mine(index)

    if (!sid || !q) {
      return
    }

    void this.#withdraw(sid, q).then(out => {
      if (out && ticket.isCurrent()) {
        host.restore(q.own.item.prompt)
      }

      host.changed()
    })
  }

  /** Alt+Enter / a queued row's Steer: injects queued prompt `index` into the running turn instead of waiting for it to end. */
  steer(index: number) {
    const host = this.#host
    const ticket = host.ticket()
    const { sid } = ticket

    if (!host.busy() || !sid) {
      return
    }

    if (index >= this.#held.length) {
      return void this.#steerServerQueued(ticket, sid, index)
    }

    const item = this.#held[index]

    if (!item || item.mode) {
      return
    }

    const { prompt } = item

    // A steer is text only: a prompt with images waits for its own turn.
    if (prompt.images.length) {
      host.transcript.notice('A queued prompt with images cannot steer the turn. It stays queued.', 'warning')

      return host.changed()
    }

    const { text } = prompt
    // The prompts ahead of it: a steer that fails puts it back behind those still held.
    const ahead = this.#held.slice(0, index)
    this.#held.splice(index, 1)
    host.changed()
    void steerTurn(host.gw, sid, text).then(r => {
      if (!ticket.isCurrent()) {
        // The view left the session: the transcript is another's, and so would the drain be.
        if (!r.ok) {
          host.restore(prompt)
          host.transcript.notice('The steer did not land before the session changed. It is back in the composer.', 'warning')
        }

        return host.changed()
      }

      if (r.ok) {
        host.transcript.steer(text)
      } else {
        // Back where it was: after the last prompt that was ahead of it and is still held (the
        // drain or an Edit may have taken some meanwhile), else at the head.
        const at = Math.max(0, ...ahead.map(h => this.#held.indexOf(h) + 1))
        this.#held.splice(at, 0, item)
        host.transcript.notice(
          r.error
            ? `Steer failed: ${r.error}. It stays queued.`
            : 'The turn ended before the steer landed. It will send as the next prompt.',
          'warning'
        )
        this.drain()
      }

      host.changed()
    })
  }

  /**
   * A row's Discard: tells the gateway that the turn at `index`, whose outcome is unknown, will not
   * finish (prompt.resolve_unknown), so the prompts queued behind it run. The gateway's next pending
   * list drops the row; a refusal leaves it and says why.
   */
  discard(index: number) {
    const host = this.#host
    const ticket = host.ticket()
    const { sid } = ticket
    const q = this.server.queued()[index - this.#held.length]

    if (!sid || q?.kind !== 'theirs' || q.row.status !== 'unknown') {
      return
    }

    const { admission_id, execution_generation } = q.row

    if (execution_generation === undefined) {
      return host.transcript.notice('Could not discard the turn: the gateway did not say which run it was.', 'error')
    }

    rpc(host.gw, 'prompt.resolve_unknown', { admission_id, execution_generation, session_id: sid }).catch((error: unknown) => {
      if (ticket.isCurrent()) {
        host.transcript.notice(`Could not discard the turn: ${errorText(error)}`, 'error')
        host.changed()
      }
    })
  }

  /**
   * Sends the held prompts that may go, oldest first, each once the one before it is out. A slow
   * `{!cmd}` in one that waits for the turn's end does not keep a steer from the turn.
   */
  drain() {
    const before = this.#sending
    const next = this.#held.find(h => (before ? before.turn && this.#host.joins(h) : this.#host.canDrain(h)))

    if (!next) {
      return
    }

    this.#held = this.#held.filter(h => h !== next)
    this.#sending ??= { turn: this.#host.busy() }
    void this.#host.send(next).then(() => {
      if (!before) {
        this.#sending = undefined
      }

      this.drain()
    })
  }

  /** The shared gateway's queued row at dock index `index`, if this pane can act on it. */
  #mine(index: number): Mine | undefined {
    const q = this.server.queued()[index - this.#held.length]

    return q?.kind === 'mine' ? q : undefined
  }

  /**
   * Takes this pane's admission out of the gateway's queue (prompt.cancel); true once withdrawn,
   * false when it started meanwhile (it runs as its own turn) or the gateway refused.
   */
  async #withdraw(sid: LiveSessionId, q: Mine): Promise<boolean> {
    // Its `cancelled` completion can come before the reply.
    this.server.withdrawn(q.id)

    try {
      const r = await rpc(this.#host.gw, 'prompt.cancel', { admission_id: q.id, session_id: sid })

      if (r?.status !== 'terminal') {
        return false
      }
    } catch (error) {
      this.#host.transcript.notice(`Could not take the prompt out of the queue: ${errorText(error)}`, 'error')
      this.#host.changed()

      return false
    }

    this.server.withdrew(q.own)

    return true
  }

  /**
   * A Steer on a row in the gateway's queue: withdrawn from it, then steered into the turn; a steer
   * that does not land goes back into the queue, at its end.
   */
  async #steerServerQueued(ticket: SessionTicket, sid: LiveSessionId, index: number) {
    const host = this.#host
    const q = this.#mine(index)

    if (!q) {
      return
    }

    const { prompt, sent } = q.own.item

    if (prompt.images.length) {
      host.transcript.notice('A queued prompt with images cannot steer the turn. It stays queued.', 'warning')

      return host.changed()
    }

    if (!(await this.#withdraw(sid, q)) || !ticket.isCurrent()) {
      return
    }

    const r = await steerTurn(host.gw, sid, sent)

    if (!ticket.isCurrent()) {
      return
    }

    if (r.ok) {
      host.transcript.steer(shownText(prompt))
    } else {
      host.transcript.notice(
        r.error ? `Steer failed: ${r.error}. Queued again, at the end.` : 'The turn ended before the steer landed. Queued again.',
        'warning'
      )
      void this.admit(sid, prompt, sent)
    }

    host.changed()
  }
}

// The prompts waiting behind the turn, as one store: those this pane holds (no session yet, or a
// switch in flight) and this pane's admissions into the gateway's queue, with the other viewers'
// rows of it. The dock's queued rows, Alt+Up and Edit (back into the composer), Alt+Enter and
// Steer (into the running turn) and the drain once the session is idle all act here. App decides when a prompt is held or admitted.

import { type DurableSessionId, type LiveSessionId, newInputId } from '../core/ids.js'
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

/** A prompt held here. Each is made once, so it is its own id. */
type Held =
  /** For the session adopted next. */
  | { readonly kind: 'session'; readonly prompt: Prompt }
  /** Behind its chat's model pick; then it goes as if entered with busy mode `mode`. */
  | { readonly kind: 'model'; readonly prompt: Prompt; readonly mode: BusyMode; readonly ticket: SessionTicket }
  /** For its chat's composer, once the switch in flight says which chat the pane shows. */
  | { readonly kind: 'back'; readonly prompt: Prompt; readonly ticket: SessionTicket }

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

/** Why a prompt behind a model pick waits. */
const MODEL_WAIT = 'waits for the model switch'

/** What the prompt queue reaches of the app. */
export interface QueueHost {
  readonly gw: Requester
  readonly transcript: {
    notice(text: string, tone?: NoticeEntry['tone']): void
    steer(text: string): void
  }
  /** A ticket for the shown session (its runtime id is null before the first one): stale once a switch away from it begins. */
  ticket(): SessionTicket
  /** A turn runs (Steer is offered, and acts). */
  busy(): boolean
  /** The session is adopted and idle: the oldest held prompt may go. */
  canDrain(): boolean
  /** Asks for a render. */
  changed(): void
  /** Puts a prompt that did not go back into the composer. */
  restore(prompt: Prompt): void
  /** Sends a drained prompt now (the gateway must queue it, never steer with it). */
  send(prompt: Prompt): void
  /** `prompt` with its `{!cmd}`s run; undefined when one failed (the host put it back in the composer). */
  expanded(sid: LiveSessionId, prompt: Prompt): Promise<{ images: Image[]; text: string } | undefined>
}

/** The prompts waiting behind the turn: held here, then the shared gateway's queue. */
export class PromptQueue {
  /** Prompts held here until they can go: no session yet, a switch in flight, or a model pick. */
  #held: Held[] = []
  /** Prompts that did not go, by the chat they were for: its composer gets them when the pane shows it again. */
  readonly #unsent = new Map<DurableSessionId, Prompt[]>()
  /** The shared gateway's queue for this session: its FIFO, this pane's admissions, the bubbles they owe. */
  readonly server = new ServerQueue<Admitted>()
  readonly #host: QueueHost

  constructor(host: QueueHost) {
    this.#host = host
  }

  /**
   * Gives `prompts` (oldest first), which did not go, back to the composer of the chat they were
   * for: now if the pane shows it, else once it does. A chat that ended with its gateway before it
   * had a stored id cannot be opened again: the composer takes them now.
   */
  recover(ticket: SessionTicket, ...prompts: Prompt[]) {
    const host = this.#host

    if (!ticket.isCurrent() && !ticket.signal.aborted) {
      this.#held.push(...prompts.map((prompt): Held => ({ kind: 'back', prompt, ticket })))

      return host.changed()
    }

    const now = host.ticket()
    const owner = ticket.stored ?? (now.sid ? ticket.sid : null)

    if (owner && now.sid !== ticket.sid && (!now.sid || now.stored !== owner)) {
      this.#unsent.set(owner, [...(this.#unsent.get(owner) ?? []), ...prompts])
      host.transcript.notice(`Not sent. Reopen ${owner} in this pane to recover your message.`, 'warning')
    } else {
      this.#restore(prompts)
      host.transcript.notice('Not sent. Your message is back in the composer.', 'warning')
    }

    host.changed()
  }

  /** The pane shows chat `owner` now: its prompts that did not go come back. */
  recoverDraft(owner: DurableSessionId) {
    const prompts = this.#unsent.get(owner)

    if (prompts) {
      this.#unsent.delete(owner)
      this.#restore(prompts)
      this.#host.transcript.notice('Unsent input restored to the composer. Check the model before sending.', 'warning')
    }
  }

  /** Puts `prompts` (oldest first) into the composer, before any newer draft. */
  #restore(prompts: readonly Prompt[]) {
    // Restore prepends, so the oldest goes back last.
    for (const prompt of prompts.toReversed()) {
      this.#host.restore(prompt)
    }
  }

  /** Recovers the held prompts that will not go: their pick did not apply, or the pane left their chat. */
  #giveBack() {
    const back = new Map<SessionTicket['sid'], { ticket: SessionTicket; prompts: Prompt[] }>()
    this.#held = this.#held.filter(h => {
      if (h.kind === 'session' || (h.kind === 'model' && !h.ticket.signal.aborted)) {
        return true
      }

      const chat = back.get(h.ticket.sid) ?? { prompts: [], ticket: h.ticket }
      chat.prompts.push(h.prompt)
      back.set(h.ticket.sid, chat)

      return false
    })

    for (const { prompts, ticket } of back.values()) {
      this.recover(ticket, ...prompts)
    }
  }

  /** The held prompts, oldest first. */
  get held(): readonly Prompt[] {
    return this.#held.map(h => h.prompt)
  }

  /** Holds `prompt` behind the others, for the session adopted next. */
  hold(prompt: Prompt) {
    this.#held.push({ kind: 'session', prompt })
  }

  /**
   * Holds `prompt` ahead of the others: a send that found a switch in flight, or one a turn
   * overtook while its `{!cmd}`s ran.
   */
  holdFirst(prompt: Prompt) {
    this.#held.unshift({ kind: 'session', prompt })
  }

  /** Holds `prompt` behind the model pick of `ticket`'s chat; `first`: ahead of those waiting already. */
  holdForModel(ticket: SessionTicket, prompt: Prompt, mode: BusyMode, { first = false }: { first?: boolean } = {}) {
    const held: Held = { kind: 'model', mode, prompt, ticket }

    if (first) {
      this.#held.unshift(held)
    } else {
      this.#held.push(held)
    }

    this.#host.changed()
  }

  /** Whether prompts wait behind a model pick, or behind the turn the first of them starts. */
  get behindModel(): boolean {
    return this.#held.some(h => h.kind === 'model')
  }

  /** Takes the oldest held prompt when it waits behind a model pick. */
  takeBehindModel(): { prompt: Prompt; mode: BusyMode } | undefined {
    const next = this.#held[0]

    if (next?.kind !== 'model') {
      return undefined
    }

    this.#held.shift()

    return next
  }

  /** The model pick did not apply: the prompts behind it go back to their chat's composer. */
  modelRefused() {
    this.#held = this.#held.map(h => (h.kind === 'model' ? { kind: 'back', prompt: h.prompt, ticket: h.ticket } : h))
    this.#giveBack()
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
      ...this.#held.map(({ kind, prompt: p }): QueuedRow => {
        const { steer, why } = own(p.images.length)

        return { kind: 'local', steer, text: userText(shownText(p), p.images), why: why ?? (kind === 'model' ? MODEL_WAIT : undefined) }
      }),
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
   * the composer. `sent`: what to send instead of expanding the prompt again (a re-queued steer).
   */
  async admit(sid: LiveSessionId, prompt: Prompt, sent?: string) {
    const host = this.#host
    // Every caller passes the shown session's id: the ticket guards the awaits below.
    const ticket = host.ticket()
    const ready = sent === undefined ? await host.expanded(sid, prompt) : { images: prompt.images, text: sent }

    if (!ready) {
      return
    }

    if (ticket.signal.aborted || !ticket.isCurrent()) {
      return this.recover(ticket, prompt)
    }

    const own: OwnAdmission<Admitted> = {
      admission: { kind: 'submitting' },
      display: userText(shownText(prompt), prompt.images),
      inputId: newInputId(),
      item: { prompt, sent: ready.text }
    }
    const attachments = ready.images.map(({ mime, path }) => ({ mime, path }))
    this.server.admit(own)
    host.changed()

    try {
      const r = await rpc(host.gw, 'prompt.submit', {
        queued: true,
        session_id: sid,
        submission_id: own.inputId,
        text: ready.text || (attachments.length ? IMAGE_ONLY_PROMPT : ''),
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

        if (ticket.signal.aborted || !ticket.isCurrent()) {
          return this.recover(ticket, prompt)
        }

        host.transcript.notice(`Not queued: ${errorText(error)}. Your message is back in the composer.`, 'error')
        host.restore(prompt)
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
      } else if (out) {
        this.recover(ticket, q.own.item.prompt)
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

    if (!item) {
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
        if (!r.ok && item.kind !== 'session') {
          this.recover(ticket, prompt)
        } else if (!r.ok) {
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

  /** Sends the oldest held prompt once the session is adopted and idle (no turn, switch, model pick or startup image pending); true when one went. */
  drain(): boolean {
    this.#giveBack()
    const next = this.#host.canDrain() ? this.#held.shift() : undefined

    if (next) {
      this.#host.send(next.prompt)
    }

    return next !== undefined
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

    if (!(await this.#withdraw(sid, q))) {
      return
    }

    if (!ticket.isCurrent()) {
      return this.recover(ticket, prompt)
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

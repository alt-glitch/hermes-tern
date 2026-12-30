// The prompt sheets on the overlay stack: one per question the gateway asks (an approval, a
// clarify card, a password or secret), keyed `prompt:<request id>`. The gateway withdraws them by
// request id (request.cancel), by shared prompt id (approval.settled, clarify.settled), or by the
// approval queue's own ids (approval.cancelled), and a switch to another session drops them all.
// A lost connection keeps them, with what the user chose: the reattach either sends a request
// again, which its sheet then answers, or no longer has it, which closes the sheet and says so.
// The key is built here, once, and only here is a key read back.

import { type OverlayKey, overlayKey } from '../core/ids.js'
import type { Overlay, OverlayHost } from '../overlays/overlay.js'
import type { Waiting } from '../session/programStatus.js'

import type { PromptSheet } from './ask.js'
import { closingNotice, expired } from './closing.js'
import type { PromptRequest } from './parse.js'

const PREFIX = 'prompt:'

/** The overlay key of the sheet that answers request `id`. */
export const promptKey = (id: string): OverlayKey => overlayKey(`${PREFIX}${id}`)

/** What `prompt` waits on, as Tern's inbox and notification word it: an approval, a question, or a value to type. */
export function waitingFor(prompt: PromptRequest): Waiting {
  switch (prompt.kind) {
    case 'approval':
      return { kind: 'permission', msg: `Approve: ${prompt.command || prompt.description}` }
    case 'clarify': {
      const open = prompt.questions.find(q => !(q.qid in prompt.answers)) ?? prompt.questions[0]

      return { kind: 'question', msg: open?.question ?? '' }
    }
    case 'masked':
      return { kind: 'auth', msg: prompt.prompt || (prompt.method === 'sudo' ? 'Password for sudo' : prompt.manager || prompt.site || 'A value to type') }
  }
}

/** What the prompt sheets reach of the app: its overlay stack. */
export type SheetsHost = Pick<OverlayHost, 'close' | 'open'> & {
  /** The open overlays, bottom first. */
  readonly overlays: readonly Overlay[]
}

/** An open sheet and the question it asks. */
export interface OpenPrompt {
  readonly sheet: PromptSheet
  readonly prompt: PromptRequest
}

/** The open prompt sheets, by overlay key. */
export class PromptSheets {
  readonly #host: SheetsHost
  readonly #open = new Map<string, OpenPrompt>()
  /** The keys of sheets closed on a write alone: one asked again lost its answer. */
  readonly #written = new Set<string>()

  constructor(host: SheetsHost) {
    this.#host = host
  }

  /**
   * Opens `sheet` for `prompt`. A request the gateway sends again keeps the sheet it has, with what
   * the user chose in it, and that sheet answers it from now on.
   */
  open(sheet: PromptSheet, prompt: PromptRequest) {
    const shown = this.#open.get(sheet.key)

    if (shown) {
      shown.sheet.answer.rejoin(prompt.req)

      return
    }

    this.#host.open(sheet)
    this.#open.set(sheet.key, { prompt, sheet })

    if (this.#written.delete(sheet.key)) {
      sheet.answer.lost()
    }
  }

  /** `overlay` left the stack (the app's close). */
  closed(overlay: Overlay) {
    if (this.#open.get(overlay.key)?.sheet.answer.written) {
      this.#written.add(overlay.key)
    }

    this.#open.delete(overlay.key)
  }

  /** What the newest open question sheet waits on (the pane's run status reports it); undefined with none open. */
  waiting(): Waiting | undefined {
    const top = this.#host.overlays.findLast(o => this.#open.has(o.key))
    const open = top && this.#open.get(top.key)

    return open && waitingFor(open.prompt)
  }

  /** The connection is gone: the sheets stay as they are and take no answer until it is back. */
  disconnect() {
    for (const { sheet } of this.#open.values()) {
      sheet.answer.disconnect()
    }
  }

  /**
   * Closes the sheet for request `id`: request.cancel's, or a shared prompt's `sharedPromptId`
   * (approval.settled, clarify.settled). Returns what was open; undefined when none was.
   */
  drop(id: string | undefined): OpenPrompt | undefined {
    const key = promptKey(String(id))

    return this.#drop(k => k === key)[0]
  }

  /**
   * After a reattach: closes the sheets whose request the gateway no longer holds (`waiting` are
   * the ids it does), and returns a line for each saying how it ended.
   */
  keepOnly(waiting: ReadonlySet<string>): string[] {
    const keys = new Set<string>([...waiting].map(promptKey))

    return this.#drop(k => !keys.has(k)).flatMap(({ prompt, sheet: { answer } }) =>
      // An answer still on its way says how it went itself.
      answer.sending ? [] : [closingNotice(prompt, answer.unconfirmed ? 'unconfirmed' : expired(prompt) ? 'expired' : 'missed')]
    )
  }

  /** Closes the approvals whose queue ids `requestIds` names (approval.cancelled), and returns them. */
  dropByApproval(requestIds: readonly string[] | undefined): OpenPrompt[] {
    return this.#drop((_, { prompt }) => prompt.kind === 'approval' && prompt.requestId !== undefined && (requestIds?.includes(prompt.requestId) ?? false))
  }

  /** Closes every prompt sheet: they are another session's. */
  dropAll() {
    this.#drop(() => true)
  }

  /** Closes the prompt sheets `picked` names, and returns them; other overlays stay. */
  #drop(picked: (key: string, open: OpenPrompt) => boolean): OpenPrompt[] {
    const dropped = [...this.#open].flatMap(([key, open]) => (picked(key, open) ? [open] : []))

    for (const { sheet } of dropped) {
      this.#host.close(sheet)
    }

    return dropped
  }
}

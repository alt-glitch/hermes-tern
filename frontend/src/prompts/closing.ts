// What the transcript says when a question sheet closes with no answer from this pane: another
// screen answered it, it ran out of time, its turn was stopped, or it went while the pane was
// disconnected. The gateway's settled events carry no reason, so the handlers read it from the
// prompt's own deadline and from the call that asked (gateway/handlers/prompts.ts).

import type { PromptRequest } from './parse.js'

/** How a question ended without this pane's answer. */
export type Ending =
  | 'answered'
  /** Another screen ended it, by an answer or by stopping the turn: the gateway does not say which. */
  | 'elsewhere'
  | 'expired'
  | 'withdrawn'
  /** It was gone after a reconnect; this pane had not answered. */
  | 'missed'
  /** It was gone after a reconnect that cut this pane's own answer off from its reply. */
  | 'unconfirmed'

/** Whether `prompt` ran out of time by now; the slack covers the event's own travel. */
export const expired = (prompt: PromptRequest, slackMs = 250): boolean =>
  prompt.kind !== 'masked' && prompt.expiresAt !== undefined && Date.now() >= prompt.expiresAt - slackMs

/** What a line calls `prompt`, and what an approval nobody gave means for what it asked about. */
function namesOf(prompt: PromptRequest): { noun: string; undone: string } {
  switch (prompt.kind) {
    case 'approval':
      return { noun: 'approval', undone: prompt.jobs.length ? ' No job was saved.' : ' The command was not run.' }
    case 'clarify':
      return { noun: 'question', undone: '' }
    case 'masked':
      return { noun: 'request for a value', undone: '' }
  }
}

/** The transcript line for `prompt` ending as `ending`. */
export function closingNotice(prompt: PromptRequest, ending: Ending): string {
  const { noun, undone } = namesOf(prompt)
  const Noun = `${noun.charAt(0).toUpperCase()}${noun.slice(1)}`

  switch (ending) {
    case 'answered':
      return `${Noun} answered on another screen.`
    case 'elsewhere':
      // A schedule card also goes when a message sent from elsewhere passes it by.
      return `${Noun} answered or ${prompt.kind === 'approval' && prompt.jobs.length ? 'dismissed' : 'stopped'} on another screen.`
    case 'expired':
      return `${Noun} timed out before anyone answered.${undone}`
    case 'withdrawn':
      return `${Noun} closed before anyone answered, because its turn was stopped.${undone}`
    case 'missed':
      return `The ${noun} closed while this pane was disconnected: another screen answered it, or it ended.`
    case 'unconfirmed':
      return `The connection dropped before Hermes confirmed your answer, and the ${noun} is closed now: your answer arrived, or another screen answered first.`
  }
}

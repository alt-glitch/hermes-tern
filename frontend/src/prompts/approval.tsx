// The approval sheet: a dangerous command waits on the user's decision, rendered with Tern's native
// `tool` approval panel (`status="ask"` with `confirm="scopes"` when session scope is offered, else
// `confirm="card"`). Keyboard shortcuts (Enter/y/s/a/n/Esc/Ctrl+C and ↑/↓ for scopes) work alongside clicks.

import type { ApprovalChoice, ApprovalResult } from '@hermes/shared/gateway-events'
import type { ActionEvent, ToolAsk } from '@stencil-hq/tern'

import type { Overlay, OverlayHost } from '../overlays/overlay.js'

import { answerWith, isCtrlC, moved, type Sending, sendingLine } from './ask.js'
import type { ApprovalPrompt } from './parse.js'
import { promptKey } from './sheets.js'

const ALLOW_SCOPES = [
  { id: 'once', label: 'Only this time', typed: 'y' },
  { id: 'session', label: 'For this session', typed: 's' },
  { id: 'always', label: 'Always allow', typed: 'a' }
] as const satisfies readonly { id: Exclude<ApprovalChoice, 'deny'>; label: string; typed: string }[]

/**
 * How long typing must have stopped before a key can answer or move the scope. A sheet that opens
 * while the user types a message takes the rest of its keys, and `a` among them would allow for good.
 */
export const TYPING_PAUSE_MS = 500

function isApprovalChoice(value: unknown, offered: readonly ApprovalChoice[]): value is ApprovalChoice {
  return typeof value === 'string' && offered.some(c => c === value)
}

export function approvalOverlay(host: OverlayHost, prompt: ApprovalPrompt): Overlay {
  const { command, description, req, smartDenied } = prompt
  const scopes = ALLOW_SCOPES.filter(s => prompt.choices.includes(s.id))
  const useScopes = prompt.choices.includes('session') && scopes.length > 1
  const hasAlways = prompt.choices.includes('always')
  const key = promptKey(req.id)
  const sending: Sending = { busy: false, error: '' }
  let selected = 0
  /** When the sheet came on top, or the last key since that belongs to a message being typed. */
  let typedAt = Date.now()

  const answer = (choice: ApprovalChoice) => answerWith(host, overlay, req, sending, { choice } satisfies ApprovalResult)
  // After a refused answer, Esc closes the sheet unanswered: a retry may never land (a stale turn).
  const decline = () => (sending.error ? host.close(overlay) : answer('deny'))

  const currentScope = (): ApprovalChoice => scopes[selected]?.id ?? (prompt.choices.includes('once') ? 'once' : 'deny')

  const onAction = {
    allow: (ev: ActionEvent) => answer(isApprovalChoice(ev.value, prompt.choices) ? ev.value : currentScope()),
    ...(hasAlways ? { always: () => answer('always') } : {}),
    deny: () => decline()
  }

  const askText = () => {
    const prefix = smartDenied ? 'Safety check advised against it' : ''

    if (prefix && description) {
      return `${prefix} · ${description}`
    }

    return prefix || description || 'Allow this command?'
  }

  const buildAsk = (): ToolAsk =>
    useScopes
      ? {
          allow: 'Allow',
          deny: 'Deny',
          scope: currentScope(),
          scopes: scopes.map(s => ({ id: s.id, label: s.label })),
          text: askText()
        }
      : {
          allow: 'Allow once',
          always: hasAlways ? 'Always allow' : false,
          deny: 'Deny',
          text: askText()
        }

  const overlay: Overlay = {
    key,
    modal: true,
    cancel: decline,
    node: () => (
      <overlay anchor="bottom" key={key} modal role="omp.overlay.ask" size="md">
        <col gap="sm" key="body">
          {command ? <code key="command" lang="bash" max={{ h: '12lines' }} text={command} wrap /> : null}
          <tool
            ask={buildAsk()}
            confirm={useScopes ? 'scopes' : 'card'}
            frame="inline"
            key="approval"
            name="bash"
            onAction={onAction}
            status="ask"
            targetKind="command"
            title="Run"
          />
          {sendingLine(sending)}
        </col>
      </overlay>
    ),
    onReveal: () => {
      typedAt = Date.now()
    },
    onKey: k => {
      if (isCtrlC(k) || k.name === 'escape') {
        decline()

        return true
      }

      const typing = Date.now() - typedAt < TYPING_PAUSE_MS
      const next = !typing && useScopes ? moved(k, selected, scopes.length) : undefined
      const plain = !typing && !k.ctrl && !k.meta && !k.alt
      const typed = plain ? (k.name === 'n' ? 'deny' : scopes.find(s => s.typed === k.name)?.id) : undefined

      if (next !== undefined) {
        selected = next
        host.changed()
      } else if (typed) {
        answer(typed)
      } else if (k.name !== 'enter') {
        // Part of a message. Enter leaves the clock alone, so pressing it again works.
        typedAt = Date.now()
      } else if (!typing) {
        answer(currentScope())
      }

      return true
    }
  }

  return overlay
}

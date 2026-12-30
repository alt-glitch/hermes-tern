// The approval sheet: a dangerous command, or jobs to schedule, wait on the user's decision, rendered
// with Tern's native `tool` approval panel (`status="ask"` with `confirm="scopes"` when session scope
// is offered, else `confirm="card"`). Keyboard shortcuts (Enter/y/s/a/n/Esc/Ctrl+C and ↑/↓ for scopes)
// work alongside clicks. A card for several jobs lists them above the panel, all picked at first;
// ↑/↓ then walk the jobs and the scopes, and an allow names the jobs still picked.

import type { ApprovalChoice, ApprovalResult } from '@hermes/shared/gateway-events'
import type { ActionEvent, ToolAsk } from '@stencil-hq/tern'

import type { OverlayHost } from '../overlays/overlay.js'
import { actionsRow } from '../view/ui/button.js'

import { Answering, isCtrlC, keysLine, moved, optionList, type PromptSheet } from './ask.js'
import type { ApprovalJob, ApprovalPrompt } from './parse.js'
import { promptKey } from './sheets.js'

/** What the sheet answers: a choice, and for a card of jobs the ones an allow keeps (their `index`). */
type ApprovalAnswer = ApprovalResult & { include?: number[] }

interface Scope {
  id: Exclude<ApprovalChoice, 'deny'>
  label: string
  typed: string
}

const COMMAND_SCOPES: readonly Scope[] = [
  { id: 'once', label: 'Only this time', typed: 'y' },
  { id: 'session', label: 'For this session', typed: 's' },
  { id: 'always', label: 'Always allow', typed: 'a' }
]

/** On a card of jobs, the wider scopes also cover jobs proposed later. */
const JOB_SCOPES: readonly Scope[] = [
  { id: 'once', label: 'Only these jobs', typed: 'y' },
  { id: 'session', label: 'These, and new jobs in this session', typed: 's' },
  { id: 'always', label: 'These, and always allow new jobs', typed: 'a' }
]

/**
 * How long typing must have stopped before a key can answer or move the scope. A sheet that opens
 * while the user types a message takes the rest of its keys, and `a` among them would allow for good.
 */
export const TYPING_PAUSE_MS = 500

function isApprovalChoice(value: unknown, offered: readonly ApprovalChoice[]): value is ApprovalChoice {
  return typeof value === 'string' && offered.some(c => c === value)
}

/** `job`'s summary without the name it opens with: the row already shows the name. */
function jobDetail({ name, summary }: ApprovalJob): string {
  const named = `"${name}" `

  return summary.startsWith(named) ? summary.slice(named.length) : summary
}

/** The description of a card of jobs without the lines its rows show. */
const besideJobs = (description: string, jobs: readonly ApprovalJob[]) =>
  description
    .split('\n')
    .filter(line => !jobs.some(job => job.summary && line === `${job.index}. ${job.summary}`))
    .join('\n')

export function approvalOverlay(host: OverlayHost, prompt: ApprovalPrompt): PromptSheet {
  const { command, description, jobs, req, smartDenied } = prompt
  const scopes = (jobs.length ? JOB_SCOPES : COMMAND_SCOPES).filter(s => prompt.choices.includes(s.id))
  const useScopes = prompt.choices.includes('session') && scopes.length > 1
  const hasAlways = prompt.choices.includes('always')
  const key = promptKey(req.id)
  const answer = new Answering(req, host, () => host.close(overlay))
  const picked = new Set(jobs.map(job => job.index))
  /** The scope an allow gives; only the radios move it, so a card's Allow once never widens. */
  let selected = 0
  /** When the sheet came on top, or the last key since that belongs to a message being typed. */
  let typedAt = Date.now()
  /** The last answer given. Should it fail, Enter gives it again, so a Deny never turns into an allow. */
  let last: ApprovalChoice | undefined
  /** The row ↑/↓ stand on: a job, or past them a scope. */
  let row = useScopes ? jobs.length : 0

  const labelOf = (choice: ApprovalChoice) => scopes.find(s => s.id === choice)?.label ?? 'Deny'

  const decide = (choice: ApprovalChoice) => {
    if (answer.busy) {
      // Nothing goes out now, so it must not become what Enter sends once the answer on its way fails.
      return
    }

    const scope = scopes.findIndex(s => s.id === choice)

    if (scope >= 0) {
      if (jobs.length && !picked.size) {
        // The panel says to pick one: an allow of no job would be a refusal in disguise.
        return
      }

      if (useScopes) {
        selected = scope
      }
    }

    last = choice
    const include = scope >= 0 && jobs.length ? { include: jobs.flatMap(job => (picked.has(job.index) ? [job.index] : [])) } : {}

    answer.give({ choice, ...include } satisfies ApprovalAnswer, labelOf(choice))
  }

  // After a refused answer, Esc closes the sheet unanswered: a retry may never land (a stale turn).
  const decline = () => (answer.stuck ? host.close(overlay) : decide('deny'))

  const currentScope = (): ApprovalChoice => scopes[selected]?.id ?? 'deny'

  const toggle = (i: number) => {
    const job = jobs[i]

    if (job) {
      row = i

      if (!picked.delete(job.index)) {
        picked.add(job.index)
      }

      host.changed()
    }
  }

  const onAction = {
    allow: (ev: ActionEvent) => decide(isApprovalChoice(ev.value, prompt.choices) ? ev.value : currentScope()),
    ...(hasAlways ? { always: () => decide('always') } : {}),
    deny: () => decide('deny')
  }

  const askText = () => {
    if (jobs.length) {
      return picked.size ? `${picked.size} of ${jobs.length} jobs picked` : 'No job picked: pick at least one to allow, or deny.'
    }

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
          allow: jobs.length ? 'Allow' : 'Allow once',
          always: hasAlways ? 'Always allow' : false,
          deny: 'Deny',
          text: askText()
        }

  const jobRows = (id: string) =>
    optionList(
      'jobs',
      `${id}.body.jobs`,
      jobs.map((job, i) => ({
        checked: picked.has(job.index),
        detail: jobDetail(job),
        id: `job:${job.index}`,
        ...(i < 9 ? { key: String(i + 1) } : {}),
        label: job.name || `Job ${job.index}`,
        role: 'omp.ask.check'
      })),
      row,
      i => {
        row = i
        host.changed()
      },
      toggle
    )

  const overlay: PromptSheet = {
    answer,
    key,
    modal: true,
    cancel: decline,
    node: id => (
      <overlay anchor="bottom" key={key} modal role="omp.overlay.ask" size="md">
        <col gap="sm" key="body">
          {jobs.length ? (
            <text key="about" text={besideJobs(description, jobs)} wrap="word" />
          ) : command ? (
            <code key="command" lang="bash" max={{ h: '12lines' }} text={command} wrap />
          ) : null}
          {jobs.length ? jobRows(id) : null}
          {scopes.length ? (
            <tool
              ask={buildAsk()}
              confirm={useScopes ? 'scopes' : 'card'}
              frame="inline"
              key="approval"
              name={jobs.length ? 'cronjob_manage' : 'bash'}
              onAction={onAction}
              status="ask"
              targetKind="command"
              title={jobs.length ? 'Schedule' : 'Run'}
            />
          ) : (
            <text key="deny-only" text={`${description}\n\nThis can only be denied here: hermes tern cannot show everything it would allow.`} wrap="word" />
          )}
          {answer.line(last && `Enter sends “${labelOf(last)}” again`)}
          {scopes.length ? null : actionsRow([{ hint: 'n · escape', key: 'deny', keys: ['escape'], label: 'Deny', onClick: decline }])}
          {jobs.length
            ? keysLine([
                [[['up', 'down']], 'move'],
                [[['space'], [`1–${Math.min(9, jobs.length)}`]], 'pick a job'],
                [[['enter']], 'allow']
              ])
            : null}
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
      const rows = jobs.length + (useScopes ? scopes.length : 0)
      const next = !typing && rows > 1 ? moved(k, row, rows) : undefined
      const plain = !typing && !k.ctrl && !k.meta && !k.alt
      const typed = plain ? (k.name === 'n' ? 'deny' : scopes.find(s => s.typed === k.name)?.id) : undefined
      const job = !plain ? -1 : k.name === 'space' ? row : /^[1-9]$/.test(k.name) ? Number(k.name) - 1 : -1

      if (next !== undefined) {
        row = next
        last = undefined

        if (row >= jobs.length) {
          selected = row - jobs.length
        }

        host.changed()
      } else if (typed) {
        decide(typed)
      } else if (jobs[job]) {
        toggle(job)
      } else if (k.name !== 'enter') {
        // Part of a message. Enter leaves the clock alone, so pressing it again works.
        typedAt = Date.now()
      } else if (!typing) {
        decide((answer.stuck && last) || currentScope())
      }

      return true
    }
  }

  return overlay
}

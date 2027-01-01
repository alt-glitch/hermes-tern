// The dock's queued prompts: one row per prompt waiting behind the turn, oldest first, with the
// Edit and Steer this pane can do on it, and Discard on a turn whose outcome is unknown
// (turn/queue.ts builds the rows).

import type { JSX } from '@stencil-hq/tern'

import { assertNever } from '../core/assert.js'
import { IMAGES_WAIT, type QueuedRow } from '../turn/queue.js'

/**
 * What a queued row's buttons do, by its index: Edit pulls it into the composer; Steer (absent when
 * no turn runs) sends it into the turn; Discard drops a turn whose outcome is unknown.
 */
export interface QueuedActions {
  discard?: ((index: number) => void) | undefined
  edit(index: number): void
  page?: ((start: number) => void) | undefined
  steer?: ((index: number) => void) | undefined
}

/** The queued prompts' column (`omp.queue`); the first row carries the count and the shortcuts. */
export function queuedNode(queued: readonly QueuedRow[], on: QueuedActions, start = 0): JSX.Element {
  // Pin the shortcut target. Page only the tail, keeping original indices for every action.
  const folded = queued.length > 2 && Boolean(on.page)
  const first = folded && start < queued.length ? start : 0
  const pageSize = 3
  const end = Math.min(first + pageSize, queued.length)
  const visible = folded ? Array.from(queued.slice(0, 1).entries()) : Array.from(queued.entries())

  if (first) {
    for (const [offset, row] of queued.slice(first, end).entries()) {
      visible.push([first + offset, row])
    }
  }

  return (
    <col gap="xs" key="queue" role="omp.queue">
      {visible.map(([i, q]) => (
        <row align="center" gap="sm" key={`q${i}`} role="omp.queue.item" title={queuedTitle(q)}>
          <icon key="icon" name={q.kind === 'sending' ? 'clock' : 'corner-down-right'} />
          {/* One text: a row gives each text node an equal share, which left the note floating mid-row. */}
          <text
            grow={1}
            key="text"
            spans={[{ t: q.text.replace(/\s*\r?\n\s*/g, ' ↵ ') }, ...(q.why ? [{ s: 'muted', t: `  ·  ${q.why}` }] : [])]}
            truncate="end"
            wrap="none"
          />
          {i === 0 && queued.length > 1 ? <badge key="count" role="omp.queue.count" text={`${queued.length}`} /> : null}
          {q.kind === 'foreign' && q.note === 'unknown' ? <badge key="note" text="unknown" tone="warning" /> : null}
          {on.steer && editable(q) && q.steer ? (
            <row
              align="center"
              gap="xs"
              key="steer"
              onClick={() => on.steer?.(i)}
              role="omp.queue.steer"
              title={`Steer the running turn with this instead${i === 0 ? '  ⌥↵' : ''}`}
            >
              <icon key="i" name="corner-up-right" />
              {i === 0 ? <kbd key="k" keys={['alt', 'enter']} /> : null}
              <text key="t" text="Steer" />
            </row>
          ) : null}
          {on.discard && q.kind === 'foreign' && q.note === 'unknown' ? (
            <row
              align="center"
              gap="xs"
              key="discard"
              onClick={() => on.discard?.(i)}
              role="omp.queue.discard"
              title="The gateway stopped while this turn ran, so its result is unknown. Discard it so the queued prompts behind it run"
            >
              <text key="t" text="Discard" />
            </row>
          ) : null}
          {editable(q) ? (
            <row
              align="center"
              gap="xs"
              key="edit"
              onClick={() => on.edit(i)}
              role="omp.queue.edit"
              title={`Edit in the composer${i === 0 ? '  ⌥↑' : ''}`}
            >
              {i === 0 ? <kbd key="k" keys={['alt', 'up']} /> : null}
              <text key="t" text="Edit" />
            </row>
          ) : null}
        </row>
      ))}
      {folded ? (
        <row align="center" gap="sm" key="pages" role="hermes.queue.pages">
          <text
            key="toggle"
            onClick={() => on.page?.(first ? 0 : 1)}
            role="hermes.queue.toggle"
            text={first ? '▾ Collapse' : `▸ ${queued.length - 1} more queued`}
            wrap="none"
          />
          {first ? <text key="range" text={`${first + 1}–${end} of ${queued.length}`} wrap="none" /> : null}
          {first > 1 ? <text key="prev" onClick={() => on.page?.(first - pageSize)} role="hermes.queue.prev" text="Previous" /> : null}
          {first && end < queued.length ? <text key="next" onClick={() => on.page?.(end)} role="hermes.queue.next" text="Next" /> : null}
        </row>
      ) : null}
    </col>
  )
}

/** A queued row's hover title: whose it is, and why it cannot be acted on. */
function queuedTitle(q: QueuedRow): string {
  switch (q.kind) {
    case 'local':

    case 'mine':
      return q.why === undefined
        ? 'Queued: sent as the next prompt when this turn ends; Steer sends it into this turn now'
        : q.why === IMAGES_WAIT
          ? 'Queued: a steer carries text only, so a prompt with images waits for this turn to end (Esc Esc stops the turn)'
          : `Queued: ${q.why}`

    case 'sending':
      return 'Queuing…'

    case 'foreign':
      return q.why
        ? 'Hermes goes on with this by itself, as a turn of its own once the running one ends; it cannot steer'
        : q.note === 'elsewhere'
          ? 'Queued by another window (or before a reconnect)'
          : 'Queued behind a turn whose outcome is unknown'

    default:
      return assertNever(q, 'queued row')
  }
}

/** A row this pane can act on: Edit takes it back into the composer, and Steer may send it into the turn. */
function editable(q: QueuedRow): q is Extract<QueuedRow, { steer: boolean }> {
  return q.kind === 'local' || q.kind === 'mine'
}

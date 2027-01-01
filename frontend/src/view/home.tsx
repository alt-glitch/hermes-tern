// The home briefing inside the session's opening card, before the first prompt: the date and a
// greeting, what ran on its own while nobody watched (with Catch me up), what was worked on
// yesterday, the conversations that need the user, want a last look or run now, the one to continue today, the notes, and the recent chats. A layout switch at the
// top picks the whole daily note, only the one thing to do next, or only the greeting (the
// composer under the card asks). A click on a row resumes that conversation in this pane. Notes
// (a message's right-click Save as note, or the draft) stick to the home as paper notes.

import type { JSX, Spans } from '@stencil-hq/tern'

import type { HomeCx } from '../home/cx.js'
import { type AwayRow, type BucketId, durationLabel, type HomeMode, type HomeRow, whenLabel } from '../home/model.js'

/** Rows a section shows folded. */
const FOLDED = 3

const MODES: readonly { id: HomeMode; label: string }[] = [
  { id: 'daily', label: 'Daily note' },
  { id: 'focus', label: 'One thing' },
  { id: 'ask', label: 'Ask first' }
]

const SECTION: Record<BucketId, { label: string; icon: 'activity' | 'bell' | 'eye' }> = {
  attention: { icon: 'bell', label: 'Needs you' },
  review: { icon: 'eye', label: 'Final look' },
  working: { icon: 'activity', label: 'Working' }
}

/** Runs the away card names; the catch-up reads up to a dozen. */
const AWAY_SHOWN = 5

const FOCUS_WHY: Record<BucketId | 'away' | 'continue', string> = {
  attention: 'It asked you something',
  away: 'It worked on its own while you were away',
  continue: 'Pick up where you left off',
  review: 'It finished while you were away',
  working: 'It is working now'
}

/** A row's trailing value: when it was last active, or that a click is opening it. */
function rowValue(cx: HomeCx, id: string, value: string): Spans {
  return [cx.opening === id ? { fx: 'shimmer', s: 'dim mono', t: 'Opening…' } : { s: 'dim mono', t: value }]
}

function rowItem(key: string, row: HomeRow, cx: HomeCx, icon?: 'activity' | 'bell' | 'eye' | 'history' | 'pin'): JSX.Element {
  return (
    <item
      detail={row.place ? [{ s: 'dim', t: row.place }] : []}
      icon={cx.opening === row.id ? 'clock' : (icon ?? (row.running ? 'activity' : 'history'))}
      key={key}
      label={row.title}
      onClick={() => cx.on.open(row.id)}
      role="hermes.home.row"
      title={`Open “${row.title}”`}
      value={rowValue(cx, row.id, whenLabel(row.lastActive, cx.now))}
    />
  )
}

function sectionNode(cx: HomeCx, id: BucketId, rows: readonly HomeRow[]): JSX.Element {
  const { icon, label } = SECTION[id]
  const open = cx.expanded.has(id)
  const shown = open ? rows : rows.slice(0, FOLDED)

  return (
    <col gap="xs" key={`s-${id}`} role="hermes.home.section">
      <row align="center" gap="sm" key="head" role="hermes.home.pill" tone={id === 'attention' ? 'warning' : id === 'review' ? 'accent' : 'info'}>
        <icon key="ic" name={icon} />
        <text key="label" spans={[{ s: 'strong', t: label }, { s: 'dim mono', t: `  ${rows.length}` }]} wrap="none" />
      </row>
      <list key="rows" role="hermes.home.rows">
        {shown.map(r => rowItem(`r-${r.id}`, r, cx))}
      </list>
      {rows.length > FOLDED ? (
        <text
          key="more"
          onClick={() => cx.on.toggle(id)}
          role="hermes.home.more"
          spans={[{ s: 'link', t: open ? 'Show less' : `Show ${rows.length - FOLDED} more` }]}
          wrap="none"
        />
      ) : null}
    </col>
  )
}

/** A run's facts: how long it worked unwatched, and how it stands. */
function awayValue(r: AwayRow): string {
  return r.running ? `running · ${durationLabel(r.worked)}` : `${durationLabel(r.worked)} · ${r.asked ? 'asked you' : 'done'}`
}

/** What worked an hour or more while nobody watched, and the button that catches the user up on it. */
function awayNode(cx: HomeCx): JSX.Element | null {
  const runs = cx.brief.away

  if (!runs.length) {
    return null
  }

  const total = runs.reduce((sum, r) => sum + r.worked, 0)

  return (
    <col gap="xs" key="away" role="hermes.home.away">
      <row align="center" gap="sm" key="head">
        <icon key="ic" name="moon" />
        <col gap="none" grow={1} key="what" min={{ w: 0 }}>
          <text key="label" spans={[{ s: 'strong', t: 'While you were away' }]} wrap="none" />
          <text
            key="sum"
            role="hermes.home.sub"
            spans={[{ s: 'dim', t: `${runs.length} ${runs.length === 1 ? 'run' : 'runs'} worked ${durationLabel(total)} on ${runs.length === 1 ? 'its' : 'their'} own` }]}
            truncate="end"
          />
        </col>
        <button icon="sparkle" key="catch" onClick={() => cx.on.catchUp()} size="sm" text="Catch me up" title="Read these runs and brief me here" variant="primary" />
      </row>
      <list key="rows" role="hermes.home.rows">
        {runs.slice(0, AWAY_SHOWN).map(r => (
          <item
            detail={r.place ? [{ s: 'dim', t: r.place }] : []}
            icon={cx.opening === r.id ? 'clock' : r.asked ? 'bell' : r.running ? 'activity' : 'check'}
            key={`r-${r.id}`}
            label={r.title}
            onClick={() => cx.on.open(r.id)}
            role="hermes.home.row"
            title={`Open “${r.title}”`}
            value={rowValue(cx, r.id, awayValue(r))}
          />
        ))}
      </list>
      {runs.length > AWAY_SHOWN ? (
        <text key="more" role="hermes.home.more" spans={[{ s: 'dim', t: `and ${runs.length - AWAY_SHOWN} more, in the catch-up too` }]} wrap="none" />
      ) : null}
    </col>
  )
}

function caughtUp(cx: HomeCx, key: string): JSX.Element {
  const words = cx.state === 'loading' ? 'Reading your conversations…' : cx.state === 'error' ? 'Could not read your conversations.' : 'You’re all caught up.'

  return (
    <row align="center" gap="sm" key={key} role="hermes.home.empty">
      <icon key="ic" name={cx.state === 'ready' ? 'check' : cx.state === 'error' ? 'warn' : 'clock'} />
      <text key="t" spans={[{ s: 'muted', t: words }]} wrap="word" />
    </row>
  )
}

function focusNode(cx: HomeCx): JSX.Element {
  const f = cx.brief.focus

  // The one thing is the catch-up itself: the card with its button, not one of its runs.
  if (f?.why === 'away') {
    return awayNode(cx) ?? caughtUp(cx, 'none')
  }

  return (
    <col gap="xs" key="s-focus" role="hermes.home.section">
      <text key="head" role="hermes.home.heading" spans={[{ s: 'strong', t: 'One thing' }]} wrap="none" />
      {f ? (
        <col gap="xs" key="one">
          <list key="rows" role="hermes.home.rows">
            {[rowItem(`r-${f.id}`, f, cx, 'pin')]}
          </list>
          <text key="why" role="hermes.home.why" spans={[{ s: 'dim', t: FOCUS_WHY[f.why] }]} wrap="word" />
        </col>
      ) : (
        caughtUp(cx, 'none')
      )}
    </col>
  )
}

function todayNode(cx: HomeCx): JSX.Element {
  const next = cx.brief.next

  return (
    <row align="center" gap="md" key="today" role="hermes.home.today">
      <col gap="none" grow={1} key="what" min={{ w: 0 }}>
        <text key="head" role="hermes.home.heading" spans={[{ s: 'strong', t: 'Today' }]} wrap="none" />
        <text key="title" spans={[{ s: next ? '' : 'muted', t: next ? next.title : 'Start a new conversation below.' }]} truncate="end" />
      </col>
      {next ? (
        <button
          busy={cx.opening === next.id}
          icon="arrow-right"
          key="go"
          onClick={() => cx.on.open(next.id)}
          size="sm"
          text={cx.opening === next.id ? 'Opening…' : 'Continue'}
          variant={cx.brief.away.length ? 'default' : 'primary'}
        />
      ) : null}
    </row>
  )
}

function notesNode(cx: HomeCx): JSX.Element {
  return (
    <col gap="xs" key="notes" role="hermes.home.notes">
      <row align="center" gap="sm" key="head">
        <icon key="ic" name="note" />
        <text grow={1} key="label" spans={[{ s: 'strong', t: 'Notes' }]} wrap="none" />
        <button
          disabled={cx.draft ? false : 'Type a note in the composer first'}
          icon="plus"
          key="add"
          onClick={() => cx.on.saveDraft()}
          size="sm"
          text="Save draft as note"
          variant="quiet"
        />
      </row>
      {cx.notes.length ? (
        <row align="start" gap="sm" key="board" role="hermes.home.stickies" wrap>
          {cx.notes.map(n => (
            <col gap="xs" key={`n-${n.id}`} role="hermes.home.sticky">
              <text key="t" lines={6} spans={[{ t: n.text }]} wrap="word" />
              <row align="center" gap="none" key="foot" role="hermes.home.sticky.foot">
                <text grow={1} key="at" spans={[{ s: 'dim', t: n.at ? whenLabel(n.at, cx.now) : '' }]} wrap="none" />
                <button icon="send" key="use" onClick={() => cx.on.useNote(n.id)} size="sm" title="Put this note in the composer" variant="quiet" />
                <button icon="trash" key="drop" onClick={() => cx.on.dropNote(n.id)} size="sm" title="Delete note" variant="quiet" />
              </row>
            </col>
          ))}
        </row>
      ) : (
        <text key="hint" role="hermes.home.hint" spans={[{ s: 'dim', t: 'Nothing pinned yet. Right-click a message and choose Save as note, or save the draft you are typing.' }]} wrap="word" />
      )}
    </col>
  )
}

function yesterdayNode(cx: HomeCx): JSX.Element | null {
  const rows = cx.brief.yesterday

  if (!rows.length) {
    return null
  }

  const spans: { s?: string; t: string }[] = [{ s: 'muted', t: 'Yesterday, you worked on ' }]
  rows.forEach((r, i) => {
    if (i > 0) {
      spans.push({ s: 'muted', t: ' and ' })
    }

    spans.push({ s: 'strong', t: r.title })
  })
  spans.push({ s: 'muted', t: '.' })

  return <text key="yesterday" onClick={() => rows[0] && cx.on.open(rows[0].id)} role="hermes.home.summary" spans={spans} wrap="word" />
}

/**
 * The home's two parts, under the welcome card's lockup: what goes above the composer (the date,
 * the layout switch, the greeting and yesterday's line) and what goes below it (the sections,
 * today, the notes and the recent chats). Tern seats the composer over the card's slot, its last
 * child; the stylesheet orders the slot between the two parts.
 */
export function homeNodes(cx: HomeCx, version = ''): JSX.Element[] {
  const [above, below] = homeParts(cx, version)

  return [
    <col gap="lg" key="home-above" role="hermes.home.above">
      {above}
    </col>,
    ...(below.length
      ? [
          <col gap="lg" key="home-below" role="hermes.home.below">
            {below}
          </col>
        ]
      : [])
  ]
}

function homeParts(cx: HomeCx, version: string): [JSX.Element[], JSX.Element[]] {
  const date = new Date(cx.now).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', weekday: 'long' })
  const nodes: (JSX.Element | null)[] = [
    <row align="center" gap="md" key="top" role="hermes.home.top">
      <text
        grow={1}
        key="date"
        min={{ w: 0 }}
        role="hermes.home.date"
        spans={[{ s: 'accent', t: '☤ hermes' }, ...(version ? [{ s: 'dim mono', t: ` ${version}` }] : []), { s: 'dim', t: `  ·  ${date}` }]}
        truncate="end"
      />
      <tabs active={cx.mode} items={MODES} key="mode" onSelect={ev => cx.on.setMode(MODES.find(m => m.id === ev.item)?.id ?? cx.mode)} role="hermes.home.mode" variant="segmented" />
    </row>,
    <col gap="none" key="hello" role="hermes.home.hello">
      <text key="l1" spans={[{ s: 'strong', t: 'Hey there,' }]} wrap="none" />
      <text key="l2" spans={[{ s: 'strong', t: cx.mode === 'ask' ? 'what’s on your mind?' : 'welcome back.' }]} wrap="none" />
    </col>
  ]

  const below: (JSX.Element | null)[] = []

  if (cx.mode === 'daily') {
    below.push(awayNode(cx), yesterdayNode(cx))
    below.push(
      ...(cx.brief.sections.length ? cx.brief.sections.map(s => sectionNode(cx, s.id, s.rows)) : cx.brief.away.length ? [] : [caughtUp(cx, 'caught-up')])
    )
    below.push(todayNode(cx), notesNode(cx))

    if (cx.brief.recent.length) {
      below.push(
        <col gap="xs" key="recent" role="hermes.home.section">
          <text key="head" role="hermes.home.heading" spans={[{ s: 'strong', t: 'Recent chats' }]} wrap="none" />
          <list key="rows" role="hermes.home.rows">
            {cx.brief.recent.map(r => rowItem(`r-${r.id}`, r, cx))}
          </list>
        </col>
      )
    }
  } else if (cx.mode === 'focus') {
    below.push(focusNode(cx))
  }

  const present = (list: (JSX.Element | null)[]) => list.filter((n): n is JSX.Element => n !== null)

  return [present(nodes), present(below)]
}

// The home briefing's decisions, from the session list alone: which conversations worked an hour
// or more while nobody watched (to catch up on), which need the user, which finished unwatched (a
// last look), which run now, what was worked on yesterday, what to pick up today and the recent ones. One pure function over the rows, the
// times this frontend last showed each session, and the clock; the store reads, the view draws.

import { homedir } from 'node:os'
import { basename } from 'node:path'

import type { ListedSession } from '../hermes/sessionList.js'
import type { Entry } from '../model.js'

/** How the home lays out: the whole daily note, the one thing to do next, or only the greeting and composer. */
export type HomeMode = 'ask' | 'daily' | 'focus'

export const HOME_MODES: readonly HomeMode[] = ['daily', 'focus', 'ask']

export const isHomeMode = (v: unknown): v is HomeMode => HOME_MODES.some(m => m === v)

/** The session has no prompt yet (only the welcome card and notices): the home shows. */
export function isFresh(entries: readonly Pick<Entry, 'kind'>[]): boolean {
  return !entries.some(e => e.kind === 'user' || e.kind === 'turn' || e.kind === 'compaction')
}

/** One section of conversations: why they are listed. */
export type BucketId = 'attention' | 'review' | 'working'

/** A conversation as the home lists it. */
export interface HomeRow {
  /** What `session.resume` takes. */
  id: string
  title: string
  /** The folder's name, or the source for a messaging chat. */
  place: string
  lastActive: number
  running: boolean
}

/** A conversation that worked on its own while nobody watched. */
export interface AwayRow extends HomeRow {
  /** The stored id: what session_search reads. */
  conversation: string
  /** How long it worked since anyone here last looked, in ms (still counting while it runs). */
  worked: number
  /** Its last reply asked the user something. */
  asked: boolean
}

export interface Briefing {
  /** What worked an hour or more unwatched, newest first: the catch-up's subject. Not in the sections. */
  away: AwayRow[]
  /** Each non-empty section in order: needs you, a last look, working. */
  sections: { id: BucketId; rows: HomeRow[] }[]
  /** The one thing to do next: the first that needs the user, else one that ran away, to look at, running, to continue. */
  focus: (HomeRow & { why: BucketId | 'away' | 'continue' }) | undefined
  /** Up to two conversations last active yesterday. */
  yesterday: HomeRow[]
  /** The conversation to continue today. */
  next: HomeRow | undefined
  /** Up to three recent idle conversations, the one to continue left out. */
  recent: HomeRow[]
}

/** How long after the last look new activity counts as unseen (clock skew, the reply's own write). */
const SEEN_SLACK_MS = 5_000
/** How far back an unseen finish or a question still asks for the user. */
const ATTENTION_WINDOW_MS = 3 * 24 * 60 * 60 * 1000
const RECENT = 3
const YESTERDAY = 2
/** How long a conversation works on its own before it is one to catch up on. */
export const UNATTENDED_MS = 60 * 60 * 1000
/** How far back an unattended run still asks to be caught up on: last night's, not last week's. */
const AWAY_WINDOW_MS = 24 * 60 * 60 * 1000
/** The times home.json keeps per session id (file.ts): last shown here, and last acted in here. */
export interface SessionTimes {
  readonly seen: Readonly<Record<string, number>>
  readonly touched: Readonly<Record<string, number>>
}

/** The ids a row can be known by: its runtime id and its conversation's. */
const idsOf = (s: Pick<ListedSession, 'conversation' | 'id'>) => (s.conversation && s.conversation !== s.id ? [s.id, s.conversation] : [s.id])

/** The newest time `times` holds for `s` (under either id): when it was last shown or acted in; undefined when never. */
export function seenAt(s: Pick<ListedSession, 'conversation' | 'id'>, record: Readonly<Record<string, number>>): number | undefined {
  const times = idsOf(s).flatMap(id => (typeof record[id] === 'number' ? [record[id]] : []))

  return times.length ? Math.max(...times) : undefined
}

/** The reply ends asking the user something: a question mark at the end of its last line. */
export function asksUser(reply: string): boolean {
  return /\?\s*(\)|\*+|`|")?\s*$/.test(reply.trim())
}

/** Where a conversation ran, short: its folder's name, else a messaging chat's source. */
function placeOf(s: ListedSession): string {
  const folder = (s.workspace || s.cwd).replace(/\/+$/, '')

  if (folder) {
    // The home folder names no project: a chat there shows no place.
    return folder === homedir() ? '' : basename(folder)
  }

  return s.source && s.source !== 'tui' && s.source !== 'local' && s.source !== 'cli' ? s.source : ''
}

/**
 * How long `s` worked on its own since the user last acted in it here (`touched`: a prompt, a
 * switch to it), when that is an unattended run worth catching up on: an hour or more, ending
 * within the day. A cron job counts from its start; any other session the user never acted in
 * here is unknown (it may have been watched and answered elsewhere) and does not count.
 */
export function unattendedFor(s: ListedSession, touched: number | undefined, now: number): number | undefined {
  if (!s.running && now - s.lastActive > AWAY_WINDOW_MS) {
    return undefined
  }

  if (touched === undefined && s.source !== 'cron') {
    return undefined
  }

  const worked = (s.running ? now : s.lastActive) - Math.max(touched ?? s.startedAt, s.startedAt)

  return s.startedAt > 0 && worked >= UNATTENDED_MS ? worked : undefined
}

function rowOf(s: ListedSession): HomeRow {
  const place = placeOf(s)

  return { id: s.id, lastActive: s.lastActive, place, running: s.running, title: s.title || s.preview || 'Untitled' }
}

const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

/**
 * The briefing for `rows` (newest activity first or not: they are sorted here) at `now`. `times`
 * holds when this frontend last showed each session and when the user last acted in it here;
 * `current` names the open session's ids, which never list.
 */
export function briefing(rows: readonly ListedSession[], times: SessionTimes, now: number, current: readonly string[] = []): Briefing {
  const shown = new Set(current.filter(Boolean))
  const list = rows
    .filter(s => s.messages > 0 && !idsOf(s).some(id => shown.has(id)))
    .toSorted((a, b) => b.lastActive - a.lastActive)
  const away: AwayRow[] = []
  const attention: HomeRow[] = []
  const review: HomeRow[] = []
  const working: HomeRow[] = []
  const idle: HomeRow[] = []

  for (const s of list) {
    const row = rowOf(s)
    const last = seenAt(s, times.seen)
    const worked = unattendedFor(s, seenAt(s, times.touched), now)

    if (worked !== undefined) {
      away.push({ ...row, asked: !s.running && asksUser(s.lastReply), conversation: s.conversation || s.id, worked })
      continue
    }

    if (s.running) {
      working.push(row)
      continue
    }

    const unseen = last !== undefined && s.lastActive > last + SEEN_SLACK_MS && now - s.lastActive < ATTENTION_WINDOW_MS

    if (unseen && asksUser(s.lastReply)) {
      attention.push(row)
    } else if (unseen) {
      review.push(row)
    } else {
      idle.push(row)
    }
  }

  const today = new Date(now)
  const before = new Date(now)
  before.setDate(before.getDate() - 1)
  const yesterday = list.filter(s => sameDay(new Date(s.lastActive), before)).slice(0, YESTERDAY).map(rowOf)
  const next = idle.find(r => sameDay(new Date(r.lastActive), today)) ?? idle[0]
  const sections = (
    [
      { id: 'attention', rows: attention },
      { id: 'review', rows: review },
      { id: 'working', rows: working }
    ] as const
  ).filter(s => s.rows.length > 0)
  const first = attention[0] ? sections[0] : away[0] ? { id: 'away' as const, rows: away } : sections[0]
  const focus = first?.rows[0] ? { ...rowOnly(first.rows[0]), why: first.id } : next ? { ...next, why: 'continue' as const } : undefined

  return { away, focus, next, recent: idle.filter(r => r !== next).slice(0, RECENT), sections: sections.map(s => ({ id: s.id, rows: [...s.rows] })), yesterday }
}

/** The plain row of an away one (the focus carries no run facts). */
const rowOnly = ({ id, lastActive, place, running, title }: HomeRow): HomeRow => ({ id, lastActive, place, running, title })

/** A run's length: `45m`, `3h 20m`, `2h`. */
export function durationLabel(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  const h = Math.floor(minutes / 60)
  const m = minutes % 60

  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${m}m`
}

/** `at` as the home's time label: `Today · 9:41`, `Yesterday`, `3 Dec` (with the year when not this one). */
export function whenLabel(at: number, now: number): string {
  const d = new Date(at)
  const today = new Date(now)
  const before = new Date(now)
  before.setDate(before.getDate() - 1)

  if (sameDay(d, today)) {
    return `Today · ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
  }

  if (sameDay(d, before)) {
    return 'Yesterday'
  }

  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) })
}

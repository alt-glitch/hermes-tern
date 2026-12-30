// What the home keeps between launches, in one JSON file beside settings.json
// (`<home>/hermes-tern/home.json`): its layout, the notes, when this frontend last showed each
// session (the "seen" times its last-look section reads) and when the user last acted in each (the
// "touched" times: a prompt, a switch to it; work after that ran on its own). Every pane of a profile shares the file,
// so each change reads it again and merges before writing, and the write lands whole (a rename).

import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

import { readJsonFile } from '../wire/files.js'

import { type HomeMode, isHomeMode } from './model.js'

/** One note on the home. */
export interface HomeNote {
  id: string
  text: string
  /** Epoch ms it was written. */
  at: number
}

export interface HomeFile {
  mode: HomeMode
  notes: HomeNote[]
  /** Epoch ms this frontend last showed each session, by runtime or stored id. */
  seen: Record<string, number>
  /** Epoch ms the user last acted in each session here: sent a prompt, switched to it, caught up on it. */
  touched: Record<string, number>
}

/** The most seen (and touched) times kept: the newest. */
const SEEN_MAX = 500
/** The most notes kept. */
export const NOTES_MAX = 50
/** The longest note kept, in characters. */
export const NOTE_MAX = 2000

export const homeFile = (env: NodeJS.ProcessEnv = process.env) => join(env['HERMES_HOME'] || join(homedir(), '.hermes'), 'hermes-tern', 'home.json')

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

function noteOf(v: unknown): HomeNote | undefined {
  if (!isRecord(v) || typeof v['id'] !== 'string' || typeof v['text'] !== 'string') {
    return undefined
  }

  return { at: typeof v['at'] === 'number' ? v['at'] : 0, id: v['id'], text: v['text'].slice(0, NOTE_MAX) }
}

/** What `raw` holds, each part that is missing or of the wrong shape at its default. */
export function homeOf(raw: unknown): HomeFile {
  const r = isRecord(raw) ? raw : {}
  const notes = Array.isArray(r['notes']) ? r['notes'].flatMap(n => noteOf(n) ?? []).slice(0, NOTES_MAX) : []

  return { mode: isHomeMode(r['mode']) ? r['mode'] : 'daily', notes, seen: timesOf(r['seen']), touched: timesOf(r['touched']) }
}

/** The finite times `v` holds by id; none when it is not an object. */
function timesOf(v: unknown): Record<string, number> {
  const out: Record<string, number> = {}

  if (isRecord(v)) {
    for (const [id, at] of Object.entries(v)) {
      if (typeof at === 'number' && Number.isFinite(at)) {
        out[id] = at
      }
    }
  }

  return out
}

/** The file's contents now; the defaults when it is missing or unreadable. */
export function readHome(file: string): HomeFile {
  try {
    return homeOf(readJsonFile(file))
  } catch {
    return homeOf(undefined)
  }
}

/** Keeps the newest SEEN_MAX times. */
function pruneTimes(seen: Record<string, number>): Record<string, number> {
  const entries = Object.entries(seen)

  return entries.length <= SEEN_MAX ? seen : Object.fromEntries(entries.toSorted((a, b) => b[1] - a[1]).slice(0, SEEN_MAX))
}

/** Reads the file, applies `change` to what it holds now, and writes the result whole; returns it. */
export function updateHome(file: string, change: (now: HomeFile) => HomeFile): HomeFile {
  const next = change(readHome(file))
  const out: HomeFile = { mode: next.mode, notes: next.notes.slice(0, NOTES_MAX), seen: pruneTimes(next.seen), touched: pruneTimes(next.touched) }
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(out, null, 2)}\n`)
  renameSync(tmp, file)

  return out
}

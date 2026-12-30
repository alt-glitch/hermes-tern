// The catch-up prompt: what the home sends for the runs that worked while nobody watched. It names
// each conversation by its stored id and asks the session's own model to read them with
// session_search, check what they left behind against live state, and answer in a fixed shape
// (after pstack's recall brief): a capsule, one tagged line per thread, the problems, the next move.

import { type AwayRow, durationLabel } from './model.js'

/** One line naming a run: its title, id, place, how long it worked and how it stands. */
function runLine(r: AwayRow, i: number): string {
  const when = new Date(r.lastActive).toLocaleString('en-GB', { day: 'numeric', hour: '2-digit', minute: '2-digit', month: 'short' })
  const state = r.running ? `still running, ${durationLabel(r.worked)} so far` : `worked ${durationLabel(r.worked)}, last active ${when}`
  const place = r.place ? ` in ${r.place}` : ''
  const asked = r.asked ? '; its last reply asked me something' : ''

  return `${i + 1}. "${r.title}" (session_id ${r.conversation})${place}: ${state}${asked}.`
}

/** The prompt that catches the user up on `runs`. */
export function catchUpPrompt(runs: readonly AwayRow[]): string {
  return [
    'Catch me up on what ran while I was away. These conversations worked on their own for an hour or more:',
    '',
    ...runs.map(runLine),
    '',
    'Read each one with session_search: pass only its session_id, and read the whole run, not just the end.',
    'Then check what it left behind against live state: the branches, PRs, CI runs, files and jobs it names (git, gh, the file system).',
    'This is a read: change nothing, reply to nobody.',
    '',
    'Answer in this shape:',
    '- **Capsule**: at most 5 bullets. What happened while I was away, and where things stand now.',
    '- **Threads**: one line per run or piece of work, starting with exactly one tag: `[merged #N]`, `[open PR #N]`, `[in flight <branch>]`, `[verified, uncommitted]`, `[reverted #N]`, `[still running]`, `[blocked: <why>]`, `[failed: <why>]` or `[needs you: <the question>]`.',
    '- **Problems**: at most 5. Failures, retries, fixes that did not hold, questions left for me.',
    '- **Next move**: the single most useful thing for me to do now, concrete.',
    '',
    'Cite each finding by its session_id, PR number or run link, and say plainly what you could not check.'
  ].join('\n')
}

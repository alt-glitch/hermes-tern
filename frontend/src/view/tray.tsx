// Native Tern `omp.tray` (feature `tray`): a horizontal strip of live subagent and background-job
// cards above the composer, with Tern-driven keyboard selection, closer-look peek (`omp.tray.peek`),
// and context-menu Stop/Kill/Open/Dismiss actions.

import { type Children, type JSX, node } from '@stencil-hq/tern'

import type { TrayActions } from '../chrome/tray.js'
import type { BackgroundProcess, Subagent } from '../model.js'
import { isRunning as processRunning } from '../processes/store.js'
import { glance, glanceSpans, miniSpark } from '../processes/widgets/view.js'
import { age } from './time.js'

export type { TrayActions }

/** What the tray renders for one frame. */
export interface DockTray {
  readonly agents: readonly Subagent[]
  readonly processes: readonly BackgroundProcess[]
  readonly peek?: string | undefined
  readonly now: number
}

const MAX_PEEK_EVENTS = 5
const MAX_PEEK_LINES = 6

/** Formats milliseconds compactly (`1.4s`, `2m 10s`). */
function shortDuration(ms: number): string {
  const s = Math.max(0, ms) / 1000

  if (s < 60) {
    return `${s < 10 ? s.toFixed(1) : Math.round(s)}s`
  }

  const m = Math.floor(s / 60)
  const rem = Math.round(s % 60)

  return rem > 0 ? `${m}m ${rem}s` : `${m}m`
}

function agentRef(a: Subagent): string {
  return `agent:${a.id}`
}

function jobRef(p: BackgroundProcess): string {
  return `job:${p.id}`
}

function agentTitle(a: Subagent): string {
  return a.name || `Agent ${a.index + 1}`
}

function agentTrayStatus(status: Subagent['status']): 'done' | 'failed' | 'queued' | 'running' | 'stopped' {
  switch (status) {
    case 'running':
      return 'running'
    case 'queued':
      return 'queued'
    case 'failed':
      return 'failed'
    case 'cancelled':
      return 'stopped'
    default:
      return 'done'
  }
}

function jobTrayStatus(status: BackgroundProcess['state']['status']): 'done' | 'failed' | 'running' | 'stopped' {
  switch (status) {
    case 'running':
    case 'unknown':
      return 'running'
    case 'failed':
    case 'lost':
      return 'failed'
    case 'killed':
      return 'stopped'
    default:
      return 'done'
  }
}

function jobTitle(command: string): string {
  const first = command.trim().split(/\s+/)[0] ?? 'shell'

  return first.length > 24 ? `${first.slice(0, 23)}…` : first
}

function tailLines(output: string, max: number): string {
  const lines = output
    .split('\n')
    .map(l => l.trimEnd())
    .filter(l => l.length > 0)

  return lines.slice(-max).join('\n')
}

function agentCard(a: Subagent, now: number): JSX.Element {
  const status = agentTrayStatus(a.status)
  const running = status === 'running' || status === 'queued'
  const ref = agentRef(a)
  const doing = a.toolPreview || (a.tool ? `Running ${a.tool}` : a.summary || a.goal)
  const statsParts: string[] = []

  if (a.tokens > 0) {
    statsParts.push(`${a.tokens.toLocaleString()} tok`)
  } else if (a.calls > 0) {
    statsParts.push(`${a.calls} calls`)
  }

  const head: Children[] = [
    <text key="name" role="omp.tray.name" text={agentTitle(a)} truncate="end" wrap="none" />,
    running ? (
      <elapsed age={age(a, a.startedAt, now)} format="short" key="time" role="omp.tray.time" />
    ) : a.duration !== undefined ? (
      <text key="time" role="omp.tray.time" spans={[{ s: 'dim', t: shortDuration(a.duration) }]} wrap="none" />
    ) : null,
    a.toolCount > 0 ? (
      <row align="center" gap="xs" key="tools" role="omp.tray.tools">
        <text key="n" spans={[{ s: 'dim', t: `/${a.toolCount}` }]} wrap="none" />
        <icon key="ico" name="gear" />
      </row>
    ) : null
  ]

  const body: Children[] = [
    <row align="center" gap="xs" key="head" role="omp.tray.head">
      {head}
    </row>,
    status === 'failed' && a.exitReason ? (
      <text key="why" role="omp.tray.why" text={a.exitReason} truncate="end" wrap="none" />
    ) : doing ? (
      <text key="doing" role="omp.tray.doing" text={doing} truncate="end" wrap="none" />
    ) : null,
    a.model || statsParts.length ? (
      <row align="center" gap="xs" key="meta" role="omp.tray.meta">
        {a.model ? <text key="model" role="omp.tray.model" text={a.model} truncate="end" wrap="none" /> : null}
        {statsParts.length ? <text key="stats" role="omp.tray.stats" text={statsParts.join(' · ')} wrap="none" /> : null}
      </row>
    ) : null
  ]

  return node('col', { aria: `${agentTitle(a)}: ${doing}`, item: 'agent', key: trayAgentKey(a), ref, role: 'omp.tray.card', status }, body)
}

/**
 * An agent card's key in the tray. `a.key` is only unique within one delegation (task `i` of every
 * delegate_task call is `p<i>`), but the tray lists the agents of all the session's delegations side
 * by side, so the key is scoped by delegation. It stays put when a `task-<i>` placeholder is renamed.
 */
function trayAgentKey(a: Subagent): string {
  return `${a.delegationId ?? a.id}/${a.key}`
}

function jobCard(p: BackgroundProcess, now: number): JSX.Element {
  const status = jobTrayStatus(p.state.status)
  const running = processRunning(p)
  const ref = jobRef(p)
  const figure = running && p.chart ? glance(p.chart) : undefined
  const elapsedMs = !running && 'exitedAt' in p.state && p.state.exitedAt ? Math.max(0, p.state.exitedAt - p.startedAt) : undefined

  const head: Children[] = [
    <text key="name" role="omp.tray.name" text={jobTitle(p.command)} truncate="end" wrap="none" />,
    running ? (
      <elapsed age={age(p, p.startedAt, now)} format="short" key="time" role="omp.tray.time" />
    ) : elapsedMs !== undefined ? (
      <text key="time" role="omp.tray.time" spans={[{ s: 'dim', t: shortDuration(elapsedMs) }]} wrap="none" />
    ) : null
  ]

  const body: Children[] = [
    <row align="center" gap="xs" key="head" role="omp.tray.head">
      {head}
    </row>,
    figure && p.chart ? (
      <row align="center" gap="xs" key="glance" role="omp.tray.glance">
        <text key="g" role="omp.hud.glance" spans={glanceSpans(figure)} wrap="none" />
        {miniSpark(p.chart)}
      </row>
    ) : p.lastLine ? (
      <text key="out" role="omp.tray.out" text={p.lastLine} truncate="end" wrap="none" />
    ) : (
      <text key="out" role="omp.tray.out" text={p.command} truncate="end" wrap="none" />
    )
  ]

  return node('col', { aria: `${jobTitle(p.command)}: ${p.lastLine || p.command}`, item: 'job', key: ref, ref, role: 'omp.tray.card', status }, body)
}

function agentPeek(a: Subagent, now: number, on: TrayActions): JSX.Element {
  const running = a.status === 'running' || a.status === 'queued'
  const recent = (a.steps ?? []).slice(-MAX_PEEK_EVENTS)

  const children: Children[] = [
    <row align="center" gap="sm" key="head" role="omp.tray.peek.head">
      <text key="name" role="omp.tray.name" spans={[{ s: 'strong', t: agentTitle(a) }]} wrap="none" />
      {a.model ? <text key="meta" role="omp.tray.peek.meta" spans={[{ s: 'muted', t: a.model }]} wrap="none" /> : null}
      {running ? (
        <elapsed age={age(a, a.startedAt, now)} format="short" key="time" />
      ) : a.duration !== undefined ? (
        <text key="time" spans={[{ s: 'dim', t: shortDuration(a.duration) }]} wrap="none" />
      ) : null}
      {on.onOpenAgent ? <button key="open" onClick={() => on.onOpenAgent?.(a.id)} text="Open" /> : null}
      {running && on.onStopAgent ? <button key="stop" onClick={() => on.onStopAgent?.(a.id)} text="Stop" tone="error" /> : null}
    </row>,
    <text key="task" role="omp.tray.peek.task" text={a.goal} wrap="word" />,
    recent.length ? (
      <col gap="xs" key="tail" role="omp.tray.tail">
        {recent.map((step, i) =>
          node('row', { key: `ev${i}`, role: 'omp.tray.ev', state: step.kind === 'tool' && step.running ? 'run' : 'ok' }, [
            <text
              key="t"
              text={step.kind === 'tool' ? `${step.name}${step.args ? ` ${step.args}` : ''}` : step.text}
              truncate="end"
              wrap="none"
            />
          ])
        )}
      </col>
    ) : null
  ]

  return node('col', { key: 'peek', ref: agentRef(a), role: 'omp.tray.peek' }, children)
}

function jobPeek(p: BackgroundProcess, now: number, on: TrayActions): JSX.Element {
  const running = processRunning(p)
  const tail = tailLines(p.output, MAX_PEEK_LINES)

  const children: Children[] = [
    <row align="center" gap="sm" key="head" role="omp.tray.peek.head">
      <text key="name" role="omp.tray.name" spans={[{ s: 'strong', t: jobTitle(p.command) }]} wrap="none" />
      <text key="meta" role="omp.tray.peek.meta" spans={[{ s: 'muted', t: p.id }]} wrap="none" />
      {running ? <elapsed age={age(p, p.startedAt, now)} format="short" key="time" /> : null}
      {on.onOpenProcess ? <button key="open" onClick={() => on.onOpenProcess?.(p.id)} text="Open" /> : null}
      {running && on.onKillProcess ? <button key="kill" onClick={() => on.onKillProcess?.(p.id)} text="Kill" tone="error" /> : null}
    </row>,
    <text key="task" role="omp.tray.peek.task" text={p.command} wrap="word" />,
    tail ? <text key="out" role="omp.tray.out" text={tail} wrap="word" /> : null
  ]

  return node('col', { key: 'peek', ref: jobRef(p), role: 'omp.tray.peek' }, children)
}

/** Tern's native `omp.tray` over the composer, or null when there are no active/recent cards. */
export function trayNode(tray: DockTray, on: TrayActions): JSX.Element | null {
  if (!tray.agents.length && !tray.processes.length) {
    return null
  }

  const quiet =
    tray.agents.every(a => a.status === 'done' || a.status === 'cancelled') &&
    tray.processes.every(p => p.state.status === 'done' || p.state.status === 'killed')

  const peekAgent = tray.peek?.startsWith('agent:') ? tray.agents.find(a => agentRef(a) === tray.peek) : undefined
  const peekJob = tray.peek?.startsWith('job:') ? tray.processes.find(p => jobRef(p) === tray.peek) : undefined
  const peek = peekAgent ? agentPeek(peekAgent, tray.now, on) : peekJob ? jobPeek(peekJob, tray.now, on) : null

  const props: Record<string, unknown> = {
    key: 'tray',
    role: 'omp.tray'
  }

  if (on.onTray) {
    props['onAction'] = on.onTray
  }

  if (quiet) {
    props['quiet'] = true
  }

  if (peek && tray.peek) {
    props['peek'] = tray.peek
  }

  return node('col', props, [
    ...tray.agents.map(a => agentCard(a, tray.now)),
    ...tray.processes.map(p => jobCard(p, tray.now)),
    ...(peek ? [peek] : [])
  ])
}

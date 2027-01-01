// Where the gateway connection comes from: on POSIX when not recovering, talk directly to the
// profile's local control socket (`resolve-profile` + `session-ticket`, Hermes' public local
// control-socket contract) to avoid booting a second Python CLI (~1.5 s). On Windows, `--recover`,
// an absent/starting/update-fenced/legacy gateway, or any socket check refusal, fall back to
// `hermes gateway attach --json`, run with the launcher's `hermes` command (`hermes_command()`).
// Each run mints a new single-use ticket.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { createConnection } from 'node:net'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'

import type { ConnectGateway, GatewayConnection } from '@hermes/shared/gateway-client'
import * as z from 'zod/mini'

import { parseJson } from '../wire/json.js'

/** How to run this Hermes: an argv that needs nothing added to the environment. */
export type HermesCommand = readonly [string, ...string[]]

/** A HermesCommand as JSON: a non-empty list of strings. */
export const hermesCommand = z.tuple([z.string()], z.string())

// `attach` exits with `ensure`'s codes; a start may take its 60 s deadline plus discovery and the ticket.
const ATTACH_TIMEOUT_MS = 90_000
/** Local control-socket request deadline (ms): slow or wedged sockets fall back to the CLI. */
const SOCKET_TIMEOUT_MS = 2_000
const MAX_POINTER_BYTES = 4096
const MAX_SOCKET_REPLY_BYTES = 512 * 1024

/** Exit codes no retry fixes: an invalid invocation (an older Hermes without `attach`), an incompatible
 *  runtime, an authorization or profile mismatch. Any other failure is retried by the client. */
const TERMINAL_CODES = new Set([2, 3, 4])

const grant = z.object({
  endpoint: z.object({ instance_id: z.string(), profile_id: z.string() }),
  protocols: z.array(z.string()),
  url: z.string()
})
const verdict = z.object({ message: z.optional(z.string()) })

const resolveReply = z.object({
  id: z.optional(z.union([z.number(), z.string()])),
  ok: z.boolean(),
  protocol: z.optional(z.number()),
  result: z.optional(
    z.object({
      attachable: z.optional(z.boolean()),
      endpoint: z.optional(
        z.nullable(
          z.object({
            code_sha: z.optional(z.nullable(z.string())),
            instance_id: z.string(),
            profile_id: z.string(),
            ticket_protocol_prefix: z.string(),
            ws_protocol: z.string(),
            ws_url: z.string()
          })
        )
      ),
      install_code_sha: z.optional(z.nullable(z.string())),
      reason_code: z.optional(z.nullable(z.string())),
      resolve_protocol: z.optional(z.number()),
      update_fenced: z.optional(z.boolean())
    })
  )
})

const ticketReply = z.object({
  id: z.optional(z.union([z.number(), z.string()])),
  ok: z.boolean(),
  protocol: z.optional(z.number()),
  result: z.optional(
    z.object({
      instance_id: z.string(),
      profile_id: z.string(),
      runtime_protocol: z.number(),
      ticket: z.string()
    })
  )
})

/** A failed attach: its verdict text, and whether a retry could help. */
export class AttachError extends Error {
  constructor(
    message: string,
    readonly terminal: boolean
  ) {
    super(message)
  }
}

/** What a run of the command gave: its exit code (0 on success) and its output. */
export interface Ran {
  code: number
  stdout: string
  stderr: string
}

export type Runner = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<Ran>

const runFile: Runner = (file, args, env) =>
  new Promise(resolve => {
    execFile(file, args, { encoding: 'utf8', env, maxBuffer: 1024 * 1024, timeout: ATTACH_TIMEOUT_MS }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === 'number' ? error.code : 1) : 0

      resolve({ code, stderr: stderr || (error && !stdout ? error.message : ''), stdout })
    })
  })

/** The last line of `text` that is JSON. */
const lastJson = (text: string): unknown =>
  text
    .split('\n')
    .reverse()
    .map(line => line.trim())
    .filter(Boolean)
    .map(line => parseJson(line))
    .find(value => value !== undefined)

/** Candidate profile homes to probe: the profile's own home, then its multiplexer root when `<root>/profiles/<name>`. */
function candidateHomes(canonicalHome: string): string[] {
  const parent = dirname(canonicalHome)
  const name = basename(canonicalHome)

  if (basename(parent) === 'profiles' && name && !name.startsWith('.')) {
    return [canonicalHome, dirname(parent)]
  }

  return [canonicalHome]
}

/** Validates and returns the POSIX control socket path for `candidate`, or `'none'` / `'refuse'`. */
function resolveControlSocket(candidate: string, uid: number): { kind: 'none' } | { kind: 'refuse' } | { kind: 'ok'; path: string } {
  try {
    const dir = lstatSync(candidate)

    // Group-writable homes need Python's group-privacy check: fall back to the CLI.
    if (!dir.isDirectory() || dir.uid !== uid || (dir.mode & 0o022) !== 0) {
      return { kind: 'refuse' }
    }
  } catch {
    return { kind: 'none' }
  }

  const direct = join(candidate, 'gateway.sock')
  let directUnsafe = false

  try {
    const st = lstatSync(direct)

    if (st.isSocket()) {
      if (st.uid !== uid) {
        return { kind: 'refuse' }
      }

      if ((st.mode & 0o077) === 0) {
        return { kind: 'ok', path: direct }
      }

      // Owned socket on a mount that ignores chmod: only a valid pointer may replace it.
      directUnsafe = true
    } else {
      return { kind: 'refuse' }
    }
  } catch {
    // No direct socket node: try the pointer file below.
  }

  const pointer = join(candidate, 'gateway.sock.path')

  try {
    const pst = lstatSync(pointer)

    if (!pst.isFile() || pst.uid !== uid || (pst.mode & 0o777) !== 0o600 || pst.size > MAX_POINTER_BYTES) {
      return { kind: 'refuse' }
    }

    const target = readFileSync(pointer, 'utf8').trim()
    const hash = createHash('sha256').update(candidate, 'utf8').digest('hex').slice(0, 16)
    const suffix = `/hermes-gw-${hash}/control.sock`

    if (!isAbsolute(target) || !target.endsWith(suffix)) {
      return { kind: 'refuse' }
    }

    const pdir = lstatSync(dirname(target))

    if (!pdir.isDirectory() || pdir.uid !== uid || (pdir.mode & 0o077) !== 0) {
      return { kind: 'refuse' }
    }

    const tst = lstatSync(target)

    if (!tst.isSocket() || tst.uid !== uid || (tst.mode & 0o077) !== 0) {
      return { kind: 'refuse' }
    }

    return { kind: 'ok', path: target }
  } catch {
    return { kind: directUnsafe ? 'refuse' : 'none' }
  }
}

/** Sends one newline-delimited JSON request to a local Unix domain socket and reads one reply line. */
function askSocket(socketPath: string, payload: Record<string, unknown>): Promise<unknown> {
  return new Promise(resolve => {
    const sock = createConnection(socketPath)
    let buf = ''
    let settled = false

    const finish = (value: unknown) => {
      if (settled) {
        return
      }

      settled = true
      clearTimeout(timer)
      sock.destroy()
      resolve(value)
    }

    const timer = setTimeout(() => finish(undefined), SOCKET_TIMEOUT_MS)

    sock.setEncoding('utf8')
    sock.on('error', () => finish(undefined))
    sock.on('connect', () => {
      sock.write(`${JSON.stringify(payload)}\n`)
    })
    sock.on('data', chunk => {
      buf += chunk

      if (buf.length > MAX_SOCKET_REPLY_BYTES) {
        finish(undefined)

        return
      }

      const nl = buf.indexOf('\n')

      if (nl !== -1) {
        finish(parseJson(buf.slice(0, nl)))
      }
    })
    sock.on('end', () => finish(buf.trim() ? parseJson(buf.trim()) : undefined))
  })
}

/**
 * Directly attaches to a running POSIX gateway via its local control socket (`resolve-profile` +
 * `session-ticket`). Returns `null` whenever the CLI attach path should take over (Windows, absent
 * or starting gateway, update fence, code mismatch, older gateway, or any permission check failure).
 */
export async function directAttach(env: NodeJS.ProcessEnv = process.env): Promise<GatewayConnection | null> {
  if (process.platform === 'win32' || typeof process.getuid !== 'function') {
    return null
  }

  const uid = process.getuid()
  const rawHome = env['HERMES_HOME']?.trim() || join(env['HOME']?.trim() || homedir(), '.hermes')
  let home: string

  try {
    home = realpathSync(rawHome)
  } catch {
    return null
  }

  for (const candidate of candidateHomes(home)) {
    const sock = resolveControlSocket(candidate, uid)

    if (sock.kind === 'refuse') {
      return null
    }

    if (sock.kind === 'none') {
      continue
    }

    const rawResolve = await askSocket(sock.path, {
      id: 1,
      params: { home },
      protocol: 1,
      verb: 'resolve-profile'
    })
    const resolved = resolveReply.safeParse(rawResolve)

    if (!resolved.success || !resolved.data.ok || !resolved.data.result) {
      return null
    }

    const r = resolved.data.result

    if (r.reason_code === 'profile_mismatch') {
      continue
    }

    if (!r.attachable || r.update_fenced || !r.endpoint) {
      return null
    }

    const ep = r.endpoint

    if (r.install_code_sha && ep.code_sha && r.install_code_sha !== ep.code_sha) {
      return null
    }

    const rawTicket = await askSocket(sock.path, {
      id: 2,
      params: { instance_id: ep.instance_id, profile_id: ep.profile_id, purpose: 'interactive' },
      protocol: 1,
      verb: 'session-ticket'
    })
    const minted = ticketReply.safeParse(rawTicket)

    if (!minted.success || !minted.data.ok || !minted.data.result) {
      return null
    }

    const t = minted.data.result

    if (t.runtime_protocol !== 1 || t.instance_id !== ep.instance_id || t.profile_id !== ep.profile_id || !t.ticket) {
      return null
    }

    return {
      instance_id: ep.instance_id,
      profile_id: ep.profile_id,
      protocols: [ep.ws_protocol, `${ep.ticket_protocol_prefix}${t.ticket}`],
      url: ep.ws_url
    }
  }

  return null
}

/**
 * The client's `connect`: tries the local control socket first (when using the default runner and
 * not recovering), else runs `hermes gateway attach --json` and maps the grant the client dials.
 * A refusal throws an {@link AttachError} carrying attach's own verdict (`gateway <state>: …`).
 */
export function attachGateway(hermes: HermesCommand, run: Runner = runFile, env: NodeJS.ProcessEnv = process.env): ConnectGateway {
  return async (start: boolean, recover: boolean): Promise<GatewayConnection> => {
    if (run === runFile && !recover) {
      const fast = await directAttach(env)

      if (fast) {
        return fast
      }
    }

    const [file, ...args] = hermes
    const flags = start ? ['--start'] : recover ? ['--recover'] : []
    const ran = await run(file, [...args, 'gateway', 'attach', '--json', ...flags], env)
    const reply = lastJson(ran.stdout)

    if (ran.code === 0) {
      const parsed = grant.safeParse(reply)

      if (parsed.success) {
        const { endpoint, protocols, url } = parsed.data

        return { instance_id: endpoint.instance_id, profile_id: endpoint.profile_id, protocols, url }
      }
    }

    const said = verdict.safeParse(reply).data?.message?.trim() || ran.stderr.trim() || `hermes gateway attach exited ${ran.code}`
    // An older Hermes knows no `attach` command: say what to do about it.
    const message = /'attach' is not a `hermes gateway` command|invalid choice: 'attach'/.test(said)
      ? 'gateway unavailable: this Hermes has no `hermes gateway attach`; run `hermes update`'
      : said

    throw new AttachError(message, TERMINAL_CODES.has(ran.code))
  }
}

/** For the client's `terminalConnectFailure`: the line to report when no retry can fix the attach. */
export function terminalAttachFailure(error: Error): string | undefined {
  return error instanceof AttachError && error.terminal ? (error.message.split('\n')[0] ?? error.message) : undefined
}

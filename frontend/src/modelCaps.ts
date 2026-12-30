// What each model can do (reasoning, turning it off, fast mode), from `model.options`. session.info
// carries no capabilities, so the effort chip, the Shift+Tab cycle and the effort picker read them
// from here: filled whenever a picker loads the options, and once lazily by the effort picker.

import type { ModelCapabilities, ModelOptionProvider, ModelOptionsResult } from '@hermes/shared/gateway-events'
import type { GatewayClient } from '@hermes/shared/gateway-client'

import { rpc } from './wire/rpc.js'

const known = new Map<string, ModelCapabilities>()

type Gw = Pick<GatewayClient, 'request'>

const optionsCache = new WeakMap<Gw, { sid: string; options: ModelOptionsResult }>()
const inflightOptions = new WeakMap<Gw, Map<string, Promise<ModelOptionsResult>>>()

const sidKey = (sid: string | null) => sid ?? ''

/** Keeps every listed model's capabilities, by provider and model. */
export function rememberCaps(providers: readonly ModelOptionProvider[]) {
  for (const p of providers) {
    for (const [model, caps] of Object.entries(p.capabilities ?? {})) {
      known.set(`${p.slug}\t${model}`, caps)
    }
  }
}

/** Rows travel across sessions in this pane; the current mark does not. */
export function cachedModelOptions(gw: Gw, sid: string | null): ModelOptionsResult | undefined {
  const cached = optionsCache.get(gw)

  if (!cached || cached.sid === sidKey(sid)) {
    return cached?.options
  }

  return { providers: (cached.options.providers ?? []).map(p => ({ ...p, is_current: false })) }
}

/** Fetches `model.options` on `gw` for `sid`, deduplicating concurrent calls per session and caching the result. */
export async function fetchModelOptions(gw: Gw, sid: string | null): Promise<ModelOptionsResult> {
  const key = sidKey(sid)
  let bySid = inflightOptions.get(gw)
  const existing = bySid?.get(key)

  if (existing) {
    return existing
  }

  if (!bySid) {
    bySid = new Map()
    inflightOptions.set(gw, bySid)
  }

  const req = rpc(gw, 'model.options', sid ? { session_id: sid } : {})
    .then(r => {
      rememberCaps(r.providers ?? [])
      optionsCache.set(gw, { options: r, sid: key })

      return r
    })
    .finally(() => {
      if (bySid.get(key) === req) {
        bySid.delete(key)
      }
    })

  bySid.set(key, req)

  return req
}

/** The session model's capabilities, if a load has seen them; by model alone when the provider is unknown. */
export function capsOf(info: { model?: string; provider?: string } | null | undefined): ModelCapabilities | undefined {
  const model = info?.model

  if (!model) {
    return undefined
  }

  const exact = info.provider ? known.get(`${info.provider}\t${model}`) : undefined

  if (exact) {
    return exact
  }

  const same = [...known].filter(([k]) => k.endsWith(`\t${model}`)).map(([, caps]) => caps)

  return same.length && same.every(c => JSON.stringify(c) === JSON.stringify(same[0])) ? same[0] : undefined
}

/** Loads the options for session `sid` and keeps their capabilities; never throws. */
export async function loadCaps(gw: Gw, sid: string | null): Promise<void> {
  try {
    await fetchModelOptions(gw, sid)
  } catch {
    // Unknown capabilities: every level stays on offer.
  }
}

/** Forgets every capability (tests). */
export function forgetCaps() {
  known.clear()
}

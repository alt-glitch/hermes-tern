// What each model can do (reasoning, turning it off, fast mode), from `model.options`. session.info
// carries no capabilities, so the effort chip, the Shift+Tab cycle and the effort picker read them
// from here: filled whenever a picker loads the options, and once lazily by the effort picker.

import type { ModelCapabilities, ModelOptionProvider, ModelOptionsResult } from '@hermes/shared/gateway-events'
import type { GatewayClient } from '@hermes/shared/gateway-client'

import { rpc } from './wire/rpc.js'

const known = new Map<string, ModelCapabilities>()

type Gw = Pick<GatewayClient, 'request'>

interface CachedOptions {
  result: ModelOptionsResult
  sid: string | null
}

const optionsCache = new WeakMap<Gw, CachedOptions>()
const inflightOptions = new WeakMap<Gw, Promise<ModelOptionsResult>>()

/** Keeps every listed model's capabilities, by provider and model. */
export function rememberCaps(providers: readonly ModelOptionProvider[]) {
  for (const p of providers) {
    for (const [model, caps] of Object.entries(p.capabilities ?? {})) {
      known.set(`${p.slug}\t${model}`, caps)
    }
  }
}

/** The last `model.options` payload fetched on `gw` (for stale-while-revalidate picker opens). */
export function cachedModelOptions(gw: Gw): ModelOptionsResult | undefined {
  return optionsCache.get(gw)?.result
}

/** Fetches `model.options` on `gw`, deduplicating concurrent calls and caching the result. */
export async function fetchModelOptions(gw: Gw, sid: string | null): Promise<ModelOptionsResult> {
  const existing = inflightOptions.get(gw)

  if (existing) {
    return existing
  }

  const req = rpc(gw, 'model.options', sid ? { session_id: sid } : {})
    .then(r => {
      rememberCaps(r.providers ?? [])
      optionsCache.set(gw, { result: r, sid })

      return r
    })
    .finally(() => {
      if (inflightOptions.get(gw) === req) {
        inflightOptions.delete(gw)
      }
    })

  inflightOptions.set(gw, req)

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

// The theme stylesheet (`hermes-theme`, sent via the `s` verb) for each `/theme` mode. A `null`
// sheet removes it so Tern's own theme colors everything; a non-null sheet overrides Tern's CSS
// custom properties on `[data-surface='omp.session']` with `light-dark(...)`:
//
// - `tern` (the default) sends nothing: the user's Tern theme colors everything, light and dark.
// - `nous` is the Nous look (video-lab taste): bone ink, quiet grays, and gold kept for the few
//   accent moments (a finished agent, the selected row), never for text at large.
// - `skin` takes the Hermes skin's semantic colors only (accent, success, warning, error).
//   Muted and dim text stay Tern's: Hermes derives them from the accent, which turned every
//   secondary line gold.

import type { HermesSkin } from '@hermes/shared/skin'

import { skinColors, type SkinSemantics } from '../hermes/theme.js'
import type { ThemeMode } from '../settings.js'

/** The named stylesheet carrying `/theme` overrides on the surface. */
export const THEME_STYLESHEET = 'hermes-theme'

type Vars = Record<string, string>

const HEX = /^#[0-9a-f]{3,8}$/i

const NOUS_VARS: Vars = {
  '--accent': 'light-dark(#956E00, #F5B820)',
  '--accent-ink': 'light-dark(#956E00, #F5B820)',
  '--bad': 'light-dark(#C93C42, #E5484D)',
  '--sf-c-accent': 'light-dark(#956E00, #F5B820)',
  '--sf-c-error': 'light-dark(#C93C42, #E5484D)',
  '--t1': 'light-dark(#1B1C20, #EDE8DC)',
  '--t2': 'light-dark(#6B675E, #9A968C)',
  '--t3': 'light-dark(#8A867C, #77746D)'
}

/** The CSS sheet `mode` sends (`null` in `tern` mode to remove overrides); `skin` only matters in `skin` mode. */
export function themeCss(mode: ThemeMode, skin: HermesSkin | undefined): string | null {
  if (mode === 'nous') {
    return formatSheet(NOUS_VARS)
  }

  if (mode === 'skin' && skin) {
    const vars = skinVars(resolve(skin, 'light'), resolve(skin, 'dark'))

    return Object.keys(vars).length ? formatSheet(vars) : null
  }

  return null
}

/** The skin's colors for one polarity: the overlay a skin authors for that polarity wins over its base colors. */
function resolve(skin: HermesSkin, polarity: 'dark' | 'light'): SkinSemantics {
  return skinColors({ ...skin.colors, ...(polarity === 'light' ? skin.light_colors : skin.dark_colors) }, polarity)
}

function pair(light: string | undefined, dark: string | undefined): string | undefined {
  const l = light && HEX.test(light) ? light : undefined
  const d = dark && HEX.test(dark) ? dark : undefined

  return l && d ? `light-dark(${l}, ${d})` : (d ?? l)
}

function skinVars(light: SkinSemantics, dark: SkinSemantics): Vars {
  const out: Vars = {}
  const accent = pair(light.accent, dark.accent)
  const ok = pair(light.ok, dark.ok)
  const warn = pair(light.warn, dark.warn)
  const error = pair(light.error, dark.error)

  if (accent) {
    out['--accent'] = accent
    out['--accent-ink'] = accent
    out['--sf-c-accent'] = accent
  }

  if (ok) {
    out['--ok'] = ok
    out['--sf-c-success'] = ok
  }

  if (warn) {
    out['--warn'] = warn
    out['--sf-c-warning'] = warn
  }

  if (error) {
    out['--bad'] = error
    out['--sf-c-error'] = error
  }

  return out
}

function formatSheet(vars: Vars): string {
  const body = Object.entries(vars)
    .map(([k, v]) => `  ${k}: ${v} !important;`)
    .join('\n')

  // Scoped TSP sheets prepend `[data-scope=...]` as an ancestor, so `*` targets every element inside the surface.
  return `* {\n${body}\n}\n`
}

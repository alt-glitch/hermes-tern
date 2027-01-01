import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { SkinPayload } from '@hermes/shared/gateway-events'
import { describe, expect, it } from 'vitest'

import { THEME_STYLESHEET, themeCss } from '../chrome/palette.js'
import { Theme } from '../chrome/theme.js'
import { loadSettings, saveSettings } from '../settings.js'
import { STYLES } from '../view/styles.js'

import { stub } from './fakes.js'

describe('themeCss', () => {
  it("sends nothing in Tern mode, so Tern's theme colors the surface", () => {
    expect(themeCss('tern', stub({ name: 'default' }))).toBeNull()
  })

  it('keeps a skin to its semantic colors: no muted or dim text overrides', () => {
    const css = themeCss('skin', stub({ colors: { accent: '#3366ff' }, name: 'ocean' }))

    expect(css).toContain('--accent:')
    expect(css).toContain('--ok:')
    expect(css).toContain('--warn:')
    expect(css).toContain('--bad:')
    expect(css).not.toContain('--t1:')
    expect(css).not.toContain('--t2:')
    expect(css).not.toContain('--t3:')
  })
})

describe('Theme', () => {
  const skin: SkinPayload = { colors: { accent: '#3366ff' }, name: 'ocean' }

  /** A host that keeps each theme stylesheet sent and each settings write. */
  function host() {
    const sent: { css: string | null; name: string }[] = []
    const saved: unknown[] = []

    return {
      saved,
      sent,
      settings: { save: (patch: object) => (saved.push(patch), {}) },
      stylesheet: (name: string, css: string | null) => void sent.push({ css, name })
    }
  }

  it('sends the stylesheet of its mode and the skin, which only the skin mode wears', () => {
    const h = host()
    const theme = new Theme(h, 'tern')

    theme.apply()
    theme.skin(skin)
    expect(h.sent).toEqual([
      { css: null, name: THEME_STYLESHEET },
      { css: null, name: THEME_STYLESHEET }
    ])

    theme.set('skin')
    expect(theme.mode).toBe('skin')
    expect(h.sent.at(-1)).toEqual({ css: themeCss('skin', skin), name: THEME_STYLESHEET })
    expect(h.saved).toEqual([{ theme: 'skin' }])
  })

  it('keeps the last skin when the gateway reports none', () => {
    const h = host()
    const theme = new Theme(h, 'skin')

    theme.skin(skin)
    theme.skin(null)
    theme.skin(undefined)
    expect(h.sent).toHaveLength(1)

    theme.set('nous')
    expect(h.sent.at(-1)).toEqual({ css: themeCss('nous', skin), name: THEME_STYLESHEET })
    theme.set('skin')
    expect(h.sent.at(-1)).toEqual({ css: themeCss('skin', skin), name: THEME_STYLESHEET })
  })
})

describe('STYLES', () => {
  // The vars Tern derives from the user's omp theme (and its fonts/layout, the pane's height and the
  // dock's among them): a color named any other way stays put when the theme changes.
  const TERN = /^(t[1-4]|l[1-4]|accent|accent-ink|accent-fill|ok|warn|bad|ink[2-4]?|card|raise|panel|page|code-bg|chip-bg|well|well-line|pop-bg|rd-measure|rd-composer|tv-h|tv-py|tv-dock-h|sf-card-bg|sf-shade|sf-c-[a-z]+|sans|mono)$/

  it("paints only with Tern's theme vars, so a theme change repaints the plugin too", () => {
    expect(STYLES).not.toMatch(/#[0-9a-f]{3,8}\b|\b(rgba?|hsla?)\(|(?<![\w-])(white|black)(?![\w-])/i)

    for (const [, name] of STYLES.matchAll(/var\(--([\w-]+)/g)) {
      expect(name).toMatch(TERN)
    }
  })
})

describe('settings', () => {
  it('reads defaults from a missing file and keeps what it saved', async () => {
    const file = join(await mkdtemp(join(tmpdir(), 'hermes-tern-settings-')), 'x', 'settings.json')

    expect(loadSettings(file)).toEqual({})
    saveSettings({ theme: 'nous' }, file)
    expect(loadSettings(file)).toEqual({ theme: 'nous' })
  })
})
// The session's opening card (`omp.welcome`): the Hermes mark and the version, and before the
// first prompt the home briefing under it (view/home.tsx).

import type { JSX } from '@stencil-hq/tern'

import type { HomeCx } from '../home/cx.js'

import { homeNodes } from './home.js'

/** What the welcome card shows. */
export interface WelcomeContext {
  /** Blob id of the uploaded logo, when the terminal took it. */
  logo?: string
  version: string
  /** The home briefing, while the session has no prompt yet; unset once it has one. */
  home?: HomeCx | undefined
}

let lastWelcome: { key: string; logo: string | undefined; node: JSX.Element; version: string; home: number | undefined; minute: number | undefined } | undefined

/** The minute `now` falls in: the home's clock labels change no more often. */
const minuteOf = (now: number | undefined) => (now === undefined ? undefined : Math.floor(now / 60_000))

/** The session's opening card: logo lockup and version, and the home (memoized while none of them changed). */
export function welcomeNode(key: string, cx: WelcomeContext): JSX.Element {
  const home = cx.home?.rev
  const minute = minuteOf(cx.home?.now)

  if (
    lastWelcome &&
    lastWelcome.key === key &&
    lastWelcome.logo === cx.logo &&
    lastWelcome.version === cx.version &&
    lastWelcome.home === home &&
    lastWelcome.minute === minute
  ) {
    return lastWelcome.node
  }

  const node = (
    <card key={key} role="omp.welcome">
      {/* The home leaves Tern little room above the composer: its own top line names the version instead. */}
      <row align="center" gap="md" key="lockup" {...(cx.home ? { hidden: true } : {})} role="omp.welcome.lockup">
        {cx.logo ? <image alt="Hermes" blob={cx.logo} h={52} key="logo" role="omp.welcome.logo" w={52} /> : null}
        <col key="mark" role="omp.welcome.mark">
          <text key="wordmark" role="omp.welcome.wordmark" spans={[{ s: 'strong', t: 'hermes' }]} wrap="none" />
          {cx.version ? (
            <text key="version" role="omp.welcome.version" spans={[{ s: 'dim mono', t: cx.version }]} wrap="none" />
          ) : null}
        </col>
      </row>
      {cx.home ? homeNodes(cx.home, cx.version) : null}
    </card>
  )
  lastWelcome = { home, key, logo: cx.logo, minute, node, version: cx.version }

  return node
}

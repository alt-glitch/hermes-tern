// The PRs linked to the conversation this pane shows, and the review guides written for them: the PR
// pill counts the links, and the session sidebar and the Pull requests sheet list them. The sheet
// also asks GitHub what they are when it opens (github.ts).

import { Epoch } from '../core/epoch.js'
import { type LiveSessionId, type PrKey, prKey } from '../core/ids.js'
import type { ToolCall } from '../model.js'

import { branchPull, type Gh, type Pull, readPulls, stacked } from './github.js'
import { type Guide, guideKey, guideWritten, type Linked, linkedFromResult, type PrRef } from './links.js'

export interface LinkedPrsHost {
  /** The session the links belong to: its runtime id, what the plugin's method is called in. */
  sid(): LiveSessionId | null
  /** The links and guides of session `sid`'s conversation (links.ts). */
  links(sid: LiveSessionId): Promise<Linked>
  /** The session's folder, whose branch may have a pull request. */
  cwd(): string | undefined
  gh: Gh
  /** The links, the guides or what GitHub says changed, or the pane adopted a session. */
  changed(): void
  /** A turn wrote the guide of `ref`: show it. */
  guideWritten(ref: PrRef): void
}

const same = (a: Linked, b: Linked) =>
  a.refs.map(prKey).join() === b.refs.map(prKey).join() && JSON.stringify(a.guides) === JSON.stringify(b.guides)

export class LinkedPrs {
  readonly #host: LinkedPrsHost
  #sid: LiveSessionId | null = null
  #linked: Linked = { guides: {}, refs: [] }
  /** What GitHub said of the links, the branch's pull request and their stacks, at the last look. */
  #known: ReadonlyMap<PrKey, Pull> = new Map()
  /** The pull request of the folder's branch, at the last look. */
  #branch: PrRef | undefined
  /** One generation per look: the next look, or another session, drops what an earlier one still hears. */
  readonly #looks = new Epoch()
  #looking = false
  /** Bumped by every change, so a read that started before one drops its answer. */
  #version = 0

  constructor(host: LinkedPrsHost) {
    this.#host = host
  }

  /** The links, oldest first. */
  entries(): readonly PrRef[] {
    return this.#linked.refs
  }

  /** The links and the branch's pull request as the list shows them: newest first, each stack together, bottom first. */
  groups(): PrRef[][] {
    const { refs } = this.#linked
    const branch = this.#branch

    return stacked(branch && !refs.some(r => prKey(r) === prKey(branch)) ? [...refs, branch] : refs, this.#known)
  }

  /** A look still waits for GitHub. */
  get looking(): boolean {
    return this.#looking
  }

  /** What GitHub said of `ref`, once a look answered. */
  pull(ref: PrRef): Pull | undefined {
    return this.#known.get(prKey(ref))
  }

  /** `ref` is the pull request of the folder's current branch. */
  onBranch(ref: PrRef): boolean {
    return this.#branch !== undefined && prKey(this.#branch) === prKey(ref)
  }

  /** Asks GitHub about the links and the branch's pull request; each answer shows as it lands. */
  async look() {
    const { gh } = this.#host
    const ticket = this.#looks.next()
    const cwd = this.#host.cwd()
    const { refs } = this.#linked
    this.#looking = true

    const read = async (asked: readonly PrRef[]) => {
      const pulls = asked.length ? await readPulls(gh, asked) : []

      if (pulls.length && ticket.isCurrent()) {
        // A stack's answer is all of it: a layer that left it goes.
        const stacks = new Set(pulls.map(p => p.stack?.key))
        const kept = [...this.#known].filter(([, p]) => !p.stack || !stacks.has(p.stack.key))
        this.#known = new Map([...kept, ...pulls.map((p): [PrKey, Pull] => [prKey(p), p])])
        this.#host.changed()
      }
    }

    const readBranch = async () => {
      const branch = cwd ? await branchPull(gh, cwd) : undefined

      if (ticket.isCurrent()) {
        this.#branch = branch
        this.#host.changed()
        await read(branch && !refs.some(r => prKey(r) === prKey(branch)) ? [branch] : [])
      }
    }

    await Promise.all([read(refs), readBranch()])

    if (ticket.isCurrent()) {
      this.#looking = false
      this.#host.changed()
    }
  }

  /** The review guide of `ref`, when the agent wrote one. */
  guide(ref: PrRef): Guide | undefined {
    return this.#linked.guides[guideKey(ref)]
  }

  /** The newest link to PR number `n`. */
  find(n: number): PrRef | undefined {
    return this.#linked.refs.findLast(r => r.number === n)
  }

  /** The pane shows another session: its links replace the old ones. */
  adopt() {
    const sid = this.#host.sid()

    if (sid === this.#sid) {
      return
    }

    this.#sid = sid
    this.#looks.next()
    this.#looking = false
    this.#known = new Map()
    this.#branch = undefined
    this.#set({ guides: {}, refs: [] })
    this.relink()
  }

  /** A finished tool call: a link tool's result is the conversation's whole list and its guides. */
  onCall(call: Pick<ToolCall, 'name' | 'outcome' | 'result'>) {
    const linked = linkedFromResult(call)

    if (linked && !same(linked, this.#linked)) {
      this.#set(linked)
    }

    const written = guideWritten(call)
    const ref = written ? this.#linked.refs.findLast(r => guideKey(r) === written) : undefined

    if (ref) {
      this.#host.guideWritten(ref)
    }
  }

  /** Reads the links again (a subagent's link tool changed them). */
  relink() {
    void this.#relink()
  }

  async #relink() {
    const sid = this.#sid

    if (!sid) {
      return
    }

    const version = this.#version
    const linked = await this.#host.links(sid).catch(() => undefined)

    if (linked && sid === this.#sid && version === this.#version && !same(linked, this.#linked)) {
      this.#set(linked)
    }
  }

  #set(linked: Linked) {
    this.#linked = linked
    this.#version++
    this.#host.changed()
  }
}

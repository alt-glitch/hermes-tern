// Two-tier render coalescer: interactive updates render on the next event-loop turn (setImmediate,
// 0 ms), while high-frequency streaming deltas coalesce to ~60 fps (16 ms) after a leading frame so
// fast token streams do not flood reconciliation and stdout with 150-300 frames/s.

const STREAM_FRAME_MS = 16

/** Coalesces render requests: immediate for interactive work, 60 fps leading+trailing for streams. */
export class RenderScheduler {
  readonly #render: () => void
  #immediate: ReturnType<typeof setImmediate> | undefined
  #timer: ReturnType<typeof setTimeout> | undefined
  #lastStreamKind = ''
  #lastStreamRender = 0
  #disposed = false

  constructor(render: () => void) {
    this.#render = render
  }

  /** Renders on the next turn of the event loop (setImmediate), cancelling any delayed stream frame. */
  request() {
    if (this.#disposed) {
      return
    }

    this.#lastStreamKind = ''
    this.#lastStreamRender = 0

    if (this.#timer) {
      clearTimeout(this.#timer)
      this.#timer = undefined
    }

    if (this.#immediate) {
      return
    }

    this.#immediate = setImmediate(() => {
      this.#immediate = undefined

      if (!this.#disposed) {
        this.#render()
      }
    })
  }

  /**
   * Renders immediately on the leading edge of a stream phase (first delta of `kind` after an
   * interactive render or a different stream phase), then coalesces consecutive bursts of the same
   * `kind` within 16 ms into one trailing frame. Interactive `request()` calls preempt the timer.
   */
  requestStream(kind: string) {
    if (this.#disposed) {
      return
    }

    if (this.#lastStreamKind !== kind) {
      this.#lastStreamKind = kind
      this.#lastStreamRender = 0

      if (this.#timer) {
        clearTimeout(this.#timer)
        this.#timer = undefined
      }
    }

    if (this.#immediate || this.#timer) {
      return
    }

    const now = performance.now()
    const elapsed = this.#lastStreamRender ? now - this.#lastStreamRender : STREAM_FRAME_MS

    if (elapsed >= STREAM_FRAME_MS) {
      this.#immediate = setImmediate(() => {
        this.#immediate = undefined

        if (!this.#disposed) {
          this.#lastStreamRender = performance.now()
          this.#render()
        }
      })

      return
    }

    this.#timer = setTimeout(() => {
      this.#timer = undefined

      if (!this.#disposed) {
        this.#lastStreamRender = performance.now()
        this.#render()
      }
    }, Math.max(1, Math.ceil(STREAM_FRAME_MS - elapsed)))
  }

  /** Cancels any pending immediate or streaming render on shutdown. */
  dispose() {
    this.#disposed = true

    if (this.#immediate) {
      clearImmediate(this.#immediate)
      this.#immediate = undefined
    }

    if (this.#timer) {
      clearTimeout(this.#timer)
      this.#timer = undefined
    }
  }
}

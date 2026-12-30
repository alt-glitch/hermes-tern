// The plugin's own stylesheet over Tern's: only what roles alone cannot say. Every color is one of
// Tern's theme vars (--t*, --l*, --sf-c-*, the palette's --sf-p-*), never a literal, so it changes
// with the user's theme and with /theme.

import { css } from '@stencil-hq/tern'

export const STYLES = css`
  /* The work log, as t3code draws it: quiet 14px rows in the UI face, a 24px line each. */
  [data-role='hermes.turn.working'],
  [data-role='hermes.turn.fold'] > .sf-section-head,
  [data-role='hermes.work.group'] > .sf-section-head,
  [data-role='hermes.work.row'] > .sf-section-head,
  .sf-col[data-role='hermes.work.row'],
  .sf-row[data-role='hermes.work.row'] {
    font: 400 14px/24px var(--sans) !important;
    min-height: 24px;
  }

  /* "Working for 12s" and "Worked for 54s" head the turn, ruled off from what follows. */
  [data-role='hermes.turn.working'],
  [data-role='hermes.turn.fold'] > .sf-section-head {
    padding-bottom: 8px !important;
    margin-bottom: 6px !important;
    box-shadow: inset 0 -1px 0 var(--l3) !important;
  }

  /* An open fold or group lists its steps and notes where they were, not in an indented code
     column: no guide line, no indent, the UI face at the answer's size. */
  :is([data-role='hermes.turn.fold'], [data-role='hermes.work.group'], [data-role='hermes.work.row']),
  :is([data-role='hermes.turn.fold'], [data-role='hermes.work.group'], [data-role='hermes.work.row']) > .sf-section-body {
    margin-left: 0 !important;
    padding-left: 0 !important;
    border: none !important;
    box-shadow: none !important;
    background: none !important;
  }

  :is([data-role='hermes.turn.fold'], [data-role='hermes.work.group'], [data-role='hermes.work.row'])::before,
  :is([data-role='hermes.turn.fold'], [data-role='hermes.work.group'], [data-role='hermes.work.row'])::after,
  :is([data-role='hermes.turn.fold'], [data-role='hermes.work.group'], [data-role='hermes.work.row']) > .sf-section-body::before,
  :is([data-role='hermes.turn.fold'], [data-role='hermes.work.group'], [data-role='hermes.work.row']) > .sf-section-body::after {
    display: none !important;
  }

  :is([data-role='hermes.turn.fold'], [data-role='hermes.work.group'], [data-role='hermes.work.row']) > .sf-section-body {
    font-family: var(--sans) !important;
    font-size: 14px !important;
  }

  [data-role='hermes.turn.fold'] > .sf-section-body > .sf-md {
    margin: 4px 0 10px !important;
  }

  [data-role='hermes.turn.working'] .sf-elapsed {
    margin-left: 4px;
  }

  /* The chevron follows the label: right after "Worked for", at the row's end on a step. */
  [data-role='hermes.turn.fold'] > .sf-section-head > .sf-chev,
  [data-role='hermes.work.row'] > .sf-section-head > .sf-chev {
    order: 2;
    opacity: 0.7;
  }

  [data-role='hermes.work.row'] > .sf-section-head > .sf-head {
    flex: 1 1 auto;
    min-width: 0;
  }

  /* A group's summary has no chevron; when it started shows on hover. */
  [data-role='hermes.work.group'] > .sf-section-head > .sf-chev {
    display: none;
  }

  [data-role='hermes.work.group'] > .sf-section-head > .sf-head {
    flex: 1 1 auto;
    min-width: 0;
  }

  [data-role='hermes.work.time'] {
    opacity: 0;
    font-size: 12px !important;
    font-variant-numeric: tabular-nums;
  }

  [data-role='hermes.work.group'] > .sf-section-head:hover [data-role='hermes.work.time'] {
    opacity: 1;
  }

  /* What a step or thought opens to sits under its label, past the icon column: a call's
     command and output in the code face, a thought as prose. */
  [data-role='hermes.work.detail'],
  [data-role='hermes.work.thought'] {
    margin: 2px 0 8px 28px !important;
  }

  [data-role='hermes.work.detail'] {
    font-family: var(--mono) !important;
    font-size: 13px !important;
  }

  /* The session sidebar is a prefs sheet for its dock, not for settings: no search, no one-page
     strip, no page heading over the folder line. */
  .sf-prefs[data-id='layer.sidebar'] .pf-mark,
  .sf-prefs[data-id='layer.sidebar'] .pf-search,
  .sf-prefs[data-id='layer.sidebar'] .pf-groups,
  .sf-prefs[data-id='layer.sidebar'] .pf-eyebrow,
  .sf-prefs[data-id='layer.sidebar'] .pf-title {
    display: none !important;
  }

  .sf-prefs[data-id='layer.sidebar'] .pf-lead {
    font-family: var(--mono) !important;
    font-size: 12px !important;
    margin-top: 0 !important;
  }

  /* An open group's steps hang from its summary: a guide line down from its icon, the rows a size
     smaller, so the summary reads as the parent and not as one more step. */
  [data-role='hermes.work.group'] > .sf-section-body {
    margin: 2px 0 6px 7px !important;
    padding-left: 17px !important;
    border-left: 1px solid var(--l3) !important;
  }

  [data-role='hermes.work.group'] > .sf-section-body [data-role='hermes.work.row'] > .sf-section-head,
  [data-role='hermes.work.group'] > .sf-section-body .sf-col[data-role='hermes.work.row'] {
    font-size: 13px !important;
    line-height: 22px !important;
    min-height: 22px;
  }

  /* The group's own chevron sits right after its summary and turns as it opens (Tern's is hidden). */
  [data-role='hermes.work.chev'] {
    opacity: 0.45;
    transition: transform 0.15s ease, opacity 0.15s ease;
  }

  .sf-section.collapsed > .sf-section-head [data-role='hermes.work.chev'] {
    transform: rotate(-90deg);
  }

  [data-role='hermes.work.group'] > .sf-section-head:hover [data-role='hermes.work.chev'] {
    opacity: 0.85;
  }

  /* Suppress Tern's omp-branded π intro shader over Hermes' PNG logo and the horizon band behind
     the wordmark/version, while preserving Tern Reader's centered starting composer (.sf-fresh). */
  [data-role='omp.welcome'] [data-role='omp.welcome.logo']::after {
    display: none !important;
    background-image: none !important;
    animation: none !important;
  }

  [data-role='omp.welcome'] .sf-slot::before,
  [data-role='omp.welcome'] .sf-slot::after {
    display: none !important;
    background-image: none !important;
    animation: none !important;
  }

  /* The status strip under the composer: one quiet mono line, transparent and aligned to the
     composer width in Reader (--rd-composer) and full width in Console/Spine (100% fallback). */
  .sf-status[data-role='hermes.statusline'] {
    height: 20px;
    margin: 2px auto 8px !important;
    padding: 0 16px;
    width: 100%;
    max-width: var(--rd-composer, 100%);
    box-sizing: border-box;
    background: none !important;
    box-shadow: none !important;
    border: none !important;
    font: 400 11.5px/20px var(--mono) !important;
    color: var(--t3) !important;
  }

  [data-role='hermes.statusline.brand'] {
    color: var(--sf-c-accent) !important;
    font-weight: 600 !important;
  }

  [data-role='hermes.statusline.send'],
  [data-role='hermes.statusline.stop'] {
    color: var(--t1) !important;
    cursor: pointer;
  }

  [data-role='hermes.statusline.stop'] {
    color: var(--sf-c-error, var(--t1)) !important;
  }

  [data-role='hermes.statusline.warn'] {
    color: var(--sf-c-warning, var(--t2)) !important;
  }

  [data-role='hermes.statusline.bad'] {
    color: var(--sf-c-error, var(--t2)) !important;
  }

  [data-role='hermes.statusline.good'] {
    color: var(--sf-c-success, var(--t2)) !important;
  }

  /* While a turn runs, an accent streak sweeps the composer's top edge. */
  @keyframes hermes-streak {
    from {
      background-position: 0% 0;
    }

    to {
      background-position: 100% 0;
    }
  }

  [data-role='hermes.streak'] {
    height: 1px;
    margin: 0 18px -1px;
    background-image: linear-gradient(to right, transparent, var(--accent), transparent);
    background-size: 30% 100%;
    background-repeat: no-repeat;
    animation: hermes-streak 1.8s ease-in-out infinite alternate;
  }

  @media (prefers-reduced-motion: reduce) {
    [data-role='hermes.streak'] {
      animation: none;
      background-position: 50% 0;
    }
  }

  /* The todo list, opened from its pill: a panel above the composer, filled as the composer is.
     That fill (--pop-bg, --raise) and --l1 can be translucent, so it lies on --panel and the
     transcript never shows through. A head with the count; the list scrolls under it. */
  [data-role='hermes.todos'] {
    width: min(736px, calc(100% - 24px));
    margin: 0 auto 8px !important;
    border-radius: 12px;
    background:
      linear-gradient(light-dark(var(--pop-bg), var(--raise)), light-dark(var(--pop-bg), var(--raise))),
      var(--panel);
    backdrop-filter: blur(18px) saturate(130%);
    box-shadow: 0 0 0 1px var(--l2);
    overflow: hidden;
    font: 400 13px/20px var(--sans) !important;
  }

  [data-role='hermes.todos.head'] {
    align-items: baseline;
    justify-content: space-between;
    gap: 8px;
    padding: 8px 14px 7px !important;
    box-shadow: inset 0 -1px 0 var(--l2);
  }

  [data-role='hermes.todos.title'] {
    font: 600 12px/18px var(--sans) !important;
    color: var(--t2);
  }

  [data-role='hermes.todos.count'] {
    font: 400 12px/18px var(--sans) !important;
    font-variant-numeric: tabular-nums;
  }

  /* The list fades out over its bottom padding: at its end the fade covers only that padding,
     and while more is below, the last row it shows fades into the edge. */
  [data-role='hermes.todos.list'] {
    max-height: min(280px, 40vh);
    overflow: hidden auto;
    padding: 6px 14px 18px !important;
    mask-image: linear-gradient(to bottom, var(--t1) calc(100% - 18px), transparent);
  }

  /* A checklist item (the panel's and the Todo card's): a wrapped item keeps its mark on its first
     line, and a done one recedes, its check plain and its strike faint. */
  .sf-checklist.full .sf-ck-item {
    align-items: flex-start;
  }

  .sf-checklist.full .sf-ck-item > .sf-ck-t {
    padding: 2px 0;
    line-height: 20px;
  }

  .sf-checklist.full .sf-ck-item > .sf-ck-g {
    margin-top: 5px;
  }

  .sf-checklist.full .sf-ck-item.st-done .sf-ck-g {
    background: none;
    color: var(--ok);
    opacity: 0.7;
  }

  .sf-checklist.full .sf-ck-item.st-done .sf-ck-g .ico {
    width: 12px;
    height: 12px;
  }

  .sf-checklist.full .sf-ck-item.st-done .sf-ck-t {
    color: var(--t3);
    text-decoration-color: var(--l3);
  }

  [data-role='hermes.todos.pill'] .sf-meter {
    flex: none;
  }

  [data-role='hermes.todos.now'] {
    max-width: 360px;
  }

  /* The connect card (Hermes Desktop's): one row per app in the UI face, each verb the same small
     ringed button in a fixed lane at the row's end, Not now a quiet word beside it, Continue a
     ringed button at the foot. An answer in flight is the same box, dimmed and inert. */
  [data-role='hermes.connect.row'],
  [data-role='hermes.connect.foot'],
  [data-role='hermes.connect.note'] {
    font: 400 13px/22px var(--sans) !important;
  }

  [data-role='hermes.connect.row'] {
    min-height: 30px;
  }

  /* What an MCP row runs or contacts, under its name, in full. */
  [data-role='hermes.connect.launch'] {
    margin: -4px 0 4px 22px;
    font: 400 11.5px/16px var(--mono) !important;
    white-space: pre-wrap;
    word-break: break-all;
  }

  /* The mark's lane is one width, so a spinner does not push its row's name over. */
  [data-role='hermes.connect.row'] > :is(.sf-icon, .sf-spinner) {
    flex: none;
    width: 14px;
    justify-content: center;
    overflow: hidden;
  }

  [data-role='hermes.connect.foot'] {
    margin-top: 4px;
    padding-top: 6px;
    box-shadow: inset 0 1px 0 var(--l2);
  }

  [data-role='hermes.connect.foot'] > .sf-text,
  [data-role='hermes.connect.note'] {
    font-size: 12.5px !important;
  }

  :is(
      [data-role='hermes.connect.open'],
      [data-role='hermes.connect.approve'],
      [data-role='hermes.connect.retry'],
      [data-role='hermes.connect.continue'],
      [data-role='hermes.connect.skip'],
      [data-role='hermes.connect.busy']
    ) {
    flex: none;
    justify-content: center;
    min-width: 76px;
    padding: 1px 10px !important;
    border-radius: 6px;
    font: 500 12px/20px var(--sans) !important;
    cursor: pointer;
  }

  :is([data-role='hermes.connect.open'], [data-role='hermes.connect.approve'], [data-role='hermes.connect.retry']) {
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--sf-c-accent) 35%, transparent);
    background: color-mix(in srgb, var(--sf-c-accent) 10%, transparent);
    color: var(--sf-c-accent) !important;
  }

  [data-role='hermes.connect.continue'] {
    box-shadow: inset 0 0 0 1px var(--l3);
    color: var(--t1) !important;
  }

  [data-role='hermes.connect.skip'] {
    min-width: 0;
    padding: 1px 6px !important;
    color: var(--t2) !important;
  }

  [data-role='hermes.connect.busy'] {
    box-shadow: inset 0 0 0 1px var(--l2);
    color: var(--t3) !important;
    cursor: default;
  }

  :is([data-role='hermes.connect.open'], [data-role='hermes.connect.approve'], [data-role='hermes.connect.retry'], [data-role='hermes.connect.continue']):hover {
    background: color-mix(in srgb, var(--sf-c-accent) 18%, transparent);
  }

  [data-role='hermes.connect.skip']:hover {
    background: var(--l2);
    color: var(--t1) !important;
  }

  /* An image the next prompt carries: Tern's omp chip (thumbnail, name, size) with a ✕ after
     them, in a third column of its grid. */
  .sf-card[data-role='omp.composer.chip'] > .sf-card-body > [data-role='hermes.composer.remove'] {
    grid-column: 3;
    grid-row: 1 / 3;
    align-self: center;
    width: 20px;
    height: 20px;
    margin-right: -6px;
    border-radius: 6px;
    color: var(--t3);
    cursor: pointer;
  }

  .sf-card[data-role='omp.composer.chip'] > .sf-card-body > [data-role='hermes.composer.remove']:hover {
    background: var(--l2);
    color: var(--t1);
  }

  /* A prompt's file, or an image whose file is gone: a quiet chip beside its thumbnails. */
  [data-role='hermes.user.attachment'] {
    max-width: 240px;
    padding: 1px 8px !important;
    border-radius: 999px;
    background: var(--l1);
    font: 500 12px/20px var(--sans) !important;
  }

  /* The clarify sheet's options: Tern spaces omp's ask rows inside the dock's ask editor; in a
     sheet the rows lose their padding, so the radio or checkbox sits under the label. */
  .sf-overlay[data-role='omp.overlay.ask'] .sf-list[data-role='omp.ask.options'] .sf-item {
    padding: 8px 12px 8px 40px !important;
  }

  .sf-overlay[data-role='omp.overlay.ask'] .sf-list[data-role='omp.ask.options'] .sf-item-detail:empty {
    display: none;
  }

  /* A long label wraps beside the key that picks it, which stays at the row's end (after its
     Recommended chip) on the first line. */
  .sf-overlay[data-role='omp.overlay.ask'] .sf-list[data-role='omp.ask.options'] .sf-item-label {
    flex: 1 1 0;
    min-width: 0;
  }

  .sf-overlay[data-role='omp.overlay.ask'] .sf-list[data-role='omp.ask.options'] .sf-item-value {
    align-self: flex-start;
  }

  .sf-overlay[data-role='omp.overlay.ask'] .sf-list[data-role='omp.ask.options'] .sf-item-hint {
    align-self: flex-start;
    margin-top: 2px;
    margin-left: auto;
  }

  .sf-overlay[data-role='omp.overlay.ask'] .sf-list[data-role='omp.ask.options'] .sf-item-value:not(.sf-hidden) + .sf-item-hint {
    margin-left: 0;
  }

  /* A long question's context under its title: body text, scrolling when it is long. */
  [data-role='hermes.ask.context'] {
    max-height: 30vh;
    overflow-y: auto;
    font: 400 13.5px/1.5 var(--sans) !important;
    color: var(--t2);
  }

  /* The keys a question sheet takes, quiet beside its buttons. */
  .sf-row[data-role='hermes.ask.keys'] {
    flex: 0 1 auto;
    min-width: 0;
    flex-wrap: wrap;
    row-gap: 4px;
    font: 500 11.5px/1 var(--sans);
    color: var(--t3);
  }

  [data-role='hermes.ask.keys'] .kbd {
    height: 16px;
    min-width: 18px;
    font-size: 10.5px;
  }

  /* The clarify card: the user's answer, then the choices offered, each after a mark in one column. */
  :is([data-role='hermes.ask.verdict'], [data-role^='hermes.ask.choice'], [data-role='hermes.ask.waiting']) {
    font: 400 14px/22px var(--sans) !important;
  }

  :is([data-role='hermes.ask.verdict'], [data-role^='hermes.ask.choice']) > :first-child {
    flex: none;
    width: 16px;
    height: 22px;
    justify-content: center;
    text-align: center;
  }

  /* A steer's status under its words is a note, not code. */
  [data-role='omp.user.steered'] {
    font-family: var(--sans) !important;
  }

  /* A pill holding the keys (Down from an empty prompt): ringed in the accent, without the pick mark's side bar. */
  .sf-row[data-role='omp.hud.pill'][data-mark='pick'] {
    box-shadow: inset 0 0 0 1px var(--accent) !important;
    color: var(--t1) !important;
  }

  .sf-row[data-role='omp.hud.pill'][data-mark='pick']::after {
    display: none;
  }

  /* A pull request GitHub described: its title, and a quieter line under it. */
  .sf-item[data-role='hermes.pulls.pr'] {
    flex-wrap: wrap;
    row-gap: 0;
    padding-block: 5px !important;
  }

  .sf-item[data-role='hermes.pulls.pr'] > .sf-item-label {
    flex: 1 1 0;
  }

  .sf-item[data-role='hermes.pulls.pr'] > .sf-item-detail {
    flex: 1 0 100%;
    padding-left: 26px;
    font-size: 12px;
    line-height: 17px;
  }

  /* The review guide's links: chips, the one holding the keys ringed like a pill. */
  .sf-row[data-role='hermes.guide.link'] {
    padding: 1px 8px !important;
    border-radius: 6px;
    background: var(--l1) !important;
    font: 500 12px/20px var(--mono) !important;
    overflow-wrap: anywhere;
  }

  .sf-row[data-role='hermes.guide.link'][data-mark='pick'] {
    box-shadow: inset 0 0 0 1px var(--accent) !important;
  }

  .sf-row[data-role='hermes.guide.link'][data-mark='pick']::after {
    display: none;
  }

  /* What the keys do while a pill holds them, beside the pills. */
  .sf-row[data-role='omp.hud.hint'] {
    flex: none;
    gap: 4px;
    margin-right: 6px;
    font: 500 11px/1 var(--sans);
    color: var(--t3);
  }

  [data-role='omp.hud.hint'] .kbd {
    height: 15px;
    min-width: 18px;
    font-size: 10px;
  }

  /* The standing goal and loop, and the reconnect notice: quiet lines above the pills, as wide as
     the composer. A goal or loop part is a soft capsule that opens its sheet. */
  [data-role='hermes.automation'],
  [data-role='hermes.reconnect'] {
    width: min(736px, calc(100% - 8px));
    margin: 0 auto 6px !important;
    font: 400 12.5px/22px var(--sans) !important;
    color: var(--t2);
  }

  [data-role='hermes.reconnect'] {
    padding: 0 10px !important;
  }

  [data-role='hermes.reconnect'] .sf-elapsed,
  [data-role='hermes.automation.count'] {
    font-variant-numeric: tabular-nums;
    color: var(--t2);
  }

  /* Each capsule takes its content's width and gives way by truncating its words, never its count. */
  .sf-row[data-role='hermes.automation.item'] {
    flex: 0 1 auto;
    max-width: 100%;
    min-width: 0;
    overflow: hidden;
    padding: 1px 10px !important;
    border-radius: 999px;
    background: var(--l1);
    cursor: pointer;
    transition: background 0.15s ease;
  }

  .sf-row[data-role='hermes.automation.item']:hover {
    background: var(--l2);
  }

  .sf-row[data-role='hermes.automation.item'][data-mark='pick'] {
    box-shadow: inset 0 0 0 1px var(--accent) !important;
  }

  .sf-row[data-role='hermes.automation.item'][data-mark='pick']::after {
    display: none;
  }

  [data-role='hermes.automation.label'] {
    flex: none;
    color: var(--t1);
    font-weight: 500;
  }

  [data-role='hermes.automation.what'] {
    flex: 0 1 auto !important;
    min-width: 0;
    overflow: hidden;
    color: var(--t2);
  }

  [data-role='hermes.automation.item'] > :not([data-role='hermes.automation.what']) {
    flex: none;
  }

  [data-role='hermes.automation.when'] {
    margin-left: 6px;
  }

  [data-role='hermes.automation.item'] .sf-meter {
    margin-left: 6px;
  }

  [data-role='hermes.automation.item'] .sf-meter {
    flex: none;
    width: 44px;
  }

  [data-role='hermes.automation.title'] {
    font-size: 15px !important;
  }

  /* Fast mode: a bolt on the model chip. */
  [data-role='hermes.composer.fast'] {
    margin-left: -2px;
  }

  [data-role='hermes.composer.fast'] + [data-role='hermes.composer.fast'] {
    margin-left: -7px;
  }

  /* A background card's process line opens the Background sheet. */
  .sf-row[data-role='omp.tool.process'] {
    cursor: pointer;
    border-radius: 4px;
  }

  .sf-row[data-role='omp.tool.process']:hover {
    background: var(--l1);
  }

  /* Keep agent rows (solo or inside cards) constrained to the chat measure so long goals truncate
     instead of pushing the card past the right edge of the column. */
  .sf-agent {
    width: 100%;
    max-width: 100%;
    min-width: 0;
    box-sizing: border-box;
    overflow: hidden;
  }

  .sf-agent > .sf-agent-row {
    width: 100%;
    max-width: 100%;
    min-width: 0;
    margin: 0;
    box-sizing: border-box;
    overflow: hidden;
  }

  .sf-agent > .sf-agent-row > .sf-agent-task {
    flex: 1 1 0;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  /* A one-agent delegation: the agent's own row as one soft tile, a click opening the agent. */
  .sf-agent[data-role='hermes.task.solo'] {
    margin: 6px 0 !important;
    padding: 6px 12px !important;
    border-radius: 10px;
    background: var(--sf-card-bg);
    box-shadow: inset 0 0 0 1px var(--l2);
    cursor: pointer;
    transition: background 120ms ease;
  }

  .sf-agent[data-role='hermes.task.solo']:hover {
    background: var(--l1);
  }

  /* A compaction: a quiet rule across the transcript, what happened in its middle. */
  [data-role='hermes.compaction'] {
    margin: 20px 0 !important;
  }

  .sf-row[data-role='hermes.compaction.line'] {
    font: 400 13px/22px var(--sans) !important;
    justify-content: center;
    min-width: 0;
  }

  .sf-row[data-role='hermes.compaction.line']::before,
  .sf-row[data-role='hermes.compaction.line']::after {
    content: '';
    flex: 1 1 24px;
    height: 1px;
    background: var(--l3);
  }

  [data-role='hermes.compaction.line'] .sf-elapsed {
    margin-left: 4px;
  }

  .sf-row[data-role='hermes.compaction.line']::before {
    margin-right: 6px;
  }

  .sf-row[data-role='hermes.compaction.line']::after {
    margin-left: 6px;
  }

  /* With its summary known, the rule opens it: the whole line is the head, the chevron after it. */
  [data-role='hermes.compaction'] > .sf-section-head {
    cursor: pointer;
    padding: 0 !important;
    background: none !important;
    border: none !important;
  }

  [data-role='hermes.compaction'] > .sf-section-head > .sf-head {
    flex: 1 1 auto;
    min-width: 0;
  }

  [data-role='hermes.compaction'] > .sf-section-head > .sf-chev {
    order: 2;
    opacity: 0.6;
    margin-left: 4px;
  }

  [data-role='hermes.compaction'] > .sf-section-body {
    margin: 10px 0 0 !important;
    padding: 2px 0 2px 14px !important;
    border: none !important;
    box-shadow: inset 2px 0 0 var(--l3) !important;
    background: none !important;
    font-family: var(--sans) !important;
    font-size: 14px !important;
  }

  /* A turn Hermes started by itself: set apart from the answer above, like a new prompt is. */
  [data-role='omp.turn.continued'] {
    margin-top: 28px !important;
    margin-bottom: 4px !important;
    font-family: var(--sans) !important;
  }

  /* The composer's completion list, readable like t3code's: it sits above the composer (anchored in
     overlays/completion.tsx) and is as wide, names in the UI face (paths stay mono), and descriptions
     one step brighter. The list places rows at fixed
     steps, so a long description shows whole in a footer under the list, not in its row. */
  .sf-overlay[data-role='omp.autocomplete'] .sf-ov-card {
    width: min(736px, calc(100% - 8px)) !important;
    max-width: min(736px, calc(100% - 8px)) !important;
  }

  .sf-overlay[data-role='omp.autocomplete'] .sf-item-label {
    max-width: 40% !important;
    font: 550 13.5px/1.35 var(--sans) !important;
  }

  .sf-overlay[data-role='omp.autocomplete'] [data-role='hermes.complete.path'] .sf-item-label {
    font: 13px/1.35 var(--mono) !important;
  }

  .sf-overlay[data-role='omp.autocomplete'] .sf-item-detail {
    font: 13px/1.35 var(--sans) !important;
    color: var(--t2) !important;
  }

  .sf-overlay[data-role='omp.autocomplete'] .sf-item-label .sf-t-mark {
    background: none !important;
    box-shadow: none !important;
    color: var(--accent) !important;
  }

  [data-role='hermes.complete.more'] {
    margin: 4px 0 0;
    padding: 8px 11px 4px;
    box-shadow: inset 0 1px 0 var(--l2);
    font: 13px/1.45 var(--sans);
    color: var(--t2);
  }

  /* The session picker gives its preview the room: the list about 40%, the preview about 60%,
     where whole prompts, replies and the conversation are read. */
  :is(.sf-picker[data-role='hermes.sessions'], .sf-picker[data-id='layer.sessions']) .pk-pv {
    width: 60% !important;
  }

  /* Prompts and replies in the preview read as prose (the UI face); their code stays mono. */
  .pk-pv-slot .sf-md:is([data-role='hermes.sessions.prompt'], [data-role='hermes.sessions.reply'], [data-role='hermes.sessions.user']) {
    font: 13px/1.55 var(--sans) !important;
  }

  .pk-pv-slot .sf-md:is([data-role='hermes.sessions.prompt'], [data-role='hermes.sessions.reply'], [data-role='hermes.sessions.user']) :is(code, pre) {
    font-family: var(--mono) !important;
    font-size: 12px !important;
  }

  /* The whole session id, on its own lines, wrapped anywhere, never cut. */
  [data-role='hermes.sessions.id'] {
    padding: 8px 10px;
    border-radius: 8px;
    background: var(--l1);
    font-size: 12.5px;
    overflow-wrap: anywhere;
    word-break: break-all;
  }

  [data-role='hermes.sessions.tool'] {
    font: 12.5px/1.45 var(--mono);
  }

  /* The Background sheet gives its detail the room: the list about 40%, the detail (command,
     chart, output) about 60%. A session has few processes, so a wide list is mostly empty. */
  .sf-picker[data-id='layer.background'] .pk-pv {
    width: 60% !important;
  }

  /* ── Mobile & narrow viewports (tern web on phones, narrow split panes) ────────────────────────
     Only @media (max-width: Npx) is used here — Tern's CSS parser rejects min-width, range
     syntax, hover and comma media queries. */
  @media (max-width: 640px) {
    /* Stack side-by-side picker previews vertically so lists stay readable on 360-430px screens. */
    .sf-picker .pk-body {
      flex-direction: column !important;
    }

    .sf-picker .pk-pv,
    :is(.sf-picker[data-role='hermes.sessions'], .sf-picker[data-id='layer.sessions']) .pk-pv,
    .sf-picker[data-id='layer.background'] .pk-pv {
      width: 100% !important;
      max-width: 100% !important;
      max-height: 36vh !important;
      overflow-y: auto !important;
      border-left: none !important;
      border-top: 1px solid var(--l2) !important;
    }

    /* Full-width overlays & autocomplete cards with unwrapped labels. */
    .sf-overlay .sf-ov-card,
    .sf-overlay[data-role='omp.autocomplete'] .sf-ov-card {
      width: calc(100% - 12px) !important;
      max-width: calc(100% - 12px) !important;
    }

    .sf-overlay[data-role='omp.autocomplete'] .sf-item-label {
      max-width: 100% !important;
    }

    /* Composer bar: wrap cleanly, truncate long model names so Effort and Send/Stop stay reachable. */
    [data-role='omp.composer.bar'] {
      flex-wrap: wrap !important;
      gap: 6px !important;
    }

    [data-role='omp.composer.model'] {
      max-width: 55vw;
      min-width: 0;
      overflow: hidden;
    }

    /* Comfortable touch targets (>= 36px) for primary composer, queue, HUD and modal controls. */
    :is(
        [data-role='omp.composer.model'],
        [data-role='omp.composer.effort'],
        [data-role='omp.composer.send'],
        [data-role='omp.composer.stop'],
        [data-role='omp.working.stop'],
        [data-role='omp.hud.pill'],
        [data-role='omp.queue.steer'],
        [data-role='omp.queue.edit'],
        [data-role='omp.queue.discard'],
        [data-role='hermes.queue.toggle'],
        [data-role='hermes.queue.prev'],
        [data-role='hermes.queue.next'],
        [data-role='hermes.automation.item'],
        [data-role='hermes.connect.open'],
        [data-role='hermes.connect.approve'],
        [data-role='hermes.connect.retry'],
        [data-role='hermes.connect.continue'],
        [data-role='hermes.connect.skip']
      ) {
      min-height: 36px !important;
      padding-top: 6px !important;
      padding-bottom: 6px !important;
    }

    .sf-overlay[data-role='omp.overlay.ask'] .sf-list[data-role='omp.ask.options'] .sf-item {
      min-height: 44px !important;
      padding: 10px 12px 10px 36px !important;
    }

    .sf-card[data-role='omp.composer.chip'] > .sf-card-body > [data-role='hermes.composer.remove'] {
      width: 32px !important;
      height: 32px !important;
      margin-right: -2px;
    }

    /* Wrap HUD pills, queued rows and connect rows instead of overflowing horizontally. */
    :is([data-role='omp.hud'], [data-role='omp.queue.item'], [data-role='hermes.queue.pages'], [data-role='hermes.connect.row']) {
      flex-wrap: wrap !important;
    }

    /* Touchscreens have no hover: keep timestamps and chevrons legible without hovering. */
    [data-role='hermes.work.time'] {
      opacity: 0.7;
    }

    [data-role='hermes.work.chev'] {
      opacity: 0.75;
    }

    /* Hide desktop keyboard-shortcut clutter that wastes horizontal space on phones. */
    [data-role='omp.hud.hint'],
    [data-role='hermes.ask.keys'],
    [data-role='omp.working.stop'] .kbd,
    [data-role='omp.queue.steer'] .kbd,
    [data-role='omp.queue.edit'] .kbd {
      display: none !important;
    }

    /* Tighten indents and clamp horizontal widths so wide code/tables scroll inside their card. */
    [data-role='hermes.work.detail'],
    [data-role='hermes.work.thought'] {
      margin: 2px 0 8px 10px !important;
    }

    [data-role='hermes.work.group'] > .sf-section-body {
      margin: 2px 0 6px 4px !important;
      padding-left: 10px !important;
    }

    [data-role='hermes.todos'],
    [data-role='hermes.automation'],
    [data-role='hermes.reconnect'] {
      width: calc(100% - 8px) !important;
      max-width: 100% !important;
    }

    [data-role='hermes.todos.now'] {
      max-width: 45vw;
    }

    [data-role='hermes.user.attachment'] {
      max-width: 100%;
    }

    .sf-md pre,
    .sf-md table,
    [data-role='hermes.work.detail'] {
      max-width: 100%;
      overflow-x: auto;
      box-sizing: border-box;
    }

    .sf-status[data-role='hermes.statusline'] {
      padding: 0 8px;
    }
  }

  @media (max-width: 480px) {
    [data-role='omp.welcome'] [data-role='omp.welcome.logo'] {
      width: 36px !important;
      height: 36px !important;
    }

    [data-role='hermes.connect.launch'] {
      margin-left: 0;
    }
  }

  /* The home briefing in the welcome card (view/home.tsx). Tern seats the composer over the
     card's slot, its last child: the body's box goes (display: contents) so its parts become the
     card's own items, and the slot is ordered between the part above (the greeting) and the part
     below (the sections, today, notes, recent chats). */
  .sf-card[data-role='omp.welcome']:has([data-role='hermes.home.above']) {
    display: flex !important;
    flex-direction: column !important;
    align-items: center;
  }

  .sf-card[data-role='omp.welcome']:has([data-role='hermes.home.above']) > .sf-card-body {
    display: contents !important;
  }

  .sf-card[data-role='omp.welcome']:has([data-role='hermes.home.above']) > .sf-slot {
    order: 2;
  }

  [data-role='omp.welcome'] [data-role='omp.welcome.lockup'] {
    order: 0;
  }

  [data-role='hermes.home.above'],
  [data-role='hermes.home.below'] {
    font-family: var(--sans) !important;
    width: calc(100% - 24px);
    max-width: var(--rd-composer, 100%);
    box-sizing: border-box;
    padding: 0 6px;
  }

  [data-role='hermes.home.above'] {
    order: 1;
    margin-top: 14px !important;
  }

  [data-role='hermes.home.below'] {
    order: 3;
    padding-bottom: 12px;
    /* The pane less the greeting, the composer's slot and the pane's padding: taller, the card
       would pass the pane and Tern would pin its end, cutting the greeting off. The rest scrolls. */
    max-height: calc(var(--tv-h, 100vh) - 2 * var(--tv-py, 0px) - var(--tv-dock-h, 180px) - 220px);
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
    -webkit-mask: linear-gradient(to bottom, var(--t1) calc(100% - 28px), transparent);
    mask: linear-gradient(to bottom, var(--t1) calc(100% - 28px), transparent);
  }

  [data-role='hermes.home.top'] {
    min-height: 28px;
  }

  [data-role='hermes.home.date'] {
    font: 500 12.5px/18px var(--sans) !important;
    letter-spacing: 0.02em;
  }

  [data-role='hermes.home.hello'] .sf-text {
    font: 600 26px/32px var(--sans) !important;
    letter-spacing: -0.01em;
    color: var(--t1) !important;
  }

  [data-role='hermes.home.summary'] {
    font: 400 14px/21px var(--sans) !important;
    cursor: pointer;
  }

  [data-role='hermes.home.heading'] {
    font: 600 13px/20px var(--sans) !important;
    color: var(--t2) !important;
  }

  [data-role='hermes.home.pill'] {
    align-self: flex-start;
    padding: 2px 10px 2px 8px;
    border-radius: 999px;
    font: 600 12.5px/20px var(--sans) !important;
    background: var(--l1);
    color: var(--t2);
  }

  /* Tints are layers of the theme's color at low opacity: a skin's colors are light-dark() pairs,
     which color-mix() drops in Tern's renderer (the sticky notes below tint the same way). */
  [data-role='hermes.home.pill'][data-tone='warning'],
  [data-role='hermes.home.pill'][data-tone='accent'] {
    position: relative;
    isolation: isolate;
    background: transparent;
    color: var(--t1);
  }

  [data-role='hermes.home.pill'][data-tone='accent'] {
    color: var(--accent-ink);
  }

  [data-role='hermes.home.pill'][data-tone='warning']::before,
  [data-role='hermes.home.pill'][data-tone='accent']::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background: var(--warn);
    opacity: 0.14;
    pointer-events: none;
  }

  [data-role='hermes.home.pill'][data-tone='accent']::before {
    background: var(--accent);
    opacity: 0.12;
  }

  [data-role='hermes.home.pill'][data-tone='info'] {
    background: color-mix(in srgb, var(--sf-c-info, var(--accent)) 12%, transparent);
    color: var(--t1);
  }

  [data-role='hermes.home.rows'] .sf-item {
    min-height: 32px;
    padding: 0 8px !important;
    border-radius: 8px;
    font: 400 14px/32px var(--sans) !important;
    cursor: pointer;
  }

  [data-role='hermes.home.rows'] .sf-item:hover {
    background: var(--l1) !important;
  }

  [data-role='hermes.home.rows'] .sf-item .sf-item-value {
    font-size: 12px !important;
  }

  [data-role='hermes.home.more'] {
    font-size: 12.5px !important;
    padding-left: 8px;
  }

  /* Under the one row, in line with its title past the row's icon. */
  [data-role='hermes.home.why'] {
    font-size: 12.5px !important;
    padding-left: 34px;
  }

  [data-role='hermes.home.hint'] {
    font-size: 12.5px !important;
  }

  [data-role='hermes.home.more'] {
    cursor: pointer;
  }

  [data-role='hermes.home.empty'] {
    padding: 6px 8px;
    font-size: 13.5px !important;
    color: var(--t3);
  }

  [data-role='hermes.home.away'],
  [data-role='hermes.home.today'],
  [data-role='hermes.home.notes'] {
    padding: 10px 12px !important;
    border-radius: 12px;
    background: var(--card);
    box-shadow: inset 0 0 0 1px var(--l1);
  }

  /* The catch-up leads the morning: an accent ring, not a louder face. */
  [data-role='hermes.home.away'] {
    position: relative;
  }

  [data-role='hermes.home.away']::after {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: inherit;
    box-shadow: inset 0 0 0 1px var(--accent);
    opacity: 0.35;
    pointer-events: none;
  }

  [data-role='hermes.home.sub'] {
    font-size: 12.5px !important;
  }

  /* Notes stick to the home as paper notes: a warm tint of the theme's warn color over its card,
     a soft lift, and a slight alternating tilt that straightens on hover. */
  [data-role='hermes.home.stickies'] {
    padding: 4px 2px 6px;
  }

  [data-role='hermes.home.sticky'] {
    width: 184px;
    min-height: 116px;
    padding: 10px 10px 4px 12px !important;
    border-radius: 1px;
    position: relative;
    isolation: isolate;
    background: var(--card) !important;
    box-shadow: 0 1px 1px var(--sf-shade), 0 10px 14px -8px var(--sf-shade), 0 14px 20px -12px var(--sf-shade);
    font: 400 13.5px/19px var(--sans) !important;
    color: var(--t1);
    transform: rotate(-1.5deg);
    transition: transform 120ms ease-out;
  }

  /* The paper: the theme's warn color, lifted toward a sticky note's yellow (brighter, more
     saturated), as a layer over the card. A skin's colors are light-dark() pairs, which
     color-mix() drops in Tern's renderer, so the tint is a layer, not a mix. */
  [data-role='hermes.home.sticky']::before {
    content: '';
    position: absolute;
    inset: 0;
    z-index: -1;
    border-radius: inherit;
    background: var(--warn);
    filter: brightness(2.2) saturate(1.6);
    opacity: 0.5;
    pointer-events: none;
  }

  /* The glue strip along the top, a shade darker, as on a real pad. */
  [data-role='hermes.home.sticky']::after {
    content: '';
    position: absolute;
    inset: 0 0 auto;
    height: 18px;
    background: linear-gradient(var(--t1), transparent);
    opacity: 0.1;
    pointer-events: none;
  }

  [data-role='hermes.home.sticky']:nth-child(3n) {
    transform: rotate(-0.6deg);
  }

  [data-role='hermes.home.sticky']:nth-child(even) {
    transform: rotate(1.2deg);
  }

  [data-role='hermes.home.sticky']:hover {
    transform: none;
  }

  [data-role='hermes.home.sticky'] > :first-child {
    flex: 1 1 auto;
  }

  [data-role='hermes.home.sticky.foot'] .sf-text {
    font-size: 11.5px !important;
    color: var(--t2) !important;
  }

  [data-role='hermes.home.sticky.foot'] .sf-button {
    opacity: 0;
    transition: opacity 120ms ease-out;
  }

  [data-role='hermes.home.sticky']:hover .sf-button,
  [data-role='hermes.home.sticky']:focus-within .sf-button {
    opacity: 1;
  }

  @media (prefers-reduced-motion: reduce) {
    [data-role='hermes.home.sticky'] {
      transition: none;
    }
  }

  @media (max-width: 640px) {
    [data-role='hermes.home.top'] {
      flex-wrap: wrap;
    }

    [data-role='hermes.home.hello'] .sf-text {
      font-size: 22px !important;
      line-height: 28px !important;
    }

    [data-role='hermes.home.rows'] .sf-item {
      min-height: 40px;
      line-height: 40px !important;
    }
  }
`
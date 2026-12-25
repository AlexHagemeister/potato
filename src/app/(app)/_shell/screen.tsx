import type { ReactNode } from "react";

/**
 * One tab's screen inside the app shell. The shell is a fixed full-screen
 * column: [this screen's content] [this screen's actions] [tab bar]. Only the
 * content scrolls.
 *
 * The actions slot: pass `actions` and it renders as a row pinned directly
 * above the tab bar, outside the scroll area, so it stays put while the
 * content scrolls. This is where the deck's four buttons go (VISION
 * "Navigation": the card buttons sit just above the tab bar). Any route can
 * use it, so a search result's card can show the same four buttons. The row's
 * height is `--deck-actions-height` (globals.css). The buttons fill it; keep
 * each target at least 44pt tall.
 *
 * Both rows pad their sides with `--screen-pad-left` and `--screen-pad-right`
 * (globals.css): 1rem, or more where a phone in landscape has a side safe area.
 *
 * `pinnedBar`: the screen has a bar that sticks to its top (`sticky top-0`). It sticks below the top padding, so
 * that padding, which holds a phone's status bar, gets a cover, or the content would show above the bar as it
 * scrolls (issue 61). The cover sits under the bar, whose Undo pill reaches into the padding, and under the
 * new-version prompt, which overlaps the padding on a phone.
 */
export function Screen({ actions, pinnedBar = false, children }: { actions?: ReactNode; pinnedBar?: boolean; children: ReactNode }) {
  return (
    <>
      <main className="min-h-0 flex-1 overflow-y-auto overscroll-contain pr-[var(--screen-pad-right)] pl-[var(--screen-pad-left)] pt-[var(--screen-pad-top)] pb-6">
        {pinnedBar && (
          <div
            aria-hidden
            data-slot="pinned-bar-cover"
            className="sticky -top-[var(--screen-pad-top)] z-[9] -mt-[var(--screen-pad-top)] -mr-[var(--screen-pad-right)] -ml-[var(--screen-pad-left)] h-[var(--screen-pad-top)] bg-background"
          />
        )}
        {children}
      </main>
      {actions !== undefined && (
        <div
          data-slot="deck-actions"
          className="h-[var(--deck-actions-height)] shrink-0 pr-[var(--screen-pad-right)] pl-[var(--screen-pad-left)]"
        >
          {actions}
        </div>
      )}
    </>
  );
}

/** A tab's large title, iOS style. */
export function ScreenTitle({ children }: { children: ReactNode }) {
  return <h1 className="mb-4 text-[2rem] leading-tight font-bold tracking-tight">{children}</h1>;
}

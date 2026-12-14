/** Shared layout tokens for the invisible artwork footer and tutorial cues. */
export const ARTWORK_FOOTER_HEIGHT = "15rem";

export const artworkFooterClass =
  "min-h-[15rem] px-5 pt-4 pb-[calc(env(safe-area-inset-bottom)+5rem)]";

/** Positions the step-2 tap cue over the artwork title (bottom-left). */
export const tutorialFooterHintClass =
  "left-5 bottom-[calc(env(safe-area-inset-bottom)+6.5rem)]";

/**
 * Standard padding for scrollable content screens so content clears the top
 * tab bar and the bottom navigation bar. Keeps every page visually consistent.
 */
export const screenScrollClass =
  "h-full overflow-y-auto overscroll-contain scroll-smooth [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

export const screenContentClass =
  "px-5 pt-[calc(env(safe-area-inset-top)+4rem)] pb-[calc(env(safe-area-inset-bottom)+6.5rem)]";

/**
 * For a bottom sheet's panel: never taller than the space under the status
 * bar, and scrollable inside. Without it a tall sheet (the paywall with
 * larger iPhone text, a short iPad window, the keyboard open) pushes its own
 * title and close button off the top of the screen, out of reach.
 */
export const sheetPanelScrollClass =
  "max-h-[calc(100%-env(safe-area-inset-top)-0.75rem)] overflow-y-auto overscroll-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden";

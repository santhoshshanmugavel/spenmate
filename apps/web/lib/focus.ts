/**
 * Sera-compatible keyboard focus indicator.
 *
 * Normal mode: `ring` is the visible indicator; the 2px transparent solid
 * outline is invisible but reserves the outline channel.
 * Forced colors (Windows high contrast): the engine repaints the transparent
 * outline as a system color and drops box-shadow, so focus stays visible.
 *
 * `outline-solid` is deliberate, not `outline`: tailwind-merge treats a bare
 * `outline` as conflicting with `outline-2` and silently drops it, leaving the
 * UA default. See lib/focus.test.ts for the regression proof.
 */
export const FOCUS_RING =
  "focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-transparent focus-visible:ring-2 focus-visible:ring-ring";

// Where an onboarding hint's label goes (issue 139), from measurements alone: no browser code, so it has tests.
// placeHint is for the four card buttons, placeTabHint for the last hint, on the Profile tab.
//
// The rule, from Alex: any hint that explains a UI element sits next to that element and points at it with an
// arrow ("should be near the actual element, and point to it with an arrow"). So the label sits directly above the
// four buttons, centred on the button it is about, with an arrow whose tip lines up with that button's centre. At
// the two edge buttons the label is pushed back inside the row's edges, and the arrow moves along it so its tip
// still lines up with the button.
//
// While a hint shows, the label may cover card content above the buttons, the IMDb row included (the card still
// shows the rating, and the hint goes with a sort, Got it, or Hide tips). It never covers the buttons or the tab
// bar below them, so every tap still sorts. It also never covers the deck's top row, the Undo toast,
// or the error notice. If it would, the label hides until the next scroll or resize, and the ring on the button
// stays.

/** A rectangle on screen, in CSS pixels from the viewport's top left. */
export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type HintPlacement =
  | {
      kind: "shown";
      /** The label's left and top edges, from the viewport's top left. */
      left: number;
      top: number;
      /** How far along the label's bottom edge the arrow's tip sits, from the label's left edge. */
      arrowX: number;
      /** How far below the label's bottom edge the arrow's tip sits. */
      arrowLength: number;
    }
  /** No clear spot: only the ring shows. */
  | { kind: "hidden" };

export interface HintInput {
  /** The four buttons, in row order. */
  buttons: readonly Box[];
  /** Which button the hint is about. */
  index: number;
  /** The label's measured width and height. */
  width: number;
  height: number;
  /** The highest the label's top may go (below the top safe area). */
  minTop: number;
  /** What the label must stay clear of, besides the buttons: the deck's top row, its Undo toast, and its error notice. */
  keepClear: readonly Box[];
}

/** The arrow's height, from the label's bottom edge to its tip. */
export const ARROW_HEIGHT = 10;
/** The arrow's width at its base. */
export const ARROW_WIDTH = 20;
/** The space between the arrow's tip and the top of the buttons, so the tip stops just above the button's ring. */
export const ARROW_GAP = 5;
/** The label's corner radius: the arrow's base stays on the label's flat bottom edge, inside the corners. */
export const LABEL_RADIUS = 16;
/** The clear space kept between the label and anything it must not cover. */
export const SPOT_GAP = 6;

/** The closest the arrow's tip may sit to either end of the label, so its base clears the rounded corners. */
export const ARROW_INSET = LABEL_RADIUS + ARROW_WIDTH / 2;

function overlaps(a: Box, b: Box, gap: number): boolean {
  return a.right > b.left && a.left < b.right && a.bottom > b.top - gap && a.top < b.bottom + gap;
}

/** The label's box, and its arrow's, for a shown placement. For the walk's checks and the tests. */
export function hintBoxes(p: Extract<HintPlacement, { kind: "shown" }>, input: Pick<HintInput, "width" | "height">) {
  const label: Box = { top: p.top, bottom: p.top + input.height, left: p.left, right: p.left + input.width };
  const tipX = p.left + p.arrowX;
  const arrow: Box = {
    top: label.bottom,
    bottom: label.bottom + p.arrowLength,
    left: tipX - ARROW_WIDTH / 2,
    right: tipX + ARROW_WIDTH / 2,
  };
  return { label, arrow, tip: { x: tipX, y: arrow.bottom } };
}

export function placeHint(input: HintInput): HintPlacement {
  const { buttons, index, width, height } = input;
  const target = buttons[index];
  if (!target || buttons.length === 0) return { kind: "hidden" };

  // The row's edges: the first button's left and the last button's right.
  const rowLeft = Math.min(...buttons.map((b) => b.left));
  const rowRight = Math.max(...buttons.map((b) => b.right));
  const rowTop = Math.min(...buttons.map((b) => b.top));
  const centre = (target.left + target.right) / 2;

  // Centred on the button, then pushed back inside the row's edges. A label wider than the row starts at its left.
  const left = Math.round(Math.max(rowLeft, Math.min(centre - width / 2, rowRight - width)));
  const top = Math.round(rowTop - ARROW_GAP - ARROW_HEIGHT - height);
  const arrowX = centre - left;
  const placement = { kind: "shown" as const, left, top, arrowX, arrowLength: ARROW_HEIGHT };

  // The arrow's base must sit on the flat bottom edge, or it would not look attached. With four buttons in a row
  // this always holds, since the edge buttons' centres sit half a button in from the row's edges.
  if (arrowX < ARROW_INSET || arrowX > width - ARROW_INSET) return { kind: "hidden" };
  if (top < input.minTop) return { kind: "hidden" };

  const { label, arrow } = hintBoxes(placement, input);
  if (buttons.some((b) => overlaps(label, b, 0) || overlaps(arrow, b, 0))) return { kind: "hidden" };
  if (input.keepClear.some((r) => overlaps(label, r, SPOT_GAP))) return { kind: "hidden" };
  return placement;
}

export interface TabHintInput {
  /** The Profile tab, in the tab bar below the four buttons. */
  tab: Box;
  /** The four card buttons, in row order. The label sits above them, exactly where a button hint's label sits. */
  buttons: readonly Box[];
  /** The label's measured width and height. */
  width: number;
  height: number;
  minTop: number;
  keepClear: readonly Box[];
}

/** How far inside the tab's own box its ring is drawn, so the ring keeps off the buttons' row above the tab bar. */
export const TAB_RING_INSET = 4;

/**
 * The Profile tab's hint. The tab sits right under the four buttons, so a label just above the tab would cover the
 * buttons' row. The label sits where a button hint's label sits instead, above the buttons and clear of them, and
 * its arrow runs on down to the tab: its tip is over the tab's centre, just above the tab's ring. The arrow crosses
 * the buttons' row (over the Seen it button on a phone) but takes no taps, so every button still sorts.
 */
export function placeTabHint(input: TabHintInput): HintPlacement {
  const { tab, buttons, width, height } = input;
  if (buttons.length === 0) return { kind: "hidden" };
  const rowLeft = Math.min(...buttons.map((b) => b.left));
  const rowRight = Math.max(...buttons.map((b) => b.right));
  const rowTop = Math.min(...buttons.map((b) => b.top));
  const centre = (tab.left + tab.right) / 2;

  // As for a button: centred on the target, pushed back inside the row's edges. The Profile tab's centre sits
  // nearer the screen's edge than the last button's, so on a narrow phone the arrow would then run onto the
  // label's rounded corner. The label then moves right just enough, as far as the tab's own right edge.
  let left = Math.round(Math.max(rowLeft, Math.min(centre - width / 2, rowRight - width)));
  if (centre - left > width - ARROW_INSET) left = Math.ceil(centre - (width - ARROW_INSET));
  if (left + width > tab.right - TAB_RING_INSET) return { kind: "hidden" };
  const top = Math.round(rowTop - ARROW_GAP - ARROW_HEIGHT - height);
  const arrowX = centre - left;
  const tipY = tab.top + TAB_RING_INSET - 2;
  const placement = { kind: "shown" as const, left, top, arrowX, arrowLength: tipY - (top + height) };

  if (arrowX < ARROW_INSET || arrowX > width - ARROW_INSET) return { kind: "hidden" };
  if (top < input.minTop) return { kind: "hidden" };
  const label: Box = { top, bottom: top + height, left, right: left + width };
  if (buttons.some((b) => overlaps(label, b, 0)) || overlaps(label, tab, 0)) return { kind: "hidden" };
  if (input.keepClear.some((r) => overlaps(label, r, SPOT_GAP))) return { kind: "hidden" };
  return placement;
}

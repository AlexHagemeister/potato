import { describe, expect, test } from "bun:test";
import {
  ARROW_GAP,
  ARROW_HEIGHT,
  ARROW_INSET,
  hintBoxes,
  placeHint,
  placeTabHint,
  SPOT_GAP,
  TAB_RING_INSET,
  type Box,
  type HintInput,
  type HintPlacement,
} from "./placement";

/**
 * The deck's real geometry on a phone `width` by `height` wide: the four buttons (56 tall) centred in the 72px
 * actions row, which sits on the 56px tab bar; the row has 16px side padding and 8px gaps. The label is as wide as
 * the hint layer makes it: the row's inner width, at most 280.
 */
function phone(width: number, height: number, index: number, extra: Partial<HintInput> = {}): HintInput {
  const rowTop = height - 56 - 72;
  const col = (width - 32 - 24) / 4;
  const buttons: Box[] = [0, 1, 2, 3].map((i) => {
    const left = 16 + i * (col + 8);
    return { top: rowTop + 8, bottom: rowTop + 64, left, right: left + col };
  });
  return { buttons, index, width: Math.min(width - 32, 280), height: 92, minTop: 8, keepClear: [], ...extra };
}

function shown(p: HintPlacement) {
  if (p.kind !== "shown") throw new Error("expected the label to show");
  return p;
}

const centreOf = (b: Box) => (b.left + b.right) / 2;
const intersects = (a: Box, b: Box) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;

const SIZES = [
  [320, 568],
  [390, 844],
  [430, 932],
] as const;

describe("placeHint", () => {
  for (const [w, h] of SIZES) {
    for (const index of [0, 1, 2, 3]) {
      test(`${w} by ${h}, button ${index + 1}: the arrow's tip is over the button's centre, the label inside the row`, () => {
        const input = phone(w, h, index);
        const p = shown(placeHint(input));
        const { label, tip } = hintBoxes(p, input);
        expect(tip.x).toBeCloseTo(centreOf(input.buttons[index]!), 6);
        // Inside the row's edges, so inside the screen with the usual 16px margin.
        expect(label.left).toBeGreaterThanOrEqual(16);
        expect(label.right).toBeLessThanOrEqual(w - 16);
        // The arrow's base stays on the label's flat bottom edge, clear of the rounded corners.
        expect(p.arrowX).toBeGreaterThanOrEqual(ARROW_INSET);
        expect(p.arrowX).toBeLessThanOrEqual(input.width - ARROW_INSET);
      });

      test(`${w} by ${h}, button ${index + 1}: the label and its arrow sit just above the buttons and cover none`, () => {
        const input = phone(w, h, index);
        const p = shown(placeHint(input));
        const { label, arrow, tip } = hintBoxes(p, input);
        const buttonTop = input.buttons[0]!.top;
        expect(tip.y).toBe(buttonTop - ARROW_GAP);
        expect(label.bottom).toBe(buttonTop - ARROW_GAP - ARROW_HEIGHT);
        for (const b of input.buttons) {
          expect(intersects(label, b)).toBe(false);
          expect(intersects(arrow, b)).toBe(false);
        }
        // So nothing reaches the tab bar below the buttons either.
        expect(arrow.bottom).toBeLessThan(buttonTop);
      });
    }
  }

  test("a middle button centres the label on it when the row has room", () => {
    // At 430 wide a 280 label fits centred on the second button; at 390 it meets the row's edge first.
    const input = phone(430, 932, 1);
    const p = shown(placeHint(input));
    expect(p.left).toBe(Math.round(centreOf(input.buttons[1]!) - input.width / 2));
  });

  test("the edge buttons push the label back inside the row, and the arrow moves along it", () => {
    const first = phone(390, 844, 0);
    const last = phone(390, 844, 3);
    const a = shown(placeHint(first));
    const b = shown(placeHint(last));
    expect(a.left).toBe(16);
    expect(b.left + last.width).toBe(390 - 16);
    expect(a.arrowX).toBeLessThan(first.width / 2);
    expect(b.arrowX).toBeGreaterThan(last.width / 2);
  });

  test("at 320 wide the label nearly spans the row, and each arrow still points at its own button", () => {
    const tips = [0, 1, 2, 3].map((i) => {
      const input = phone(320, 568, i);
      const p = shown(placeHint(input));
      // 280 wide in a 288 row: it can shift by 8 at most.
      expect(p.left).toBeGreaterThanOrEqual(16);
      expect(p.left).toBeLessThanOrEqual(24);
      return hintBoxes(p, input).tip.x;
    });
    expect(tips).toEqual([0, 1, 2, 3].map((i) => centreOf(phone(320, 568, i).buttons[i]!)));
  });

  test("a label wider than the row starts at the row's left edge", () => {
    const input = phone(320, 568, 3, { width: 400 });
    const p = shown(placeHint(input));
    expect(p.left).toBe(16);
    expect(hintBoxes(p, input).tip.x).toBeCloseTo(centreOf(input.buttons[3]!), 6);
  });

  test("it may cover the card above the buttons, the IMDb row included", () => {
    // A title and an IMDb row just above the buttons are not on its keep-clear list.
    const input = phone(390, 844, 0);
    expect(placeHint(input).kind).toBe("shown");
  });

  test("it hides rather than cover the deck's top row, where the Undo toast shows", () => {
    // Landscape on a small phone: 568 by 320. The top row sits where the label would go.
    const input = phone(568, 320, 1, { keepClear: [{ top: 12, bottom: 100, left: 16, right: 552 }] });
    expect(placeHint(input)).toEqual({ kind: "hidden" });
  });

  test("it hides rather than cover an error notice, and keeps a gap from it", () => {
    const input = phone(390, 844, 2);
    const p = shown(placeHint(input));
    const { label } = hintBoxes(p, input);
    const touching: Box = { top: label.top - 40, bottom: label.top - SPOT_GAP + 1, left: 100, right: 300 };
    expect(placeHint({ ...input, keepClear: [touching] })).toEqual({ kind: "hidden" });
    const clear: Box = { ...touching, bottom: label.top - SPOT_GAP };
    expect(placeHint({ ...input, keepClear: [clear] }).kind).toBe("shown");
  });

  test("something beside the label, not under it, doesn't count", () => {
    const input = phone(390, 844, 0);
    const p = shown(placeHint(input));
    const { label } = hintBoxes(p, input);
    const beside: Box = { top: label.top, bottom: label.bottom, left: label.right + 1, right: 390 };
    expect(placeHint({ ...input, keepClear: [beside] }).kind).toBe("shown");
  });

  test("it hides when there is no room below the top safe area", () => {
    const input = phone(390, 844, 0, { minTop: 800 });
    expect(placeHint(input)).toEqual({ kind: "hidden" });
  });

  test("no buttons, or no such button: hidden", () => {
    expect(placeHint({ ...phone(390, 844, 0), buttons: [] })).toEqual({ kind: "hidden" });
    expect(placeHint(phone(390, 844, 4))).toEqual({ kind: "hidden" });
  });

  test("a pressed button (scaled down a touch) doesn't move the arrow off its centre", () => {
    const input = phone(390, 844, 2);
    const pressed = input.buttons.map((b, i) => (i === 2 ? { top: b.top + 1.4, bottom: b.bottom - 1.4, left: b.left + 2, right: b.right - 2 } : b));
    const p = shown(placeHint({ ...input, buttons: pressed }));
    expect(hintBoxes(p, input).tip.x).toBeCloseTo(centreOf(input.buttons[2]!), 6);
    expect(p.top).toBe(shown(placeHint(input)).top);
  });

  test("never covers a button, across label heights and phone sizes", () => {
    for (let w = 320; w <= 440; w += 10) {
      for (let height = 40; height <= 200; height += 8) {
        for (const index of [0, 1, 2, 3]) {
          const input = phone(w, 844, index, { height });
          const p = placeHint(input);
          if (p.kind === "hidden") continue;
          const { label, arrow } = hintBoxes(p, input);
          for (const b of input.buttons) {
            expect(intersects(label, b) || intersects(arrow, b)).toBe(false);
          }
        }
      }
    }
  });
});

/** The tab bar's Profile tab on the same phone: the last of four equal tabs in the 56px bar at the bottom. */
function profileTab(width: number, height: number): Box {
  return { top: height - 56, bottom: height, left: (width * 3) / 4, right: width };
}

describe("placeTabHint", () => {
  for (const [w, h] of SIZES) {
    test(`${w} by ${h}: the arrow's tip is on the Profile tab's centre, just above its ring`, () => {
      const input = { ...phone(w, h, 0), tab: profileTab(w, h) };
      const p = shown(placeTabHint(input));
      const { tip } = hintBoxes(p, input);
      expect(tip.x).toBeCloseTo((input.tab.left + input.tab.right) / 2, 6);
      expect(tip.y).toBe(input.tab.top + TAB_RING_INSET - 2);
      expect(p.arrowX).toBeGreaterThanOrEqual(ARROW_INSET);
      expect(p.arrowX).toBeLessThanOrEqual(input.width - ARROW_INSET);
    });

    test(`${w} by ${h}: the label sits where a button hint's does, above the buttons, covering none and on screen`, () => {
      const input = { ...phone(w, h, 0), tab: profileTab(w, h) };
      const p = shown(placeTabHint(input));
      const { label } = hintBoxes(p, input);
      expect(p.top).toBe(shown(placeHint(phone(w, h, 3))).top);
      for (const b of input.buttons) expect(intersects(label, b)).toBe(false);
      expect(intersects(label, input.tab)).toBe(false);
      expect(label.left).toBeGreaterThanOrEqual(16);
      expect(label.right).toBeLessThanOrEqual(w - TAB_RING_INSET);
    });
  }

  test("at 320 wide the label moves just past the row's edge so the arrow clears its rounded corner", () => {
    const input = { ...phone(320, 568, 0), tab: profileTab(320, 568) };
    const p = shown(placeTabHint(input));
    expect(p.left + input.width).toBeGreaterThan(320 - 16);
    expect(p.arrowX).toBe(input.width - ARROW_INSET);
  });

  test("it hides rather than cover the deck's top row or an error notice", () => {
    const input = { ...phone(390, 844, 0), tab: profileTab(390, 844) };
    const { label } = hintBoxes(shown(placeTabHint(input)), input);
    expect(placeTabHint({ ...input, keepClear: [{ ...label, left: 100, right: 200 }] })).toEqual({ kind: "hidden" });
  });

  test("no buttons on screen: hidden", () => {
    expect(placeTabHint({ ...phone(390, 844, 0), buttons: [], tab: profileTab(390, 844) })).toEqual({ kind: "hidden" });
  });
});

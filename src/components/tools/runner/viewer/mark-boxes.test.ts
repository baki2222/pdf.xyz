// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { boxesOf, drawMarks, type MarkRect } from "./mark-boxes";

/**
 * One box round each run of marked words on a line, and one ring round what
 * the reader is at (2026-12-28), from the places of the marks alone.
 */

/** `n` marks of 10 px side by side, `gap` px apart, from the left. */
const row = (
  n: number,
  { x = 0, y = 0, gap = 0, ...rest }: Partial<MarkRect> & { gap?: number } = {},
): MarkRect[] =>
  Array.from({ length: n }, (_, i) => ({
    match: 0,
    on: false,
    kind: undefined,
    text: "a",
    angle: 0,
    x: x + i * (10 + gap),
    y,
    width: 10,
    height: 12,
    ...rest,
  }));
const sides = (b: { x: number; width: number }) => [b.x, b.x + b.width];

describe("one box round a run", () => {
  it("letters that are placed one by one have one box, in any order", () => {
    const letters = row(8);
    for (const marks of [letters, [...letters].reverse()]) {
      const { boxes, rings } = boxesOf(marks);
      expect(boxes.map(sides)).toEqual([[0, 80]]);
      expect(rings).toEqual([]);
    }
  });

  it("a wide gap, another line and another match are not one run", () => {
    expect(boxesOf([...row(2), ...row(2, { x: 60 })]).boxes).toHaveLength(2);
    expect(boxesOf([...row(2), ...row(2, { y: 14 })]).boxes).toHaveLength(2);
    expect(
      boxesOf([...row(2), ...row(2, { x: 20, match: 1 })]).boxes,
    ).toHaveLength(2);
    // Health: a word space is no wide gap.
    expect(boxesOf([...row(2), ...row(2, { x: 24 })]).boxes).toHaveLength(1);
  });

  it("a changed word parts the words round it, and a space between two changed words does not", () => {
    const line = [
      ...row(3, { kind: "line" }),
      ...row(2, { x: 30, kind: "removed" }),
      ...row(1, { x: 50, kind: "line", text: " " }),
      ...row(2, { x: 60, kind: "removed" }),
      ...row(3, { x: 80, kind: "line" }),
    ];
    expect(boxesOf(line).boxes.map((b) => [b.kind, ...sides(b)])).toEqual([
      ["line", 0, 30],
      ["removed", 30, 80],
      ["line", 80, 110],
    ]);
  });

  it("text that is turned has its box along it", () => {
    // Read upwards: three letters one above the other, each 12 wide.
    const up = [0, 1, 2].map((i): MarkRect => ({
      ...row(1)[0]!,
      angle: 270,
      x: 100,
      y: 200 - i * 10,
      width: 12,
      height: 10,
    }));
    const [box, ...more] = boxesOf(up).boxes;
    expect(more).toEqual([]);
    // Its own width is along the text; its middle is the middle of the three.
    expect(box!.angle).toBe(270);
    expect(box!.width).toBeCloseTo(30);
    expect(box!.height).toBeCloseTo(12);
    expect(box!.x + box!.width / 2).toBeCloseTo(106);
    expect(box!.y + box!.height / 2).toBeCloseTo(195);
  });

  it("a mark without a place has no box", () => {
    expect(boxesOf(row(2, { width: 0, height: 0 }))).toEqual({
      boxes: [],
      rings: [],
    });
  });
});

describe("the ring", () => {
  const active = (more: Partial<MarkRect>) => row(4, { on: true, ...more });

  it("is one for the whole line, over its changed and its other words", () => {
    const { rings } = boxesOf([
      ...active({ kind: "line" }),
      ...active({ kind: "added", x: 40 }),
      ...active({ kind: "line", x: 80 }),
    ]);
    expect(rings.map(sides)).toEqual([[0, 120]]);
  });

  it("lines too near each other for two rings have one round both", () => {
    const near = boxesOf([...active({}), ...active({ y: 16, x: 20 })]).rings;
    expect(near).toHaveLength(1);
    expect(near[0]).toMatchObject({ x: 0, y: 0, width: 60, height: 28 });
    // Health: with room between them each has its own.
    expect(boxesOf([...active({}), ...active({ y: 24 })]).rings).toHaveLength(
      2,
    );
  });

  it("is thinner on small letters, so their lines keep a ring each", () => {
    // 5 px high and 5.5 apart, as a page on a phone.
    const small = (y: number) => active({ y, height: 5 });
    const { rings } = boxesOf([...small(0), ...small(10.5)]);
    expect(rings.map((r) => [r.y, r.height, r.line])).toEqual([
      [0, 5, 5],
      [10.5, 5, 5],
    ]);
  });

  it("never crosses a box it is not round, whatever joins it on the way", () => {
    // The third line reaches the first two only once they are one ring.
    const { boxes, rings } = boxesOf([
      ...active({ y: 0 }),
      ...active({ y: 14, x: 60 }),
      ...active({ y: 28 }),
    ]);
    const room = 4;
    for (const r of rings)
      for (const b of boxes) {
        const apart =
          b.x >= r.x + r.width + room ||
          b.x + b.width <= r.x - room ||
          b.y >= r.y + r.height + room ||
          b.y + b.height <= r.y - room;
        const within =
          b.x >= r.x &&
          b.x + b.width <= r.x + r.width &&
          b.y >= r.y &&
          b.y + b.height <= r.y + r.height;
        expect(apart || within).toBe(true);
      }
    expect(rings.length).toBeGreaterThan(0);
  });
});

describe("what is drawn", () => {
  /** An element that stands at `left, top` and is `width` by `height`. */
  const at = (
    tag: string,
    left: number,
    top: number,
    width: number,
    height: number,
  ) => {
    const el = document.createElement(tag);
    vi.spyOn(el, "getBoundingClientRect").mockReturnValue(
      new DOMRect(left, top, width, height),
    );
    return el;
  };

  it("is as high as its text item, which no browser rounds, in shares of the page", () => {
    const host = at("div", 100, 50, 200, 400);
    const text = at("span", 110, 60, 80, 4.6);
    const mark = at("mark", 120, 59, 20, 5);
    text.append(mark);
    const place = { el: mark, match: 0, on: true, kind: "added" };
    drawMarks(host, [place]);
    const [box, ring, ...more] = [...host.children] as HTMLElement[];
    expect(more).toEqual([]);
    expect(box!.dataset.markBox).toBe("added");
    expect(ring!.dataset.markRing).toBeDefined();
    for (const el of [box!, ring!]) {
      expect(Number.parseFloat(el.style.left)).toBeCloseTo(10);
      expect(Number.parseFloat(el.style.top)).toBeCloseTo(2.5);
      expect(Number.parseFloat(el.style.width)).toBeCloseTo(10);
      expect(Number.parseFloat(el.style.height)).toBeCloseTo(1.15);
      expect(Number.parseFloat(el.style.fontSize)).toBeCloseTo(4.6);
    }
    // Drawn again, it is there once.
    drawMarks(host, [place]);
    expect(host.children).toHaveLength(2);
  });

  it("goes by the width of its text item where the text is turned", () => {
    const host = at("div", 0, 0, 100, 100);
    const text = at("span", 10, 10, 4.6, 80);
    text.style.setProperty("--rotate", "-90deg");
    const mark = at("mark", 9, 30, 5, 20);
    text.append(mark);
    drawMarks(host, [{ el: mark, match: 0, on: false, kind: undefined }]);
    const { style } = host.children[0] as HTMLElement;
    expect(Number.parseFloat(style.width)).toBeCloseTo(20);
    expect(Number.parseFloat(style.height)).toBeCloseTo(4.6);
    expect(style.transform).toBe("rotate(270deg)");
  });
});

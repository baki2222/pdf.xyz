/**
 * `fontkit@2` ships no types (and there is no `@types/fontkit` for v2), so the
 * surface we actually use is declared here rather than cast away at each call.
 *
 * Deliberately narrow: only the members `unicode-font.ts`,
 * `fontkit-by-script.ts` and the guards touch.
 * A wider guess would be a claim about a library we did not check — and the
 * whole reason this dependency exists is that the recommended one silently
 * mis-encoded fonts. What is written here is what was exercised.
 */
declare module "fontkit" {
  export interface FontkitGlyph {
    readonly id: number;
    readonly codePoints: number[];
    readonly advanceWidth: number;
    readonly path: {
      readonly commands: unknown[];
      readonly bbox: {
        readonly width: number;
        readonly height: number;
        readonly minX: number;
        readonly minY: number;
        readonly maxX: number;
        readonly maxY: number;
      };
    };
  }

  /** One shaped line. `advanceWidth` is summed from `positions` when read. */
  export interface FontkitRun {
    readonly glyphs: FontkitGlyph[];
    readonly positions: {
      readonly xAdvance: number;
      readonly yAdvance: number;
      readonly xOffset: number;
      readonly yOffset: number;
    }[];
    readonly advanceWidth: number;
  }

  export interface FontkitFont {
    readonly postscriptName: string;
    readonly numGlyphs: number;
    readonly unitsPerEm: number;
    /** The font's header, whose box every glyph of the face fits in. */
    readonly head: {
      readonly xMin: number;
      readonly yMin: number;
      readonly xMax: number;
      readonly yMax: number;
    };
    /** Every code point the cmap maps, as reported by the font itself. */
    readonly characterSet: number[];
    hasGlyphForCodePoint(codePoint: number): boolean;
    /** The cmap's glyph for one code point (`radical-glyph-measure.ts`). */
    glyphForCodePoint(codePoint: number): FontkitGlyph;
    /** Shapes `text` — GSUB, reordering, the lot — into positioned glyphs. */
    layout(
      text: string,
      features?: unknown,
      script?: string,
      language?: string,
      direction?: string,
    ): FontkitRun;
    /** The font's one object for `id`; `codePoints` count only the first time. */
    getGlyph(id: number, codePoints?: number[]): FontkitGlyph;
    createSubset(): {
      includeGlyph(glyph: FontkitGlyph | number): number;
      encode(): Uint8Array;
    };
  }

  /**
   * What `create` returns for a `.ttc`: every face in the collection
   * (`radical-glyph-measure.ts`, which narrows by `"fonts" in`).
   */
  export interface FontkitCollection {
    readonly fonts: FontkitFont[];
  }

  export function create(bytes: Uint8Array): FontkitFont;
  export function openSync(path: string): FontkitFont;

  const fontkit: {
    create: typeof create;
    openSync: typeof openSync;
  };
  export default fontkit;
}

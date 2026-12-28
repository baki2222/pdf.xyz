import type {
  DrawingPrinter,
  PrintedDrawing,
  SoundInspection,
} from "@/lib/workers/svg-to-pdf/render";
import { SPARE_POINTS } from "@/lib/workers/svg-to-pdf/layout";

/**
 * SVG to PDF's printer played without a browser: a sheet a little larger than
 * the page, as Chromium prints it, with one dark box.
 * `is` says what else the browser would have found in each drawing.
 */
export function playedDrawingPrinter(
  is: (
    text: string,
    index: number,
  ) => Partial<Omit<PrintedDrawing, "inspection">> & {
    inspection?: Partial<SoundInspection>;
    paint?: "ink" | "white" | "nothing";
  } = () => ({}),
): DrawingPrinter & { printed: string[] } {
  const printed: string[] = [];
  return {
    printed,
    print: async (drawings, place, run) => {
      const { PDFDocument, rgb } = await import("pdf-lib");
      return Promise.all(
        drawings.map(async (text, index) => {
          run?.started?.(index);
          printed.push(text);
          const { inspection, paint = "ink", ...rest } = is(text, index);
          const side = (name: string, otherwise: number) =>
            Number(new RegExp(` ${name}="([\\d.]+)"`).exec(text)?.[1]) ||
            otherwise;
          const width = side("width", 200);
          const height = side("height", 100);
          const layout = place(width, height, inspection?.pixels ?? false);
          const doc = await PDFDocument.create();
          const sheet = [
            layout.page.width + SPARE_POINTS,
            layout.page.height + SPARE_POINTS,
          ] as const;
          const page = doc.addPage([...sheet]);
          if (paint !== "nothing")
            page.drawRectangle({
              x: layout.box.x,
              y: sheet[1] - layout.box.y - layout.box.height,
              width: layout.box.width,
              height: layout.box.height,
              color: paint === "ink" ? rgb(0, 0.2, 0.4) : rgb(1, 1, 1),
            });
          return {
            ok: true as const,
            drawing: {
              inspection: {
                ok: true,
                width,
                height,
                links: {
                  pictures: [],
                  drawings: [],
                  stylesheets: [],
                  pages: [],
                },
                fonts: [],
                patterns: false,
                effects: false,
                animated: false,
                scripted: false,
                pixels: false,
                steady: false,
                textInEffects: false,
                joinedLetters: false,
                ...inspection,
              } as SoundInspection,
              layout,
              replacedFonts: [],
              look: "ink" as const,
              zoom: 1,
              pdf: await doc.save(),
              ...rest,
            },
          };
        }),
      );
    },
  };
}

/** A small SVG with a size in px and one word. */
export const smallSvg = (width = 200, height = 100, word = "Plan") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><path d="M0 0h9v9z"/><text>${word}</text></svg>`;

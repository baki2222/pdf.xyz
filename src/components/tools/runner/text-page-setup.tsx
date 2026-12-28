"use client";

/**
 * Text to PDF's page setup — Page size, Orientation, Text size, Margins — shared by
 * the editor and the batch, so several files get the page one file would.
 * Every chip comes from `@/lib/pdf/text-page-options`, the table the engine
 * draws from, so the chips cannot offer a page the engine does not make.
 */
import {
  TEXT_FONT_SIZES,
  TEXT_MARGINS,
  TEXT_ORIENTATIONS,
  TEXT_PAGE_SETUP_LABELS,
  TEXT_PAGE_SIZES,
  type TextPageOptions,
  type TextPageSizeId,
} from "@/lib/pdf/text-page-options";
import { inches } from "@/lib/pdf/page-geometry";
import { ChipButton, RunnerSection } from "./runner-kit";

/** The paper alone: Markdown to PDF's one page setting (2026-12-28). */
export function PageSizeChips({
  value,
  onChange,
  disabled,
}: {
  value: TextPageSizeId;
  onChange: (next: TextPageSizeId) => void;
  disabled?: boolean;
}) {
  return (
    <RunnerSection title={TEXT_PAGE_SETUP_LABELS.pageSize}>
      <div className="flex flex-wrap gap-2">
        {TEXT_PAGE_SIZES.map((size) => (
          <ChipButton
            key={size.id}
            onClick={() => onChange(size.id)}
            disabled={disabled}
            active={size.id === value}
            title={`${inches(size.size.width)} × ${inches(size.size.height)} in`}
          >
            {size.label}
          </ChipButton>
        ))}
      </div>
    </RunnerSection>
  );
}

export function TextPageSetup({
  value,
  onChange,
  disabled,
}: {
  value: TextPageOptions;
  onChange: (next: Partial<TextPageOptions>) => void;
  disabled?: boolean;
}) {
  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <PageSizeChips
        value={value.pageSize}
        onChange={(pageSize) => onChange({ pageSize })}
        disabled={disabled}
      />
      <RunnerSection title={TEXT_PAGE_SETUP_LABELS.orientation}>
        <div className="flex flex-wrap gap-2">
          {TEXT_ORIENTATIONS.map((o) => (
            <ChipButton
              key={o.id}
              onClick={() => onChange({ orientation: o.id })}
              disabled={disabled}
              active={o.id === value.orientation}
            >
              {o.label}
            </ChipButton>
          ))}
        </div>
      </RunnerSection>
      <RunnerSection title={TEXT_PAGE_SETUP_LABELS.fontSize}>
        <div className="flex flex-wrap gap-2">
          {TEXT_FONT_SIZES.map((size) => (
            <ChipButton
              key={size}
              onClick={() => onChange({ fontSize: size })}
              disabled={disabled}
              active={size === value.fontSize}
              title={`${size}-point text`}
            >
              {`${size} pt`}
            </ChipButton>
          ))}
        </div>
      </RunnerSection>
      <RunnerSection title={TEXT_PAGE_SETUP_LABELS.margin}>
        <div className="flex flex-wrap gap-2">
          {TEXT_MARGINS.map((m) => (
            <ChipButton
              key={m.id}
              onClick={() => onChange({ margin: m.id })}
              disabled={disabled}
              active={m.id === value.margin}
              title={`${inches(m.points)} in on every side`}
            >
              {m.label}
            </ChipButton>
          ))}
        </div>
      </RunnerSection>
    </div>
  );
}

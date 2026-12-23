import { TEXT_BUTTON } from "./runner/runner-kit";

const CONTROLS = "input,select,textarea,button";

/**
 * Under Run while the worker is still proving what it offers, and then, when
 * an answer adds something to this page (`worker-recheck.ts`), the button that
 * shows it. The options come in above Run, so they come when they are asked
 * for, and the focus goes to the first of them.
 */
export default function WorkerProvingNote({
  update,
}: {
  update: (() => void) | null;
}) {
  return (
    <p role="status" className="text-muted text-sm leading-relaxed">
      {update ? (
        <>
          Our server now offers more for this tool.{" "}
          <button
            type="button"
            className={TEXT_BUTTON}
            onClick={(event) => {
              const panel = event.currentTarget.closest("[data-worker-panel]")!;
              const all = () => [
                ...panel.querySelectorAll<HTMLElement>(CONTROLS),
              ];
              const had = new Set(all());
              update();
              // After the page has drawn them. With none new, the next stop.
              setTimeout(() => {
                const now = all();
                const to = now.find((el) => !had.has(el)) ?? now.at(-1);
                if (panel.isConnected) to?.focus();
              });
            }}
          >
            Update this page
          </button>
        </>
      ) : (
        "Our server has just restarted. You can use this tool now; some of its options may appear in a few minutes."
      )}
    </p>
  );
}

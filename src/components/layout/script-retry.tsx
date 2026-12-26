/**
 * Asks again for a script of the page's first load that did not arrive.
 *
 * WHY. The browser asks for each `<script async>` in the HTML once. When one
 * request failed, webpack went on waiting for that file, React never took the
 * page, and nothing said so: the page looked finished, and no click or file did
 * anything until a reload. Measured 2026-12-27 on Merge PDF with one request
 * refused once: 9 of the 10 scripts left the page dead that way
 * (`e2e/first-load-retry.spec.ts` refuses each in turn). It was first seen as a
 * test that failed once in hundreds of page loads.
 *
 * It is inline, in the head, so as to be there before the files are. React
 * writes their tags above it, though, and a request refused within a few
 * milliseconds was over before the browser had read this far (4 of 800 loads
 * with one request in ten refused). So once the page has loaded it also looks
 * for a file whose timing entry says that no good answer came. A browser that
 * does not tell the answer (Safari) is left alone: webpack's own file must not
 * run twice. The first version asked for the size, which Safari's engine gives
 * as 0 for a file from its cache too, so that a second visit ran all of them
 * again.
 *
 * The listener is on the way down, so a failure is kept from webpack until the
 * last try: webpack may already wait on the failed tag, or find it by its
 * address later, and its handlers move to the new one.
 *
 * Only the tags with an `async` attribute are its business: those are React's.
 * A part that the code itself imports later has its own message and "Try again"
 * (`tools/lazy-part.tsx`, `ErrorBoundary`), and webpack's tags have no such
 * attribute.
 *
 * After the last try the tag is taken away, so that webpack, if it has not
 * looked yet, asks once more itself and hears of the failure. If React is not
 * on the page by then, the visitor is told, with a button to reload (which also
 * finds a file that a deploy has renamed).
 *
 * It is text in the page, so no import and no closing script tag may be in it.
 * `script-retry.test.tsx` runs it.
 */

/** What the page says when a script never came. */
export const FIRST_LOAD_NOTE =
  "Part of this page did not load, so its buttons may not work.";
export const FIRST_LOAD_RELOAD = "Reload the page";

/** How long to wait before each new try, in ms. */
export const SCRIPT_RETRY_WAITS = [500, 2000, 5000] as const;

const NOTE =
  "bg-invert text-fg-invert fixed inset-x-0 bottom-0 z-[100] p-3 text-center text-sm";
const RELOAD = "p-2 font-semibold underline underline-offset-2";

/*
 * n: failures by address. w: the waits. o: is this tag ours, with a file? f: a
 * tag's file did not come; true when it will be asked for again. s: that tag,
 * u its address, c how often it has failed. t: the new tag. m: the note, b its
 * button.
 */
export const SCRIPT_RETRY = `(()=>{let n={},w=${JSON.stringify(SCRIPT_RETRY_WAITS)},d=document,m,
o=s=>s.tagName=="SCRIPT"&&s.hasAttribute("async")&&s.src.startsWith(location.origin+"/_next/static/"),
f=s=>{let u=s.src,c=n[u]=(n[u]||0)+1,b;
if(c<=w.length)return setTimeout(()=>{let t=d.createElement("script");
for(let a of s.attributes)t.setAttribute(a.name,a.value);
t.onload=s.onload;t.onerror=s.onerror;s.replaceWith(t)},w[c-1]),true;
s.remove();
if(m||Object.keys(d).some(k=>k.startsWith("__reactContainer$")))return;
m=d.createElement("p");b=d.createElement("button");
m.role="alert";m.className="${NOTE}";b.className="${RELOAD}";
b.textContent="${FIRST_LOAD_RELOAD}";b.onclick=()=>location.reload();
m.append("${FIRST_LOAD_NOTE} ",b);d.body.append(m)};
addEventListener("error",e=>{o(e.target)&&f(e.target)&&e.stopImmediatePropagation()},true);
addEventListener("load",()=>{for(let s of [...d.scripts]){let r=performance.getEntriesByName(s.src);
o(s)&&!n[s.src]&&r.length&&r.every(x=>x.responseStatus===0||x.responseStatus>399)&&f(s)}})})()`;

export function ScriptRetry() {
  return <script dangerouslySetInnerHTML={{ __html: SCRIPT_RETRY }} />;
}

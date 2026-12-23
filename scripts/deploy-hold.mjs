/**
 * Hold a release until the public site serves it:
 *
 *   node scripts/deploy-hold.mjs --web=<BUILD_ID> --worker=<fingerprint>
 *
 * `.github/workflows/publish.yml` runs this after it has asked for the deploy.
 * Two things are waited for, both read off https://pdf.xyz: the web build's
 * own manifest, and the worker's build in its heartbeat.
 *
 * The worker takes longer, and in two parts: its host pulls the new image,
 * then the new container starts. A release that changes the image's system
 * packages pulled for 5 minutes on 2026-12-23, and the 10 minutes the hold
 * then allowed ended before the worker had said anything. So it allows
 * {@link LIMIT_MINUTES}, and says which part it is in: until the old worker
 * goes quiet, its build is what the site names.
 *
 * Since that day the new worker takes jobs, and names its build, while it
 * still proves what it can do. The hold then waits for those proofs as well,
 * so that a release is not called done before they have answered. They do not
 * decide whether it is live: one that is late or says no is a warning. What
 * does decide it is that the new worker is still there: it now names its build
 * before the proofs, so one answer from it does not say that it stayed up.
 * A heartbeat is read as fresh for 45 seconds, so a worker that is started
 * again at once leaves no gap to see. Its list of open proofs gives it away:
 * within one run that list only gets shorter.
 */
import { pathToFileURL } from "node:url";

const SITE = "https://pdf.xyz";
export const LIMIT_MINUTES = 25;
export const PROOFS_MINUTES = 15;
/** "No worker" for this long is a worker that left; once is a queue that was slow. */
export const GONE_MINUTES = 1;
/** Whatever it is waiting for, it ends. */
const LAST_MINUTE = LIMIT_MINUTES + PROOFS_MINUTES + GONE_MINUTES;
const ASK_EVERY_MS = 10_000;

/** What each answer means for the release, in the log's words. */
export const STAGES = {
  // For a moment, while the web tier is replaced as well.
  unread: "the site's operations page could not be read",
  pulling:
    "the old worker still answers: the new image is being pulled, or the old worker is finishing its job",
  starting:
    "no worker answers: the old one has stopped, and the new one is starting (or its image is still being pulled)",
  proving: "the new worker takes jobs and is still proving what it can do",
  done: "the new worker has proved what it can do",
};

/**
 * Where the worker's release is, from `/api/worker/operations`' body.
 * @param {unknown} body the parsed JSON, or null when it could not be read
 * @param {string} fingerprint
 * @returns {{ stage: keyof typeof STAGES, detail: string, health: string, open: number }}
 *   `open`: how many proofs it still names as running.
 */
export function workerStage(body, fingerprint) {
  const row = body?.subsystems?.find?.((s) => s.id === "worker-capability");
  const detail = String(row?.detail ?? "");
  const health = String(row?.health ?? "");
  const running = /Running build ([0-9a-f]{12})/.exec(detail)?.[1];
  const stage = !row
    ? "unread"
    : running === undefined
      ? health === "unknown"
        ? "starting"
        : "pulling"
      : running !== fingerprint
        ? "pulling"
        : detail.includes("still proving")
          ? "proving"
          : "done";
  const list = /still proving: (.*?)\. It takes jobs/.exec(detail)?.[1];
  return { stage, detail, health, open: list ? list.split(", ").length : 0 };
}

/** A request that hangs is one that did not answer. */
const soon = () => ({ signal: AbortSignal.timeout(15_000) });

const site = {
  /** @param {string} id */
  webServes: (id) =>
    fetch(`${SITE}/_next/static/${id}/_buildManifest.js`, soon())
      .then((res) => res.ok)
      .catch(() => false),
  operations: () =>
    fetch(`${SITE}/api/worker/operations`, soon())
      .then((res) => (res.ok ? res.json() : null))
      .catch(() => null),
};

/** @returns {Promise<number>} the exit status */
export async function hold({
  web,
  worker,
  ask = site,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = console.log,
}) {
  const from = now();
  const minutes = () => (now() - from) / 60_000;
  const at = () => `t=${Math.round((now() - from) / 1000)}s`;
  let webOk = false;
  let said = "";
  /** Since when the new worker has answered, in one run of it. */
  let liveAt = null;
  /** Since when no worker has answered. */
  let goneFrom = null;
  /** The proofs that were open at its last answer. */
  let lastOpen = Infinity;
  for (;;) {
    if (!webOk && (await ask.webServes(web))) {
      webOk = true;
      log(`web serves BUILD_ID ${web} (${at()})`);
    }
    const { stage, detail, health, open } = workerStage(
      await ask.operations(),
      worker,
    );
    // A page that cannot be read for a moment takes nothing back. The old
    // worker's name does, and so does no name at all for a minute.
    const again = stage === "proving" && open > lastOpen;
    if (stage === "proving") lastOpen = open;
    if (stage === "starting") goneFrom ??= minutes();
    else if (stage !== "unread") goneFrom = null;
    if (again) {
      liveAt = null;
      log(`worker: it has started again, and proves everything anew (${at()})`);
    } else if (stage === "proving" || stage === "done") liveAt ??= minutes();
    else if (
      stage === "pulling" ||
      (goneFrom !== null && minutes() - goneFrom >= GONE_MINUTES)
    )
      liveAt = null;
    const late = liveAt !== null && minutes() - liveAt > PROOFS_MINUTES;
    if (stage !== said) log(`worker: ${STAGES[stage]} (${at()})`);
    said = stage;

    if (webOk && stage === "done") {
      if (health !== "ok") log(`::warning::the new worker is live. ${detail}`);
      return 0;
    }
    if (webOk && late && stage === "proving") {
      log(
        `::warning::both tiers are live, but the worker's proofs have not all answered in ${PROOFS_MINUTES} minutes. ${detail}`,
      );
      return 0;
    }
    // Past the limit, only a worker that is still proving is waited for, and
    // one that has only just gone quiet.
    const waiting =
      webOk &&
      liveAt !== null &&
      (!late || stage === "starting") &&
      minutes() < LAST_MINUTE;
    if (minutes() > LIMIT_MINUTES && !waiting) {
      const missing = [
        ...(webOk ? [] : ["the web build is not served"]),
        ...(again ? ["the new worker does not stay up"] : []),
        ...(stage === "proving" || stage === "done"
          ? []
          : [`build ${worker} does not answer; ${STAGES[stage]}`]),
      ];
      log(
        `::error::the release did not reach the site in ${LIMIT_MINUTES} minutes: ${missing.join("; ")}. ${detail}`,
      );
      return 1;
    }
    await sleep(ASK_EVERY_MS);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const arg = (name) =>
    process.argv.find((a) => a.startsWith(`--${name}=`))?.split("=")[1] ?? "";
  const web = arg("web");
  const worker = arg("worker");
  // A wait for a malformed value would report a parsing bug as a failed deploy.
  if (!/^[A-Za-z0-9_-]+$/.test(web) || !/^[0-9a-f]{12}$/.test(worker)) {
    console.log(`::error::unusable identities (web=${web} worker=${worker})`);
    process.exit(1);
  }
  process.exit(await hold({ web, worker }));
}

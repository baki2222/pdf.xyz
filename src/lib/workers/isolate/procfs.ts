/**
 * What Linux says about a child and the processes it started. The worker is
 * Linux; anywhere else each question answers "nothing known".
 */
import { readFileSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";

/** The fields of `/proc/<pid>/stat` from `state` (field 3) on. */
function fieldsOf(stat: string): string[] {
  // The name (field 2) is in parentheses and may hold spaces and ")".
  return stat
    .slice(stat.lastIndexOf(")") + 1)
    .trim()
    .split(/\s+/);
}

/**
 * When `pid` started, in clock ticks since the host's boot, or null when it
 * is not running. With the pid it names one process for good: a pid is used
 * again after a container restarts, the pair is not.
 */
export function startedAt(pid: number): string | null {
  try {
    return fieldsOf(readFileSync(`/proc/${pid}/stat`, "utf8"))[19] ?? null;
  } catch {
    return null;
  }
}

/**
 * The processes `leader` started that are still there, itself left out: those
 * in its group, and those that left the group but still have a parent here.
 * One that has ended but was not waited for is still there.
 */
export async function helpersOf(leader: number): Promise<number[]> {
  const seen: { pid: number; parent: number; group: number }[] = [];
  const names = await readdir("/proc").catch(() => []);
  await Promise.all(
    names
      .filter((name) => /^\d+$/.test(name))
      .map(async (name) => {
        const stat = await readFile(`/proc/${name}/stat`, "utf8").catch(
          () => null,
        );
        if (stat === null) return;
        const [, parent, group] = fieldsOf(stat);
        seen.push({
          pid: Number(name),
          parent: Number(parent),
          group: Number(group),
        });
      }),
  );
  const ours = new Set([leader]);
  for (let size = 0; size !== ours.size;) {
    size = ours.size;
    for (const { pid, parent, group } of seen)
      if (group === leader || ours.has(parent)) ours.add(pid);
  }
  ours.delete(leader);
  return [...ours];
}

/**
 * End everything this process started and that is still there, on the way
 * out: a proof that was running at a stop leaves a browser, and nobody waits
 * for its answer. Asked more than once, because a process that is being ended
 * can still have started another.
 */
export async function endHelpers(): Promise<void> {
  for (let round = 0; round < 5; round++) {
    const helpers = await helpersOf(process.pid);
    if (helpers.length === 0) return;
    for (const pid of helpers)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Gone already.
      }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/**
 * The processes that have ended and were never waited for, as "pid (name)":
 * they stay in the table until the container restarts, and it is finite.
 */
export async function uncollected(): Promise<string[]> {
  const names = await readdir("/proc").catch(() => []);
  const ended = await Promise.all(
    names
      .filter((name) => /^\d+$/.test(name))
      .map(async (name) => {
        const stat = await readFile(`/proc/${name}/stat`, "utf8").catch(
          () => null,
        );
        if (stat === null || fieldsOf(stat)[0] !== "Z") return [];
        return [stat.slice(0, stat.lastIndexOf(")") + 1)];
      }),
  );
  return ended.flat();
}

/** The resident memory of `pids` together, in MB. */
export async function residentMb(pids: readonly number[]): Promise<number> {
  const each = await Promise.all(
    pids.map(async (pid) => {
      const status = await readFile(`/proc/${pid}/status`, "utf8").catch(
        () => "",
      );
      return Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1] ?? 0) / 1024;
    }),
  );
  return each.reduce((sum, mb) => sum + mb, 0);
}

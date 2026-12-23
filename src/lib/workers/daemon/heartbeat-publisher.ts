/**
 * The daemon's heartbeat publisher: the runtime facts it reads plus the
 * capabilities it PROVES (`./proved-capabilities`), composed into one
 * publisher. Lives here, not in `scripts/worker-daemon.ts`, so the one
 * decision that matters — a readiness probe never proves, and publishes only
 * proofs THIS container's daemon wrote — is a tested function and not a
 * branch in a CLI shell.
 */
import {
  createHeartbeatPublisher,
  type HeartbeatCapabilities,
  type HeartbeatMode,
  type HeartbeatPublisher,
  type HeartbeatRedisDeps,
} from "@/lib/workers/heartbeat";
import { emptyCapabilities } from "@/lib/workers/heartbeat/capabilities";
import type { DaemonMode } from "./args";
import {
  resolveProvedCapabilities,
  type ProvedKey,
  type Provers,
  type ProvedSource,
} from "./proved-capabilities";
import {
  createWarmStart,
  type WarmStart,
  type WarmStartOptions,
} from "./warm-start";

type Env = Record<string, string | undefined>;

/** What the runtime reports without running work: everything a proof does not. */
export type RuntimeCapabilities = Omit<HeartbeatCapabilities, ProvedKey>;

export interface DaemonHeartbeatOptions {
  readonly mode: DaemonMode;
  readonly heartbeatMode: HeartbeatMode;
  readonly env: Env;
  readonly runtime: RuntimeCapabilities;
  readonly release?: string;
  /** The image's build fingerprint; without one nothing can be cached. */
  readonly fingerprint?: string;
  /** {@link containerRunStamp}'s answer for this process. */
  readonly run: string | null;
  /** Cache directory; defaults to `os.tmpdir()` (container-local). */
  readonly dir?: string;
  readonly provers?: Provers;
  readonly deps?: HeartbeatRedisDeps;
  /**
   * Prove beside the jobs instead of before them (`./warm-start`): nothing
   * is proved when this returns, and every beat says what is proved by then.
   */
  readonly beside?: Pick<WarmStartOptions, "log" | "limitMs" | "yieldMs">;
}

export interface DaemonHeartbeat {
  readonly publisher: HeartbeatPublisher;
  readonly proofs: {
    readonly source: ProvedSource;
    readonly cacheWritten?: boolean;
  };
  /** Only with `beside`: the proofs, not started. */
  readonly warm?: WarmStart;
}

export async function buildDaemonHeartbeat(
  opts: DaemonHeartbeatOptions,
): Promise<DaemonHeartbeat> {
  const key =
    opts.fingerprint !== undefined
      ? { fingerprint: opts.fingerprint, run: opts.run }
      : null;
  const spec = {
    mode: opts.heartbeatMode,
    ...(opts.release !== undefined ? { release: opts.release } : {}),
    ...(opts.fingerprint !== undefined
      ? { fingerprint: opts.fingerprint }
      : {}),
    ...(opts.deps !== undefined ? { deps: opts.deps } : {}),
  };
  if (opts.beside) {
    const warm = createWarmStart({
      ...opts.beside,
      env: opts.env,
      key,
      ...(opts.dir !== undefined ? { dir: opts.dir } : {}),
      ...(opts.provers !== undefined ? { provers: opts.provers } : {}),
    });
    const current = () => {
      const { proved, pending, failed } = warm.now();
      return {
        capabilities: { ...emptyCapabilities(), ...opts.runtime, ...proved },
        pending,
        failed,
      };
    };
    return {
      proofs: { source: "none" },
      warm,
      publisher: createHeartbeatPublisher(opts.env, {
        ...spec,
        ...current(),
        current,
      }),
    };
  }
  const resolved = await resolveProvedCapabilities({
    mode: opts.mode,
    env: opts.env,
    key,
    ...(opts.dir !== undefined ? { dir: opts.dir } : {}),
    ...(opts.provers !== undefined ? { provers: opts.provers } : {}),
  });
  const proofs = {
    source: resolved.source,
    ...(resolved.cacheWritten !== undefined
      ? { cacheWritten: resolved.cacheWritten }
      : {}),
  };
  if (resolved.capabilities === null) {
    // Cold readiness probe: no proof from this image in this container yet.
    // A beat now would overwrite the daemon's record (one key per role) with
    // values nobody proved, so nothing is published — the daemon's beat stands.
    const inner = createHeartbeatPublisher(opts.env, {
      ...spec,
      capabilities: emptyCapabilities(),
    });
    return {
      proofs,
      publisher: {
        capability: inner.capability,
        async beat() {
          return inner.capability.enabled
            ? { published: false, reason: "unproven" }
            : { published: false, reason: "disabled" };
        },
      },
    };
  }
  const capabilities: HeartbeatCapabilities = {
    ...opts.runtime,
    ...resolved.capabilities,
  };
  return {
    proofs,
    publisher: createHeartbeatPublisher(opts.env, { ...spec, capabilities }),
  };
}

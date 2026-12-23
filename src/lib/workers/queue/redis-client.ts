/**
 * A minimal, typed **Redis REST** transport (Upstash Redis REST and compatible
 * HTTP gateways) — the queue counterpart of the S3 signer: the one place that
 * actually speaks to the broker over the network.
 *
 * The REST protocol is simple: a command is a JSON array of arguments POSTed to
 * the base URL (`["SET","k","v","EX","60"]`), authenticated with a bearer token,
 * and the reply is `{ "result": … }` or `{ "error": … }`. A transaction posts an
 * array of such commands to `/multi-exec` and runs them atomically (MULTI/EXEC),
 * returning one reply per command. That is the entire surface this client needs.
 *
 * Security posture: the token is sent only as the `Authorization` header and is
 * **never** placed in a URL, a thrown error, or a returned value. Every failure —
 * a network error, a non-2xx status, a malformed body, or a Redis-level error —
 * collapses to a typed `{ ok: false }` with a short, secret-free reason, which the
 * provider maps to an honest `unavailable`. The transport is injectable, so tests
 * drive it with an in-memory fake and never touch a real network.
 *
 * Every request has a time limit (see {@link REDIS_READ_LIMIT_MS}). Giving up on
 * an answer does not undo what was asked: after `timed_out` the broker may or may
 * not have done it, so every caller that CHANGES something has to be safe both
 * ways (`../executor/executor.lost-answers.test.ts` breaks each call in turn).
 */

/** A Redis reply value: RESP types map to these JSON shapes over REST. */
export type RedisValue = string | number | null | RedisValue[];

/** A command argument. Numbers are stringified (Redis values are bulk strings). */
export type RedisArg = string | number;

/** A typed transport result: a value, or a secret-free failure reason. */
export type RedisResult<T> =
  { ok: true; value: T } | { ok: false; error: string };

/**
 * The minimal HTTP response shape the client needs — deliberately not the DOM
 * `Response` type, so tests inject a stub without the DOM lib and the module
 * never assumes a browser `fetch`.
 */
export interface RedisHttpResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

export interface RedisRequestInit {
  method: "POST";
  headers: Record<string, string>;
  body: string;
  /** Aborted when the request's time is up, so the socket is let go as well. */
  signal: AbortSignal;
}

/** Transport for a REST command; defaults to the global `fetch`. */
export type RedisFetch = (
  url: string,
  init: RedisRequestInit,
) => Promise<RedisHttpResponse>;

export interface RedisClientOptions {
  baseUrl: string;
  /** SECRET — the bearer token. Sent only as a header; never logged or returned. */
  token: string;
  fetchImpl?: RedisFetch;
  /** Tests only: a shorter wait than the limits below. */
  limitsMs?: { read: number; write: number };
}

/** The typed Redis command surface the queue provider is built on. */
export interface RedisClient {
  /** Run one command and return its reply. */
  command(args: RedisArg[]): Promise<RedisResult<RedisValue>>;
  /** Run commands atomically (MULTI/EXEC); returns one reply per command. */
  transaction(commands: RedisArg[][]): Promise<RedisResult<RedisValue[]>>;
}

/** One `{ result } | { error }` envelope from the REST API. */
interface RedisEnvelope {
  result?: RedisValue;
  error?: string;
}

/**
 * How long one request may take, to the end of its body.
 *
 * Without a limit a gateway that accepts the connection and never answers held
 * the worker for undici's own five minutes a request: no heartbeat, no new job,
 * and a lease that lapsed under a running one.
 *
 * A healthy answer takes milliseconds, and well under a second across regions
 * with a new connection, so both are far above any answer worth waiting for. A
 * read can be asked again, so it gets the shorter one. A write whose answer is
 * given up on costs its caller a check of what really happened, so it waits
 * longer. The sum is what one lease renewal can take (a read, then a write): it
 * has to stay under the time between two renewals, a third of the 30 s lease, or
 * a single silent request would use up the renewals behind it too.
 */
export const REDIS_READ_LIMIT_MS = 3_000;
export const REDIS_WRITE_LIMIT_MS = 6_000;

/** Commands that change nothing. Any command not named here gets the longer limit. */
const READ_COMMANDS: ReadonlySet<string> = new Set(["GET", "ZRANGEBYSCORE"]);

const defaultFetch: RedisFetch = (url, init) =>
  fetch(url, init) as unknown as Promise<RedisHttpResponse>;

function isEnvelope(value: unknown): value is RedisEnvelope {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Build the Redis REST client. `baseUrl`/`token` come from the parsed config. */
export function createRedisClient(options: RedisClientOptions): RedisClient {
  const fetchImpl = options.fetchImpl ?? defaultFetch;
  const limits = options.limitsMs ?? {
    read: REDIS_READ_LIMIT_MS,
    write: REDIS_WRITE_LIMIT_MS,
  };
  const headers = {
    // Header only — the token never appears in a URL or a returned value.
    authorization: `Bearer ${options.token}`,
    "content-type": "application/json",
  } as const;

  /**
   * POST a JSON body to a sub-path and return the parsed JSON, or a failure, in
   * at most `limitMs`. The race is with the whole exchange, body included: a
   * gateway can send its headers and then go quiet.
   */
  async function post(
    path: string,
    body: unknown,
    limitMs: number,
  ): Promise<RedisResult<unknown>> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<RedisResult<unknown>>((resolve) => {
      timer = setTimeout(() => {
        // A thread that was held runs its late timers before it reads what has
        // come in meanwhile. An immediate runs after that reading.
        setImmediate(() => {
          resolve({ ok: false, error: "timed_out" });
          controller.abort();
        });
      }, limitMs);
    });
    try {
      return await Promise.race([
        exchange(path, body, controller.signal),
        late,
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** One request and its whole answer. Never rejects. */
  async function exchange(
    path: string,
    body: unknown,
    signal: AbortSignal,
  ): Promise<RedisResult<unknown>> {
    let res: RedisHttpResponse;
    try {
      res = await fetchImpl(`${options.baseUrl}${path}`, {
        method: "POST",
        headers: { ...headers },
        body: JSON.stringify(body),
        signal,
      });
    } catch {
      // Network error / DNS / connection refused. Never surface the cause.
      return { ok: false, error: "unreachable" };
    }
    if (!res.ok) return { ok: false, error: `http_${res.status}` };
    try {
      return { ok: true, value: await res.json() };
    } catch {
      return { ok: false, error: "malformed_response" };
    }
  }

  return {
    async command(args) {
      const res = await post(
        "",
        args.map(String),
        READ_COMMANDS.has(String(args[0]).toUpperCase())
          ? limits.read
          : limits.write,
      );
      if (!res.ok) return res;
      if (!isEnvelope(res.value))
        return { ok: false, error: "malformed_response" };
      if (res.value.error) return { ok: false, error: "command_error" };
      return { ok: true, value: res.value.result ?? null };
    },

    async transaction(commands) {
      const res = await post(
        "/multi-exec",
        commands.map((cmd) => cmd.map(String)),
        limits.write,
      );
      if (!res.ok) return res;
      // A top-level error means the whole transaction was rejected.
      if (isEnvelope(res.value) && res.value.error) {
        return { ok: false, error: "transaction_error" };
      }
      if (!Array.isArray(res.value)) {
        return { ok: false, error: "malformed_response" };
      }
      const values: RedisValue[] = [];
      for (const item of res.value) {
        if (!isEnvelope(item))
          return { ok: false, error: "malformed_response" };
        if (item.error) return { ok: false, error: "transaction_error" };
        values.push(item.result ?? null);
      }
      return { ok: true, value: values };
    },
  };
}

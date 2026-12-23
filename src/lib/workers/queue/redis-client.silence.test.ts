// @vitest-environment node
/**
 * A queue gateway that accepts a request and never answers it.
 *
 * Over a real socket, through the real `fetch`, because the fault lived there:
 * the client set no limit of its own, so it inherited undici's five minutes,
 * and every faked transport in this folder answers at once.
 */
import { createServer, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { leaseRenewalIntervalMs } from "../executor/executor";
import {
  createRedisClient,
  REDIS_READ_LIMIT_MS,
  REDIS_WRITE_LIMIT_MS,
  type RedisFetch,
} from "./redis-client";

/** The lease the worker asks for (`DEFAULT_LEASE_MS` in the executor). */
const LEASE_MS = 30_000;
const LIMITS = { read: 60, write: 120 };

type Answer = (res: ServerResponse) => void;

let server: Server;
let baseUrl = "";
let answer: Answer = () => {};
let closed = 0;

beforeAll(async () => {
  server = createServer((req, res) => {
    req.resume();
    req.socket.once("close", () => closed++);
    answer(res);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const SILENT: Record<string, Answer> = {
  "says nothing": () => {},
  "sends its headers and stops": (res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.flushHeaders();
  },
  "stops half way through its body": (res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"result":"half');
  },
};

function client(fetchImpl?: RedisFetch) {
  return createRedisClient({
    baseUrl,
    token: "example-token",
    limitsMs: LIMITS,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
}

describe.each(Object.entries(SILENT))("a gateway that %s", (_name, silent) => {
  it("is given up on, for a command and for a transaction", async () => {
    answer = silent;
    const before = closed;
    expect(await client().command(["GET", "k"])).toEqual({
      ok: false,
      error: "timed_out",
    });
    expect(await client().command(["SET", "k", "v"])).toEqual({
      ok: false,
      error: "timed_out",
    });
    expect(await client().transaction([["SET", "k", "v"]])).toEqual({
      ok: false,
      error: "timed_out",
    });
    // The sockets are let go of too, not left open for the five minutes.
    await expect.poll(() => closed - before).toBe(3);
  });
});

it("still reads an answer that arrives in time (the control)", async () => {
  answer = (res) => {
    setTimeout(() => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"result":"PONG"}');
    }, 5);
  };
  expect(
    await createRedisClient({ baseUrl, token: "example-token" }).command([
      "GET",
      "k",
    ]),
  ).toEqual({ ok: true, value: "PONG" });
});

it("gives up even when the transport ignores its signal", async () => {
  const deaf: RedisFetch = () => new Promise(() => {});
  expect(await client(deaf).command(["GET", "k"])).toEqual({
    ok: false,
    error: "timed_out",
  });
});

it("one lease renewal that meets silence ends before the next is due", () => {
  // `heartbeat` reads the record and then runs a script.
  expect(REDIS_READ_LIMIT_MS + REDIS_WRITE_LIMIT_MS).toBeLessThan(
    leaseRenewalIntervalMs(LEASE_MS),
  );
  // And far above a healthy answer, which is well under a second.
  expect(REDIS_READ_LIMIT_MS).toBeGreaterThanOrEqual(2_000);
});

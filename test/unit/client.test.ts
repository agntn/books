import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { buildQuery, getJSON, getText, readTextSlice } from "../../src/core/client.ts";
import { NotFoundError } from "../../src/core/errors.ts";
import { FAKE_TEXT, FAKE_TEXT_BYTES } from "../helpers.ts";
import { stubRoutes } from "../helpers.ts";

const FILE_URL = "https://example.test/book.txt";

afterEach(() => {
  vi.unstubAllGlobals();
});

type Signal = AbortSignal | null | undefined;

/* Stub fetch as undici would: an aborted signal rejects unsent, a live one reaches `respond`. */
function stubAttempts(respond: (attempt: number, signal: Signal) => Promise<Response>) {
  let attempt = 0;
  const fetch = vi.fn<typeof globalThis.fetch>((_input, init) =>
    init?.signal?.aborted
      ? Promise.reject(init.signal.reason)
      : respond((attempt += 1), init?.signal),
  );
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

/* A request that never answers: it settles only when its signal aborts. */
function stall(signal: Signal): Promise<Response> {
  return new Promise((_, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

/* A connection reset `delay` milliseconds in, before any byte of a response. */
function reset(delay: number): Promise<Response> {
  return new Promise((_, reject) => {
    setTimeout(() => reject(new TypeError("fetch failed")), delay);
  });
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
}

describe("retry", () => {
  it("sends the repeat after a timeout instead of aborting it on arrival", async () => {
    const fetch = stubAttempts((attempt, signal) =>
      attempt === 1 ? stall(signal) : Promise.resolve(json({ ok: true })),
    );

    await expect(getJSON(FILE_URL, { timeout: 50 })).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("gives the repeat after a dropped connection the whole timeout", async () => {
    const lifetimes: number[] = [];
    stubAttempts((attempt, signal) => {
      if (attempt === 1) return reset(150);
      const started = performance.now();
      signal?.addEventListener("abort", () => lifetimes.push(performance.now() - started), {
        once: true,
      });
      return stall(signal);
    });

    await expect(getJSON(FILE_URL, { timeout: 200 })).rejects.toMatchObject({
      name: "TransportError",
      code: "TimeoutError",
      attempts: 2,
    });
    expect(lifetimes[0]).toBeGreaterThanOrEqual(150);
  });

  it("repeats a request whose body broke off after the headers", async () => {
    const fetch = stubAttempts(async (attempt) => (attempt === 1 ? cutBody() : json({ ok: true })));

    await expect(getJSON(FILE_URL)).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

/* The socket error undici puts under `fetch failed` when the server hangs up. */
function socketClosed(): Error {
  return Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" });
}

/* A 200 whose body stream dies after the headers, as undici's `terminated` does. */
function cutBody(): Response {
  const body = new ReadableStream({
    pull(controller) {
      controller.error(new TypeError("terminated", { cause: socketClosed() }));
    },
  });
  return new Response(body);
}

describe("no response", () => {
  it("names the provider, the deadline and the attempts for a timeout", async () => {
    stubAttempts((_attempt, signal) => stall(signal));

    const failure = getJSON(FILE_URL, { timeout: 50, provider: "gutendex" });

    await expect(failure).rejects.toMatchObject({
      name: "TransportError",
      message: `No response from gutendex after 2 attempts (timed out after 0.05 s): ${FILE_URL}`,
      reason: "timed out after 0.05 s",
      code: "TimeoutError",
      attempts: 2,
      provider: "gutendex",
    });
  });

  /* Each row is a shape Node 26 fetch really throws, checked against a local server. */
  it.each([
    {
      shape: "a reset before the headers",
      error: () => new TypeError("fetch failed", { cause: socketClosed() }),
      reason: "other side closed, UND_ERR_SOCKET",
      code: "UND_ERR_SOCKET",
    },
    {
      shape: "a refused connection that already names its code",
      error: () =>
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:59999"), {
            code: "ECONNREFUSED",
          }),
        }),
      reason: "connect ECONNREFUSED 127.0.0.1:59999",
      code: "ECONNREFUSED",
    },
    {
      shape: "a refusal on both address families with an empty message",
      error: () =>
        new TypeError("fetch failed", {
          cause: Object.assign(
            new AggregateError([new Error("connect ECONNREFUSED ::1:59999")], ""),
            { code: "ECONNREFUSED" },
          ),
        }),
      reason: "connect ECONNREFUSED ::1:59999",
      code: "ECONNREFUSED",
    },
  ])("tells $shape from a timeout", async ({ error, reason, code }) => {
    stubAttempts(() => Promise.reject(error()));

    await expect(getJSON(FILE_URL, { provider: "gutendex" })).rejects.toMatchObject({
      name: "TransportError",
      message: `No response from gutendex after 2 attempts (${reason}): ${FILE_URL}`,
      code,
    });
  });

  it("names the break when the body is cut on both attempts", async () => {
    stubAttempts(async () => cutBody());

    await expect(getText(FILE_URL)).rejects.toMatchObject({
      name: "TransportError",
      reason: "other side closed, UND_ERR_SOCKET",
      attempts: 2,
    });
  });
});

describe("HTTP failures", () => {
  it("repeats a server error once and returns the answer to the repeat", async () => {
    const fetch = stubAttempts(async (attempt) =>
      attempt === 1 ? new Response("busy", { status: 503 }) : json({ ok: true }),
    );

    await expect(getJSON(FILE_URL)).resolves.toEqual({ ok: true });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("gives up after the one retry and keeps the status and body", async () => {
    const fetch = stubAttempts(async () => new Response("down for maintenance", { status: 503 }));

    await expect(getJSON(FILE_URL, { provider: "gutendex" })).rejects.toMatchObject({
      name: "HTTPError",
      statusCode: 503,
      body: "down for maintenance",
      provider: "gutendex",
    });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("keeps an empty error body empty", async () => {
    stubAttempts(async () => new Response("", { status: 503 }));

    await expect(getJSON(FILE_URL)).rejects.toMatchObject({ name: "HTTPError", body: "" });
  });

  it("does not repeat a request the catalog has answered with 404", async () => {
    const fetch = stubAttempts(async () => new Response("", { status: 404 }));

    await expect(getText(FILE_URL)).rejects.toBeInstanceOf(NotFoundError);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reads retry-after off a rate limit", async () => {
    stubAttempts(
      async () => new Response("slow down", { status: 429, headers: { "Retry-After": "30" } }),
    );

    await expect(getJSON(FILE_URL, { provider: "openlibrary" })).rejects.toMatchObject({
      name: "RateLimitError",
      retryAfter: 30,
    });
  });
});

describe("response bodies", () => {
  it("answers a response without a body with nothing", async () => {
    stubAttempts(async () => new Response(null, { status: 204 }));
    await expect(getJSON(FILE_URL)).resolves.toBeUndefined();
  });

  it("reads an empty body as an empty string", async () => {
    stubAttempts(async () => new Response("", { status: 200 }));
    await expect(getJSON(FILE_URL)).resolves.toBe("");
    await expect(getText(FILE_URL)).resolves.toBe("");
  });

  it("keeps an HTML page a string even when it claims to be JSON", async () => {
    stubAttempts(async () => json({ error: "maintenance" }));
    await expect(getText(FILE_URL)).resolves.toBe('{"error":"maintenance"}');
  });

  it("drops keys that would reach a prototype", async () => {
    stubAttempts(
      async () =>
        new Response('{"title":"Lalka","__proto__":{"polluted":true}}', {
          headers: { "Content-Type": "application/json" },
        }),
    );

    const record = await getJSON<Record<string, unknown>>(FILE_URL);
    expect(record).toEqual({ title: "Lalka" });
    expect(Object.getPrototypeOf(record)).toBe(Object.prototype);
  });
});

describe("against a real server", () => {
  let server: Server;
  let base: string;
  const agents: (string | undefined)[] = [];

  beforeAll(async () => {
    server = createServer((request, response) => {
      agents.push(request.headers["user-agent"]);
      if (request.url === "/isbn/9780441013593.json") {
        response.writeHead(302, { Location: "/books/OL7524304M.json" }).end();
      } else if (request.url === "/books/OL7524304M.json") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ key: "/books/OL7524304M" }));
      } else {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("follows the ISBN redirect to the edition and identifies itself", async () => {
    await expect(getJSON(`${base}/isbn/9780441013593.json`)).resolves.toEqual({
      key: "/books/OL7524304M",
    });
    expect(agents).toHaveLength(2);
    for (const agent of agents) expect(agent).toMatch(/^agntn-books\/\S+ \(\+https:/);
  });
});

describe("buildQuery", () => {
  it("drops undefined parameters and encodes the rest", () => {
    expect(buildQuery({ q: "Łódź", limit: 3, missing: undefined })).toBe(
      "?q=%C5%81%C3%B3d%C5%BA&limit=3",
    );
    expect(buildQuery({ missing: undefined })).toBe("");
  });
});

describe("readTextSlice", () => {
  it("asks for a byte range and reports where the next slice starts", async () => {
    const fetch = stubRoutes({ "book.txt": { body: "", bytes: FAKE_TEXT_BYTES } });

    const slice = await readTextSlice(FILE_URL, { offset: 0, maxBytes: 16 });

    expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get("range")).toBe("bytes=0-15");
    expect(slice.offset).toBe(0);
    expect(slice.totalBytes).toBe(FAKE_TEXT_BYTES.byteLength);
    expect(slice.truncated).toBe(true);
    expect(slice.nextOffset).toBe(slice.offset + slice.bytes);
    // Sixteen bytes, not sixteen characters: "ł" costs two of them.
    expect(slice.text).toBe("Rozdział pierws");
    expect(slice.bytes).toBe(16);
  });

  it("never returns half a character", async () => {
    stubRoutes({ "book.txt": { body: "", bytes: FAKE_TEXT_BYTES } });

    const first = await readTextSlice(FILE_URL, { offset: 0, maxBytes: 8 });
    expect(first.text).not.toContain("�");
    expect(first.bytes).toBe(7);

    const second = await readTextSlice(FILE_URL, { offset: first.nextOffset ?? 0, maxBytes: 8 });
    expect(second.text).not.toContain("�");
    expect(second.text.startsWith("ł")).toBe(true);
  });

  it.each([
    ["bytes 0-3/12", "abcd"],
    ["bytes 4-7/12", "efg"],
    ["bytes 4-8/12", "efghi"],
    ["bytes 4-7/7", "efgh"],
    ["items 4-7/12", "efgh"],
    [null, "efgh"],
  ])("rejects a partial reply with Content-Range %s", async (header, body) => {
    stubAttempts(
      async () =>
        new Response(body, {
          status: 206,
          headers: header ? { "Content-Range": header } : {},
        }),
    );

    const slice = readTextSlice(FILE_URL, { offset: 4, maxBytes: 4 }, { provider: "gutendex" });
    await expect(slice).rejects.toThrow("Content-Range");
    await expect(slice).rejects.toMatchObject({ provider: "gutendex" });
  });

  it("counts bytes, not letters, when the mirror omits the file size", async () => {
    stubAttempts(
      async () =>
        new Response("łód", {
          status: 206,
          headers: { "Content-Range": "Bytes 4-8/*" },
        }),
    );

    const slice = await readTextSlice(FILE_URL, { offset: 4, maxBytes: 5 });
    expect(slice).toMatchObject({ text: "łód", bytes: 5, nextOffset: 9 });
    expect(slice.totalBytes).toBeUndefined();
  });

  it("resumes at the start of a letter when a mirror cuts the range short", async () => {
    const file = new TextEncoder().encode("abcłdef");
    const fetch = stubAttempts(async (attempt) => {
      const start = attempt === 1 ? 0 : 3;
      const end = attempt === 1 ? 4 : file.length;
      return new Response(file.slice(start, end), {
        status: 206,
        headers: { "Content-Range": `bytes ${start}-${end - 1}/8` },
      });
    });

    const first = await readTextSlice(FILE_URL, { offset: 0, maxBytes: 8 });
    expect(first).toMatchObject({ text: "abc", bytes: 3, nextOffset: 3, truncated: true });

    const last = await readTextSlice(FILE_URL, { offset: first.nextOffset ?? 0, maxBytes: 8 });
    expect(new Headers(fetch.mock.calls[1]?.[1]?.headers).get("range")).toBe("bytes=3-10");
    expect(first.text + last.text).toBe("abcłdef");
    expect(last.nextOffset).toBeUndefined();
  });

  it("does not send the reader back to the same byte when a letter cannot fit", async () => {
    stubRoutes({ "book.txt": { body: "", bytes: new TextEncoder().encode("ł") } });

    await expect(readTextSlice(FILE_URL, { offset: 0, maxBytes: 1 })).rejects.toThrow(
      /No complete UTF-8 character.*byte 0/,
    );
  });

  it("fits a four-byte character exactly and stops at the end of the file", async () => {
    stubRoutes({ "book.txt": { body: "", bytes: new TextEncoder().encode("𝄞") } });

    const slice = await readTextSlice(FILE_URL, { offset: 0, maxBytes: 4 });

    expect(slice).toMatchObject({ text: "𝄞", bytes: 4, truncated: false });
    expect(slice.nextOffset).toBeUndefined();
  });

  it("reads a whole short file in one call and reports it as complete", async () => {
    stubRoutes({ "book.txt": { body: "", bytes: FAKE_TEXT_BYTES } });

    const slice = await readTextSlice(FILE_URL, { offset: 0, maxBytes: 4096 });

    expect(slice.text).toBe(FAKE_TEXT);
    expect(slice.truncated).toBe(false);
    expect(slice.nextOffset).toBeUndefined();
  });

  it("slices locally when the server ignores the range header", async () => {
    // A mirror or a proxy may answer 200 with the whole file; the caller asked for a page of it.
    const fetch = vi.fn(async () => new Response(FAKE_TEXT_BYTES as BodyInit, { status: 200 }));
    vi.stubGlobal("fetch", fetch);

    const slice = await readTextSlice(FILE_URL, { offset: 19, maxBytes: 12 });

    expect(slice.offset).toBe(19);
    expect(slice.bytes).toBeLessThanOrEqual(12);
    expect(slice.text).not.toContain("�");
    expect(FAKE_TEXT).toContain(slice.text);
  });

  it("normalizes a transport failure into the Books hierarchy", async () => {
    stubRoutes({ other: { body: {} } });
    await expect(readTextSlice(FILE_URL, { offset: 0, maxBytes: 10 })).rejects.toThrow(/Not found/);
  });
});

/** HTTP client wrapper for Books providers */

import {
  BooksError,
  ResponseError,
  TransportError,
  normalizeError,
  transportCause,
} from "./errors.ts";
import { trimPartialUtf8 } from "./text.ts";
import { version } from "../version.ts";

/**
 * Identifying User-Agent.
 *
 * Every backend answers this string, the two catalogs read as HTML included. Open Library and
 * the National Library ask automated clients to identify themselves, which this satisfies;
 * there is no reason to imitate a browser.
 */
const USER_AGENT = `agntn-books/${version} (+https://github.com/agntn/books)`;

/** Request metadata shared by the HTTP helpers. */
export interface ClientOptions {
  /** Request timeout in milliseconds; defaults to 15 seconds. */
  timeout?: number;
  /** Registry key of the provider on whose behalf the request is made, for error attribution. */
  provider?: string;
}

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * One retry, and only because every request this library makes is a GET.
 *
 * Gutendex in particular answers in under half a second most of the time and drops the
 * connection outright now and then - measured during the pre-scaffold audit, where the same
 * query timed out at twelve seconds and then returned in four. A single repeat turns that into
 * a slow answer rather than an error the caller has to understand.
 */
const RETRIES = 1;

/** Statuses worth the retry. A request that got no response is retried too. */
const RETRY_STATUS_CODES = new Set([408, 409, 425, 429, 500, 502, 503, 504]);

/** Statuses whose response never carries a body. */
const EMPTY_STATUS_CODES = new Set([101, 204, 205, 304]);

/** How a response body is read: parsed as JSON where it parses, as text, or as raw bytes. */
type BodyFormat = "json" | "text" | "bytes";

interface Reply {
  status: number;
  headers: Headers;
  data: unknown;
}

type Attempt = { reply: Reply } | { error: unknown; retry: boolean };

/** What `get` asks for: the media type, an optional byte range, and how to read the body. */
interface Request {
  readonly accept: string;
  readonly range?: string;
  readonly format: BodyFormat;
}

/**
 * The shared headers for one request.
 *
 * @param {Request} request What the request asks for.
 * @returns {Record<string, string>} `Accept`, `User-Agent` and, for a slice, `Range`.
 */
function requestHeaders(request: Request): Record<string, string> {
  const headers: Record<string, string> = { Accept: request.accept, "User-Agent": USER_AGENT };
  if (request.range) headers.Range = request.range;
  return headers;
}

/**
 * GET with the shared headers and the one retry; failures leave here normalized.
 *
 * @param {string} url Request URL.
 * @param {Request} request What the request asks for.
 * @param {Readonly<ClientOptions>} [options] Timeout and the provider to attribute errors to.
 * @returns {Promise<Reply>} The response that wasn't an error.
 */
async function get(
  url: string,
  request: Request,
  options?: Readonly<ClientOptions>,
): Promise<Reply> {
  const timeout = options?.timeout ?? DEFAULT_TIMEOUT_MS;
  const settings = { headers: requestHeaders(request), format: request.format, timeout };
  let attempts = 0;
  try {
    for (let retries = RETRIES; ; retries -= 1) {
      attempts += 1;
      const outcome = await attempt(url, settings);
      if ("reply" in outcome) return outcome.reply;
      if (retries <= 0 || !outcome.retry) throw outcome.error;
    }
  } catch (error) {
    throw failed(error, { url, provider: options?.provider, timeout, attempts });
  }
}

/** What `get` knew about a request when it gave up on it. */
interface GaveUp {
  readonly url: string;
  readonly provider?: string;
  readonly timeout: number;
  readonly attempts: number;
}

/**
 * The error `get` gives up with; with no answer at all, that's the attempts and the deadline.
 *
 * @param {unknown} error The last attempt's failure.
 * @param {Readonly<GaveUp>} request The request and how hard `get` tried.
 * @returns {BooksError} The error to throw.
 */
function failed(error: unknown, request: Readonly<GaveUp>): BooksError {
  const { url, provider, timeout, attempts } = request;
  if (error instanceof ResponseError) return normalizeError(error, provider, url);
  const { reason, code } = transportCause(error, timeout);
  return new TransportError(reason, { url, code, provider, attempts });
}

interface AttemptSettings {
  readonly headers: Readonly<Record<string, string>>;
  readonly format: BodyFormat;
  readonly timeout: number;
}

/**
 * One request under its own deadline, so the repeat after a timeout gets a full one.
 *
 * Reads the body too, since a socket that drops after the headers didn't answer either.
 *
 * @param {string} url Request URL.
 * @param {AttemptSettings} settings Headers, body format and timeout shared by both attempts.
 * @returns {Promise<Attempt>} The reply, or the error with whether it's worth a retry.
 */
async function attempt(
  url: string,
  { headers, format, timeout }: AttemptSettings,
): Promise<Attempt> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers,
      signal: timeout > 0 ? AbortSignal.timeout(timeout) : undefined,
    });
  } catch (error) {
    return { error, retry: true };
  }
  if (response.status >= 400 && response.status < 600) {
    const body = await response.text();
    return {
      error: new ResponseError(url, body, response),
      retry: RETRY_STATUS_CODES.has(response.status),
    };
  }
  try {
    const data = await readBody(response, format);
    return { reply: { status: response.status, headers: response.headers, data } };
  } catch (error) {
    return { error, retry: true };
  }
}

/**
 * Read a response body in the requested format; a bodiless status reads as nothing.
 *
 * @param {Response} response The response to read.
 * @param {BodyFormat} format How to read the body.
 * @returns {Promise<unknown>} Parsed JSON, text, an `ArrayBuffer`, or `undefined`.
 */
async function readBody(response: Response, format: BodyFormat): Promise<unknown> {
  if (!response.body || EMPTY_STATUS_CODES.has(response.status)) return undefined;
  if (format === "bytes") return response.arrayBuffer();
  const text = await response.text();
  return format === "json" ? parseJSON(text) : text;
}

/**
 * JSON when the text parses, the text itself otherwise, without keys that reach a prototype.
 *
 * @param {string} text Response body.
 * @returns {unknown} The parsed value, or the text when it doesn't parse.
 */
function parseJSON(text: string): unknown {
  try {
    return JSON.parse(text, (key, value: unknown) =>
      key === "__proto__" ||
      (key === "constructor" && typeof value === "object" && value !== null && "prototype" in value)
        ? undefined
        : value,
    );
  } catch {
    return text;
  }
}

/**
 * Fetch JSON with Books headers and a 15-second default timeout.
 *
 * Transport failures are normalized before they leave this boundary.
 *
 * @param {string} url Request URL.
 * @param {Readonly<ClientOptions>} [options] Timeout and the provider to attribute errors to.
 * @returns {Promise<T>} The parsed body.
 */
export async function getJSON<T>(url: string, options?: Readonly<ClientOptions>): Promise<T> {
  const reply = await get(url, { accept: "application/json", format: "json" }, options);
  return reply.data as T;
}

/**
 * Fetch an HTML page as text, even when the server labels it JSON.
 *
 * @param {string} url Request URL.
 * @param {Readonly<ClientOptions>} [options] Timeout and the provider to attribute errors to.
 * @returns {Promise<string>} The body, or an empty string when there's none.
 */
export async function getText(url: string, options?: Readonly<ClientOptions>): Promise<string> {
  const reply = await get(
    url,
    { accept: "text/html,application/xhtml+xml", format: "text" },
    options,
  );
  return typeof reply.data === "string" ? reply.data : "";
}

/** One slice of a text file, with the byte bookkeeping needed to ask for the next one. */
export interface TextSlice {
  /** Decoded text of the slice */
  text: string;
  /** Byte offset the returned text starts at */
  offset: number;
  /** How many bytes of the file the returned text covers */
  bytes: number;
  /** Size of the whole file, when the server reports it */
  totalBytes?: number;
  /** True when the file continues past this slice */
  truncated: boolean;
  /** Offset to request next, absent once the end of the file is reached */
  nextOffset?: number;
}

/**
 * A 206 can stop early, but it has to start where the reader left off.
 *
 * @param {string | null} header Content-Range from the mirror.
 * @param {Readonly<{ offset: number; maxBytes: number }>} range Requested bytes.
 * @param {Readonly<{ size: number; provider?: string }>} reply Body length and source.
 * @returns {number | undefined} File size, or `undefined` for an unknown total.
 * @throws {BooksError} When the range doesn't match the request or the body.
 */
function checkRange(
  header: string | null,
  range: Readonly<{ offset: number; maxBytes: number }>,
  reply: Readonly<{ size: number; provider?: string }>,
): number | undefined {
  const match = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(String(header));
  if (!match) throw new BooksError("Expected a byte Content-Range on HTTP 206.", reply.provider);
  const start = Number(match[1]);
  const end = Number(match[2]);
  if (
    start !== range.offset ||
    end < start ||
    end - start + 1 !== reply.size ||
    reply.size > range.maxBytes
  ) {
    throw new BooksError(
      `Received ${reply.size} bytes with Content-Range ${header} for a read at byte ${range.offset}.`,
      reply.provider,
    );
  }
  if (match[3] === "*") return undefined;
  const total = Number(match[3]);
  if (!Number.isSafeInteger(total) || end >= total) {
    throw new BooksError(`Invalid file size in Content-Range ${header}.`, reply.provider);
  }
  return total;
}

/**
 * Read part of a plain-text file over HTTP, asking for a byte range.
 *
 * Books run to hundreds of kilobytes, so the whole point is not to move a novel across the wire
 * to show a page of it. A server that ignores `Range` answers 200 with the entire file, which is
 * why the slice is applied locally as well - Gutenberg and Wolne Lektury both honor the header,
 * but a mirror or a proxy need not.
 *
 * The decoded text is trimmed to whole UTF-8 characters: a byte range cuts wherever it lands,
 * and half of `ł` is not a character.
 *
 * @param {string} url URL of the text file.
 * @param {Readonly<{ offset: number; maxBytes: number }>} range Start offset and byte budget.
 * @param {Readonly<ClientOptions>} [options] Timeout and the provider to attribute errors to.
 * @returns {Promise<TextSlice>} The decoded slice and the offset to read on from.
 * @throws {BooksError} When a partial reply doesn't match the range or no character fits.
 */
export async function readTextSlice(
  url: string,
  range: Readonly<{ offset: number; maxBytes: number }>,
  options?: Readonly<ClientOptions>,
): Promise<TextSlice> {
  const { offset, maxBytes } = range;
  const response = await get(
    url,
    { accept: "text/plain", range: `bytes=${offset}-${offset + maxBytes - 1}`, format: "bytes" },
    options,
  );

  const body = new Uint8Array((response.data as ArrayBuffer | undefined) ?? new ArrayBuffer(0));
  const served = response.status === 206;
  const provider = options?.provider;
  const totalBytes = served
    ? checkRange(response.headers.get("content-range"), range, { size: body.byteLength, provider })
    : body.byteLength;
  const chunk = served ? body : body.subarray(offset, offset + maxBytes);

  // A mirror can send fewer bytes than requested and still stop halfway through a letter.
  const truncated =
    totalBytes === undefined
      ? chunk.byteLength >= maxBytes
      : offset + chunk.byteLength < totalBytes;
  const trimmed = trimPartialUtf8(chunk, { start: offset > 0, end: truncated });
  const start = offset + trimmed.leading;
  const bytes = trimmed.bytes.byteLength;
  const nextOffset = start + bytes;
  if (truncated && nextOffset === offset) {
    throw new BooksError(
      `No complete UTF-8 character in the range starting at byte ${offset}.`,
      provider,
    );
  }

  return {
    text: new TextDecoder("utf-8").decode(trimmed.bytes),
    offset: start,
    bytes,
    totalBytes,
    truncated,
    nextOffset: truncated ? nextOffset : undefined,
  };
}

/**
 * Build a query string while dropping parameters whose value is `undefined`.
 *
 * @example
 *   ```ts
 *   buildQuery({ q: "dune", limit: undefined }); // '?q=dune'
 *   ```
 *
 * @param {Readonly<Record<string, string | number | undefined>>} params Query parameters.
 * @returns {string} The query string with its `?`, or an empty string.
 */
export function buildQuery(params: Readonly<Record<string, string | number | undefined>>): string {
  const usp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) usp.set(key, String(value));
  }
  const s = usp.toString();
  return s ? `?${s}` : "";
}

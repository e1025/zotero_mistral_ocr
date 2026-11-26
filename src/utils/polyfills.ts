/**
 * The Zotero plugin sandbox lacks a few Web APIs that the Mistral SDK
 * references on every request (ReadableStream for `instanceof` checks,
 * AbortSignal/AbortController for timeout plumbing). We never stream bodies
 * and disable timeouts, so minimal stand-ins are enough.
 */
const g = globalThis as any;

if (typeof g.ReadableStream === "undefined") {
  g.ReadableStream = class ReadableStream {
    constructor(_underlyingSource?: unknown) {}
  };
}

if (typeof g.AbortSignal === "undefined") {
  g.AbortSignal = class AbortSignal {
    aborted = false;
    reason: unknown;
    onabort: unknown = null;
    addEventListener() {}
    removeEventListener() {}
    throwIfAborted() {}
    static timeout(_ms: number) {
      return new g.AbortSignal();
    }
    static any(signals: any[]) {
      return signals[0] ?? new g.AbortSignal();
    }
  };
}

if (typeof g.AbortController === "undefined") {
  g.AbortController = class AbortController {
    signal = new g.AbortSignal();
    abort(reason?: unknown) {
      this.signal.aborted = true;
      this.signal.reason = reason;
    }
  };
}

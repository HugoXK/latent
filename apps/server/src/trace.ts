/**
 * #205 AC3: one id per request, carried into every ledger event a request
 * writes. The store records events; this module supplies the id through an
 * `AsyncLocalStorage` the server opens around a write, so handlers keep calling
 * `store.appendEvent(type, subject, data)` without threading a parameter
 * through the application.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Store } from "@latent/store";

const storage = new AsyncLocalStorage<string>();

/** Bare ids only: a caller cannot smuggle log syntax into `x-request-id`. */
const TRACE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;

export function traceIdFrom(header: string | string[] | undefined): string {
  const raw = Array.isArray(header) ? header[0] : header;
  return raw !== undefined && TRACE_ID.test(raw) ? raw : randomUUID();
}

export function currentTraceId(): string | undefined {
  return storage.getStore();
}

/**
 * The store proxy adds `trace_id` to the `data` of events appended inside
 * `runWithTrace`, and is a plain passthrough outside it — a CLI run with no
 * request has no trace, and inventing one would make the field meaningless.
 */
export function traceAwareStore(store: Store): Store {
  return new Proxy(store, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver) as unknown;
      if (property === "appendEvent" && typeof value === "function") {
        return (
          type: string,
          subject: string,
          ownerId: string,
          data?: unknown,
          at?: string,
        ): string => {
          const traceId = currentTraceId();
          const shaped =
            traceId === undefined
              ? data
              : {
                  ...(typeof data === "object" && data !== null ? data : {}),
                  trace_id: traceId,
                };
          return (value as (...args: unknown[]) => string).call(
            target,
            type,
            subject,
            ownerId,
            shaped,
            at,
          );
        };
      }
      return typeof value === "function" ? (value as Function).bind(target) : value;
    },
  });
}

export function runWithTrace<T>(traceId: string, run: () => T): T {
  // Sync or async: the request hook passes `done` (a plain callback), routes pass
  // a promise. `storage.run` returns whatever the callback returns.
  return storage.run(traceId, run);
}

import { Decimal } from '@prisma/client/runtime/library';

/**
 * Convert Prisma Decimal values to numbers before a row goes out as JSON.
 *
 * Prisma serialises a Decimal column to a STRING, not a number. Handing a raw row
 * to res.json() therefore sends `"18"` where every consumer expects `18`, and the
 * failure is silent until someone calls a number method on it.
 *
 * This has now bitten twice in three days, both times on screens a merchant sees
 * first:
 *   - 24 Dec: getMyListings returned raw rows, MerchantListings called
 *     price.toFixed(2) on a string, and the error boundary replaced the whole
 *     merchant portal the moment a merchant created their first listing.
 *   - 26 Dec: getTransactionHistory had the same shape, found during the sweep
 *     that produced this file.
 *
 * A string that merely *displays* wrong is worse than one that throws, because
 * nothing announces it: "18" + 1 is "181", and a total silently becomes nonsense.
 *
 * Deliberately a helper applied at each site rather than an override of
 * res.json. A global interceptor would fix every current and future route in one
 * place and is the better long-term answer, but it changes the response shape of
 * all 326 routes at once, which is not a change to make days before launch.
 * Recorded in the audit as a January item.
 *
 * Dates are returned untouched: they are objects, and walking into one would
 * turn it into a map of its internals.
 */
/**
 * What a value looks like once its Decimals have become numbers.
 *
 * Returning `T` would have been a lie: the function converts, so a caller reading
 * `row.price.toFixed(2)` on the result would still typecheck against Decimal and
 * still be wrong at runtime — the exact failure this file exists to stop. The
 * conditional distributes over unions, so a nullable money column maps to
 * `number | null` rather than collapsing.
 */
export type JsonSafe<T> =
  T extends Decimal ? number
  : T extends Date ? Date
  : T extends (infer U)[] ? JsonSafe<U>[]
  // Functions are objects, and mapping one over its keys loses the call
  // signature, so a method on a passed-through class instance stops being
  // callable. Left alone.
  : T extends (...args: any[]) => any ? T
  : T extends object ? { [K in keyof T]: JsonSafe<T[K]> }
  : T;

export function toJson<T>(value: T): JsonSafe<T> {
  if (value === null || value === undefined) return value as JsonSafe<T>;

  if (value instanceof Decimal) return Number(value) as JsonSafe<T>;
  if (value instanceof Date) return value as JsonSafe<T>;

  if (Array.isArray(value)) {
    return value.map(item => toJson(item)) as JsonSafe<T>;
  }

  // Plain objects only. A class instance (a Buffer, a stream) is left alone:
  // rebuilding one from its enumerable keys loses whatever it actually is.
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = toJson(v);
    }
    return out as JsonSafe<T>;
  }

  return value as JsonSafe<T>;
}

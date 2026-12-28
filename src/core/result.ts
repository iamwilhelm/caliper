// NOTE CRH-0023 — every fallible core call returns a Result instead of throwing.
// The core is deterministic data-in/data-out (ADR-0094 D1); a thrown error would
// be an untyped second return channel that callers silently swallow. Keeping the
// error variant typed is what lets `unverified` carry a closed reason set.
export type Ok<T> = { readonly ok: true; readonly value: T };
export type Err<E> = { readonly ok: false; readonly error: E };
export type Result<T, E> = Ok<T> | Err<E>;

export function ok<T>(value: T): Ok<T> {
  return { ok: true, value };
}

export function err<E>(error: E): Err<E> {
  return { ok: false, error };
}

export function isOk<T, E>(r: Result<T, E>): r is Ok<T> {
  return r.ok;
}

// Small hand-rolled validators. The model's JSON is untrusted input: every
// field is checked and coerced here before any agent uses it.

export class ShapeError extends Error {}

export function obj(v: unknown, path: string): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ShapeError(`${path} must be an object`);
  return v as Record<string, unknown>;
}

export function arr(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) throw new ShapeError(`${path} must be an array`);
  return v;
}

export function str(v: unknown, path: string, { max = 2000, allowEmpty = false } = {}): string {
  if (typeof v !== "string") throw new ShapeError(`${path} must be a string`);
  const s = v.trim();
  if (!allowEmpty && !s) throw new ShapeError(`${path} must not be empty`);
  return s.slice(0, max);
}

export function oneOf<T extends string>(v: unknown, allowed: readonly T[], path: string): T {
  if (typeof v !== "string" || !allowed.includes(v as T)) throw new ShapeError(`${path} must be one of ${allowed.join(", ")}`);
  return v as T;
}

export function optNum(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export function strList(v: unknown, path: string, max = 12): string[] {
  if (v == null) return [];
  return arr(v, path)
    .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
    .slice(0, max)
    .map((x) => x.trim());
}

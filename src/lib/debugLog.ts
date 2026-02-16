export type DebugCtx = {
  debugId: string;
  scope: string;
};

function safeString(v: unknown) {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  return String(v);
}

export function debugLog(ctx: DebugCtx, msg: string, extra?: Record<string, unknown>) {
  // Intentionally uses console.* so it shows up in container logs.
  const payload: Record<string, unknown> = {
    t: new Date().toISOString(),
    debugId: ctx.debugId,
    scope: ctx.scope,
    msg,
  };
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      // Avoid dumping huge objects.
      payload[k] = typeof v === "string" ? v.slice(0, 2000) : v;
    }
  }
  console.log(JSON.stringify(payload));
}

export function debugError(ctx: DebugCtx, msg: string, err: unknown, extra?: Record<string, unknown>) {
  const e = err instanceof Error ? err : new Error(safeString(err));
  const cause =
    (e as unknown as { cause?: unknown })?.cause instanceof Error
      ? { message: (e as unknown as { cause: Error }).cause.message, name: (e as unknown as { cause: Error }).cause.name }
      : (e as unknown as { cause?: unknown })?.cause
        ? { value: safeString((e as unknown as { cause: unknown }).cause) }
        : undefined;
  const payload: Record<string, unknown> = {
    t: new Date().toISOString(),
    debugId: ctx.debugId,
    scope: ctx.scope,
    msg,
    error: e.message,
    name: e.name,
    stack: e.stack ? e.stack.split("\n").slice(0, 8).join("\n") : undefined,
    cause,
  };
  if (extra) {
    for (const [k, v] of Object.entries(extra)) payload[k] = typeof v === "string" ? v.slice(0, 2000) : v;
  }
  console.error(JSON.stringify(payload));
}

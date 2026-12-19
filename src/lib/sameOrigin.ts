/**
 * Same-origin (CSRF) guard shared by the browser-facing POST routes
 * (/api/agent, /api/share, /api/feedback, /api/event).
 *
 * A present Origin must parse AND match the request host. An Origin that
 * can't be parsed (`Origin: null` from a sandboxed iframe, a file:// page or
 * a privacy redirect, or plain garbage) is refused like a cross-origin one:
 * it is never proof of our own page. No Origin at all is left to the caller
 * (non-browser clients; /api/agent refuses those separately).
 *
 * CSRF protection only, not bot defence: any non-browser client can send our
 * own Origin.
 *
 * Returns a 403 Response to send, or null when the request may proceed.
 */
export function crossOriginRefusal(req: Request): Response | null {
  const origin = req.headers.get("origin");
  if (origin === null) return null;
  let originHost = "";
  try {
    originHost = new URL(origin).host;
  } catch {
    originHost = "";
  }
  const host = req.headers.get("host");
  if (!originHost || (host && originHost !== host)) {
    return Response.json({ error: "Cross-origin requests are not allowed." }, { status: 403 });
  }
  return null;
}

/**
 * Browser-only routes: refuse a request with no Origin at all. Browsers send
 * Origin on every POST (fetch spec), so only scripts and servers lack one.
 * Use after crossOriginRefusal on routes no server should call
 * (/api/feedback, /api/event, /api/share).
 */
export function missingOriginRefusal(req: Request): Response | null {
  if (req.headers.get("origin") !== null) return null;
  return Response.json(
    { error: "Direct (non-browser) requests aren't allowed for this endpoint." },
    { status: 403 },
  );
}

/**
 * Read a JSON body with a byte cap checked BEFORE parsing, so an oversized
 * body is refused without being parsed. Returns the parsed value, or a 413/400
 * Response to send.
 */
export async function readJsonCapped(req: Request, maxBytes: number): Promise<{ ok: true; body: unknown } | { ok: false; res: Response }> {
  const tooLarge = () => ({ ok: false as const, res: Response.json({ error: "Request body too large." }, { status: 413 }) });
  if (Number(req.headers.get("content-length") ?? 0) > maxBytes) return tooLarge();
  let text: string;
  try {
    text = await req.text();
  } catch {
    return { ok: false, res: Response.json({ error: "Invalid JSON body" }, { status: 400 }) };
  }
  if (new TextEncoder().encode(text).length > maxBytes) return tooLarge();
  try {
    return { ok: true, body: JSON.parse(text) };
  } catch {
    return { ok: false, res: Response.json({ error: "Invalid JSON body" }, { status: 400 }) };
  }
}

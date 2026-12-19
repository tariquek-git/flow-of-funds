import { fofRpc } from "@/lib/db";
import { findingEventPayload, type SearchFinding } from "./searchFindings";

type Rpc = (fn: "fof_log_event", args: { p_payload: unknown }) => Promise<unknown>;

/**
 * Write each finding to fof.events (fof_log_event, the same function the
 * client-event route uses; no migration). Never throws. When there is no
 * database, or the write fails, the finding is logged as one structured line
 * (`{"evt":"fof.search_finding",...}`) so it is still recoverable from the
 * server logs. Returns how many went to the store.
 */
export async function logSearchFindings(
  findings: readonly SearchFinding[],
  internal: { isInternal: boolean; internalReason?: string | null },
  rpc: Rpc = fofRpc as Rpc,
): Promise<number> {
  let stored = 0;
  for (const f of findings) {
    const payload = findingEventPayload(f, internal);
    let ok = false;
    try {
      ok = (await rpc("fof_log_event", { p_payload: payload })) !== null;
    } catch {
      ok = false;
    }
    if (ok) stored += 1;
    else console.log(JSON.stringify({ evt: "fof.search_finding", ...payload }));
  }
  return stored;
}

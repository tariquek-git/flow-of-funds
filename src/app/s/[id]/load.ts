import { cache } from "react";
import { fofRpc } from "@/lib/db";
import { loadSharedFlow } from "@/lib/sharedFlows";

/** One database read per request, shared by the page, its metadata and its card. */
export const loadShared = cache((id: string) => loadSharedFlow(fofRpc, id));

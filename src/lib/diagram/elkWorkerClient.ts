"use client";

import { setElkWorkerFactory, warmElk } from "./layoutV2";

/**
 * Browser only: layout v2 runs ELK in a web worker (measured 2026-09-25 on a
 * production build: a cold layout of the largest stress flows took 130-280 ms
 * on the main thread, over the 100 ms budget). Node scripts and the share
 * page (server) never import this, so they keep the in-thread ELK, and
 * layoutV2 falls back to it if the worker fails to start or answer.
 */
if (typeof window !== "undefined" && typeof Worker !== "undefined") {
  setElkWorkerFactory(() => new Worker(new URL("./elk.worker.ts", import.meta.url), { type: "module" }));
  // Start the worker while the flow loads, not when the first layout asks.
  warmElk();
}

/**
 * Web worker for layout v2: runs ELK off the main thread. elkjs's worker
 * script installs its own `self.onmessage` when there is no `document`, so
 * importing it is the whole worker. Registered by elkWorkerClient.ts.
 */
import "elkjs/lib/elk-worker.min.js";

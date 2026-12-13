#!/usr/bin/env node

import { runAppEntry } from './dist/entry.mjs';

await runAppEntry(() => import('./dist/server.mjs'), {
  emptyState: { trips: [], selectedId: null, trip: null, readOnly: false, errorCode: null, readError: null },
});

#!/usr/bin/env node

import { runAppEntry } from './dist/entry.mjs';
import { EMPTY_VERSION } from './dist/server.mjs';

await runAppEntry(() => import('./dist/server.mjs'), {
  emptyState: {
    documents: [],
    selectedId: '',
    title: '',
    type: '',
    theme: '',
    version: EMPTY_VERSION,
    entries: [],
  },
});

---
'@softistx/sql': patch
---

The published types now resolve under `moduleResolution: NodeNext`: relative imports in the declarations carry their `.js` extension, so a consumer no longer gets `TS2834`, nor loses names to `any`, with `skipLibCheck` off or on. The package no longer ships declaration maps (`.d.ts.map`).

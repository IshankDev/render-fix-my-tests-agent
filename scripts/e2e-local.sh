#!/bin/bash
# 5 end-to-end runs, local executor (Render Sandboxes blocked by 402), simulated human approval.
for i in 1 2 3 4 5; do
  LOCAL=1 timeout 900 npx tsx src/trigger.ts local-e2e-$i 1 2>&1 | head -3
done
echo E2E_DONE

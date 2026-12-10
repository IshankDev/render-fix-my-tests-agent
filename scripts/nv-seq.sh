#!/bin/bash
cd /workspace/render/agent
for spec in "$@"; do
  tag=${spec%%:*}; m=${spec#*:}
  LOCAL=1 TARGET=fork PLANNER_MODEL=$m APPROVAL_POLLS=6 APPROVAL_SLEEP=10s timeout 750 npx tsx src/trigger.ts local-nv-$tag 1 > /workspace/render/runs/nv-$tag.out 2>&1
done
echo NVSEQ_DONE

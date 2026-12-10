#!/bin/bash
# usage: verify.sh repo sha srcfiles(comma) -> prints JSON line
repo=$1; sha=$2; src=${3//,/ }
d=$(mktemp -d /tmp/bv-XXXX); cd $d
git clone -q https://github.com/$repo r 2>/dev/null && cd r && git checkout -q $sha || { echo "{\"repo\":\"$repo\",\"sha\":\"$sha\",\"ok\":false,\"why\":\"clone\"}"; exit; }
t0=$(date +%s)
npm install --no-audit --no-fund --ignore-scripts --loglevel=error >/dev/null 2>&1 || { echo "{\"repo\":\"$repo\",\"sha\":\"$sha\",\"ok\":false,\"why\":\"install\"}"; rm -rf $d; exit; }
timeout 120 npx ava test.js >/tmp/bv-$sha-fixed.log 2>&1; fixed=$?
git show $sha -- $src | git apply -R 2>/dev/null || { echo "{\"repo\":\"$repo\",\"sha\":\"$sha\",\"ok\":false,\"why\":\"revert\"}"; rm -rf $d; exit; }
timeout 120 npx ava test.js >/tmp/bv-$sha-broken.log 2>&1; broken=$?
nf=$(grep -cE "✘|✖" /tmp/bv-$sha-broken.log)
ok=false; [ $fixed -eq 0 ] && [ $broken -ne 0 ] && ok=true
echo "{\"repo\":\"$repo\",\"sha\":\"$sha\",\"ok\":$ok,\"fixedExit\":$fixed,\"brokenExit\":$broken,\"failLines\":$nf,\"secs\":$(( $(date +%s)-t0 ))}"
rm -rf $d

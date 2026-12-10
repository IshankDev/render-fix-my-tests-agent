# Pull this workflow's JSON event lines from Render's logs API for one jobId. Usage: events.py <jobId> <startISO> <endISO>
import os,sys,json,urllib.request,urllib.parse
job,start,end=sys.argv[1:4]
H={"Authorization":"Bearer "+os.environ["RENDER_API_KEY"],"Accept":"application/json"}
out=[];seen=set()
while True:
  q=urllib.parse.urlencode({"ownerId":"tea-dcd3p02vcj2c73beaifg","resource":"wfl-dcda07etlv9c73b5bt2g","startTime":start,"endTime":end,"limit":100,"direction":"forward"})
  d=json.load(urllib.request.urlopen(urllib.request.Request("https://api.render.com/v1/logs?"+q,headers=H)))
  for l in d.get("logs",[]):
    m=l.get("message","")
    if m.startswith("{") and f'"jobId":"{job}"' in m and m not in seen: seen.add(m); out.append(json.loads(m))
  if not d.get("hasMore"): break
  start=d.get("nextStartTime") or d["logs"][-1]["timestamp"]
open(f"/workspace/render/agent/runs/events-{job}.jsonl","w").write("".join(json.dumps(e)+"\n" for e in out))
for e in out: print(e["ts"][11:23], e.get("step"), {k:v for k,v in e.items() if k in("createMs","ms","passed","exitCode","model","edits","approved","url","issue","boxId","injected","inputTokens","outputTokens","usage")})

import os,json,urllib.request,re,sys
H={"Authorization":"Bearer "+os.environ["GITHUB_TOKEN"],"Accept":"application/vnd.github+json"}
def gh(p):
    return json.load(urllib.request.urlopen(urllib.request.Request("https://api.github.com"+p,headers=H)))
repos=sys.argv[1:]
out=[]
for r in repos:
    try: cs=gh(f"/repos/{r}/commits?path=test.js&per_page=100&since=2021-06-01T00:00:00Z")
    except Exception as e: print(r,'ERR',e,file=sys.stderr); continue
    for c in cs:
        msg=c['commit']['message'].split('\n')[0]
        if not re.search(r'\bfix',msg,re.I) or re.search(r'typo|lint|readme|docs|types?\b|tsd|ci\b',msg,re.I): continue
        d=gh(f"/repos/{r}/commits/{c['sha']}")
        files=[f['filename'] for f in d['files']]
        src=[f for f in files if re.match(r'^(index|source/[^/]+|lib/[^/]+)\.?[^/]*\.(js|mjs|ts)$',f) and not f.endswith('.d.ts') and 'test' not in f]
        other=[f for f in files if f not in src and f not in('test.js','readme.md','index.d.ts','index.test-d.ts','package.json')]
        if src and 'test.js' in files and not other and len(src)<=2:
            out.append({"repo":r,"sha":c['sha'][:10],"msg":msg,"src":src,"date":c['commit']['author']['date'][:10]})
            print(r,c['sha'][:10],c['commit']['author']['date'][:10],src,msg)
json.dump(out,open('candidates.json','a' if False else 'w'),indent=1)

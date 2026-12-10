import re, sys, json

log=open(sys.argv[1]).read()
pat=re.compile(r'::error file=([^,]+),line=(\d+)::E-NEEDLE ([^:]+):(\d+)(?:-(\d+))?: no needle occurs in the range; tried (.*)$', re.M)
cache={}
def lines_of(path):
    if path not in cache:
        cache[path]=open(path,encoding='utf-8',errors='replace').read().splitlines()
    return cache[path]

fixed=0
# group errors per doc file+line to handle replacement robustly
for m in pat.finditer(log):
    doc, docline, target, start, end, tried = m.group(1), int(m.group(2)), m.group(3), int(m.group(4)), m.group(5), m.group(6)
    end = int(end) if end else start
    needles=re.findall(r'"((?:[^"\\]|\\.)*)"', tried)
    needles=[n.replace('\\"','"').replace('\\\\','\\') for n in needles]
    tlines=lines_of(target)
    cands=[]
    for i,line in enumerate(tlines,1):
        if any(n and n in line for n in needles):
            cands.append(i)
    if not cands:
        print(f"NO MATCH {target} for doc {doc}:{docline}")
        continue
    best=min(cands, key=lambda c: (abs(c-start), c))
    newe = best if end==start else best+(end-start)
    old=f"{target}:{start}" if end==start else f"{target}:{start}-{end}"
    new=f"{target}:{best}" if end==start else f"{target}:{best}-{newe}"
    dl=open(doc,encoding='utf-8').read().splitlines(keepends=True)
    if dl[docline-1].count(old)==0:
        print(f"NOT IN LINE {doc}:{docline} <- {old}")
        continue
    dl[docline-1]=dl[docline-1].replace(old,new)
    open(doc,'w',encoding='utf-8').write(''.join(dl))
    fixed+=1
    print(f"{doc}:{docline} {old} -> {new}")
print("fixed", fixed)

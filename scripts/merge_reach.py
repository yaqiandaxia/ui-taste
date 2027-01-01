"""Join supplemental interaction evidence without erasing the initial verdict."""
import argparse
import collections
import csv
import gzip
import hashlib
import json
from pathlib import Path


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def merge(source, runs, out):
    with source.open(encoding="utf-8-sig") as stream:
        rows = [r for r in csv.DictReader(stream, delimiter="\t", quoting=csv.QUOTE_NONE) if r['unseen']]
    key = lambda q: (q['side'], q['scene'], q['node'])
    original = {key(r):r for r in rows}
    require(original and len(original)==len(rows), "Duplicate or empty input")
    jobs, evidence = {}, collections.defaultdict(list)
    for i,folder in enumerate(runs):
        plan=json.loads((folder/'plan.json').read_bytes())
        if not i:
            baseline=plan['planHash']
            require(plan['request']==digest(source), "Changed source inventory")
        require(plan['planHash']==baseline, "Different capture plans")
        seen=set()
        for serial,sha,count in plan['jobs']:
            if not i:
                jobs[serial]=sha
            require(jobs.get(serial)==sha, "Different source receipts")
            items=json.loads(gzip.decompress((folder/f'{serial}.json.gz').read_bytes()))
            require(len(items)==count, "Incomplete job")
            for q in items:
                k=key(q)
                require(k in original and k not in seen and q['path']==original[k]['path'], "Unknown or repeated node")
                require(q['needs']==original[k]['unseen'].split(','), "Changed obligations")
                seen.add(k)
                if evidence[k]:
                    require(evidence[k][0][1]==serial, "Changed source scene")
                for name,v in q['evidence'].items():
                    shot=(folder/v['png']).resolve()
                    require(folder.resolve() in shot.parents and digest(shot)==v['hash'], "Changed image")
                    if name=='keyboard':
                        require(v['active'] and v['keyboard'], "Unproven focus")
                evidence[k].append((i,serial,q))
        require(len(seen)==plan['count'] and (i or seen==original.keys()), "Incomplete inventory")
    out.mkdir(parents=True)
    totals=collections.Counter()
    with (out/'ledger.tsv').open('x',encoding='utf-8-sig') as f:
        w=csv.writer(f,delimiter='\t')
        w.writerow(['side','scene','node','original','verdict','required','direct','recovered','remaining','attempts','details'])
        for k,r in original.items():
            need=set(r['unseen'].split(','))
            direct,recovered=set(),set()
            reason=[]
            for i,serial,q in evidence[k]:
                reason.append((i,serial,q.get('error')or q.get('reason'),q.get('blocker')))
                if q.get('error'):
                    continue
                for state,v in q['evidence'].items():
                    items=recovered if v['recovered'] else direct
                    items.add(state)
                    if state=='keyboard':
                        items.add('focus')
            status='complete' if need<=direct else 'partial' if need&direct else 'recovery-only' if need&recovered else 'unverified'
            totals[status]+=1
            totals['required']+=len(need)
            totals['verified']+=len(need&direct)
            def text(a):
                return ','.join(sorted(a))
            w.writerow([*k,r['reason'],status,text(need),text(direct),text(recovered),text(need-direct),len(reason),json.dumps(reason,ensure_ascii=False)])
    totals['nodes']=len(rows)
    (out/'summary.json').write_text(json.dumps(totals))
    print(dict(totals))
    return 0 if totals['complete']==len(rows) else 2


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('source',type=Path)
    parser.add_argument('output',type=Path)
    parser.add_argument('runs',nargs='+',type=Path)
    args=parser.parse_args()
    raise SystemExit(merge(args.source,args.runs,args.output))

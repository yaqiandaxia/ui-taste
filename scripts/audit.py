#!/usr/bin/env python3
"""Run the existing independent checks, index every observation, print a short digest."""
import argparse
import csv
import gzip
import hashlib
import json
import subprocess
import sqlite3
import triage
from states import Coverage
import sys
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CLI = ROOT / "visual/cli.mjs"


def load(file, digest=None):
    data = file.read_bytes()
    if digest and hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Changed evidence {file}")
    return json.loads(gzip.decompress(data) if file.suffix == ".gz" else data)


def save(file, value):
    with file.open("x", encoding="utf-8") as stream:
        json.dump(value, stream, ensure_ascii=False, indent=2)


def identifier(name):
    if not isinstance(name, str) or not name or name in {".", ".."} or "/" in name or "\\" in name:
        raise ValueError(f"Invalid identifier {name!r}")
    return name


def index_rows(snapshot):
    result = {}
    for frame in snapshot["frames"]:
        for row in frame["rows"]:
            key = row["id"]
            if key in result:
                raise ValueError("Duplicate raw node")
            pos = row.get("styleIndex")
            style = frame["styles"][pos] if isinstance(pos, int) and pos >= 0 else None
            result[key] = (row, style)
    return result


def inspect_pair(base, impl, detail, emit):
    """Independently check the partition and all computed CSS, including equal outer boxes."""
    left, right = map(index_rows, (base, impl))
    stores = {"reference": left, "implementation": right}
    used = {k: set() for k in stores}

    def take(side, key):
        if key in used[side]:
            raise ValueError(f"Reused node {side} {key}")
        used[side].add(key)
        return stores[side][key]

    for row in detail["pending"]:
        take(row["side"], row["id"])
        emit("identity", row["cause"], [row["side"], row["id"]], row.get("candidates", []))
    cache = {}
    for pair in detail["matched"]:
        keys = pair["ids"]
        (a, x), (b, y) = take("reference", keys[0]), take("implementation", keys[1])
        if not x or not y:
            emit("gap", "computed-style", keys)
            continue
        token = id(x), id(y)
        if token not in cache:
            cache[token] = {k: [x.get(k), y.get(k)] for k in sorted(x.keys() | y.keys())
                            if x.get(k) != y.get(k)}
        changes = cache[token]
        same_box = a["rect"] == b["rect"]
        if changes:
            emit("css", "same-box" if same_box else "changed-box", keys, changes)
        if same_box:
            for name in ("icons", "texts", "pseudo", "parts"):
                if name in pair["diffs"]:
                    emit("inner", name, keys, pair["diffs"][name])
            if pair["local"]["status"] != "same":
                emit("inner", "pixels", keys, pair["local"])
        for r in (a, b):
            if r["state"]["keyboard"] and not r["state"]["focus"]:
                emit("gap", "keyboard-vs-focus", keys)
    for side in stores:
        if used[side] != set(stores[side]):
            raise ValueError("Lost raw nodes on " + side)
    return len(left), len(right)


def check_signals(folder, required):
    wanted = {}
    for item in required:
        checks = item.get("checks", [])
        if not isinstance(checks, list):
            raise ValueError("Invalid checks")
        for rule in checks:
            if not isinstance(rule,dict) or rule.keys() - {"object","field","phase","value"}:
                raise ValueError("Unexpected check format")
            key = item["scene"], item["state"], rule.get("phase","static"), rule["object"], rule["field"]
            if key in wanted or not all(isinstance(k,str) and k for k in key):
                raise ValueError("Duplicate or invalid check")
            wanted[key] = rule
    if not wanted:
        return []
    results = {}
    with (folder / "signals.tsv").open(encoding="utf-8-sig") as f:
        csv.field_size_limit(sys.maxsize)
        for row in csv.DictReader(f, delimiter="\t", quoting=csv.QUOTE_NONE):
            key = tuple(row[k] for k in ("scene","state","phase","object","field"))
            if key not in wanted:
                continue
            if key in results:
                raise ValueError("Ambiguous signal")
            a, b = row["reference"],row["implementation"]
            rule = wanted[key]
            status = ("unverified" if not a or not b or row["result"]=="unverified" else
                      "reference-changed" if "value" in rule and str(rule["value"])!=a else
                      "different" if a!=b or row["result"]!="same" else "same")
            results[key] = [*key,status,a,b,row["evidence"]]
    return [results.get(k,[*k,"missing",None,None,None]) for k in wanted]


def audit(args):
    if args.before and args.before_side:
        raise ValueError("Choose --before or --before-side")
    out = args.out.resolve()
    out.mkdir(parents=True)
    codes, counts, problems = {}, Counter(), []
    # Freeze independent expectations before invoking a trusted browser adapter.
    required = load(args.expected) if args.expected else []
    if args.full and not args.expected:
        raise ValueError("Full audits require --expected")
    if args.expected:
        if not isinstance(required, list) or not required:
            raise ValueError("Expected a non-empty list of states")
        seen = set()
        for item in required:
            valid = {"scene", "state", "reference", "implementation",
                     "referenceResources", "implementationResources", "checks"}
            if not isinstance(item, dict) or item.keys() - valid:
                raise ValueError("Unknown expectation field")
            slot = identifier(item["scene"]), identifier(item["state"])
            if slot in seen:
                raise ValueError("Duplicate state expectation")
            seen.add(slot)
            for role in ("reference", "implementation"):
                if args.full and role not in item:
                    raise ValueError("Declare both sides of each full-audit state")
                spec = item.get(role, {})
                if not isinstance(spec, dict) or any(not k or type(n) is not int or n < 0
                                                     for k, n in spec.items()):
                    raise ValueError("Invalid anchor counts")
                resources = item.get(role + "Resources", [])
                if not isinstance(resources, list) or any(not isinstance(d, str) or len(d) != 64
                                                           for d in resources):
                    raise ValueError("Invalid resource digest list")
        save(out / "expected.json", required)
    cfg = vars(args).copy()
    save(out / "inputs.json", {k: str(v) for k, v in cfg.items() if v is not None})

    def step(name, *cmd, allowed=(0, 1, 2)):
        with (out / (name + ".log")).open("xb") as log:
            status = subprocess.run(cmd, stdout=log, stderr=subprocess.STDOUT).returncode
        codes[name] = status
        if status not in allowed:
            problems.append(name)
        return status

    def tool(name, *cmd, **kw):
        return step(name, "node", CLI, *cmd, **kw)

    if args.source:
        src = load(args.source)
        if src.get("run"):
            raise ValueError("--source needs static inputs; use --run to select the capture")
        tool("syntax", "structure", args.source, out / "syntax")
        tool("static", "source", args.source, out / "static")
    run = args.run.resolve() if args.run else out / "run"
    if args.plan:
        tool("capture", "capture", args.plan, run)
    # A broken branch must not turn a different branch green.
    if args.coverage:
        step("coverage", sys.executable, ROOT / "check_coverage.py", *args.coverage, allowed=(0, 2))
    if args.scope:
        step("strict", sys.executable, ROOT / "check_fidelity.py",
             *args.scope[:2], "--plan", args.scope[2], allowed=(0, 2, 3))
    if not (run / "manifest.json").is_file():
        raise ValueError("No completed capture; see capture.log")
    m = load(run / "manifest.json")
    side = identifier(args.side)
    if side == m["reference"] or side not in m["sides"]:
        raise ValueError("Unknown implementation side")
    jobs = [j for j in m["jobs"] if j["side"] == side]
    if not jobs:
        raise ValueError("Empty scope")
    # Run against raw receipts, never a cached pass/fail marker.
    tool("export", "strict", run, out / "inventory", side, allowed=(0,))
    if codes["export"] == 0:
        inv = out / "inventory"
        step("fidelity", sys.executable, ROOT / "check_fidelity.py", inv / "reference.json",
             inv / "implementation.json", "--plan", inv / "plan.json", allowed=(0, 2, 3))
    tool("channels", "channels", run, out / "channels", side)
    tool("comparison", "compare", run, out / "comparison", side)
    if "comparison" not in problems:
        tool("attribution", "attribute", out / "comparison", out / "attribution")
        if args.before_side:
            if args.before_side in (side,m["reference"]) or args.before_side not in m["sides"]:
                raise ValueError("Invalid --before-side")
            args.before = out / "before"
            tool("before", "compare", run, args.before, args.before_side)
            step("impact", "node", CLI.with_name("impact.mjs"), run,
                 args.before_side, side, out / "impact")
        if args.before and "before" not in problems:
            tool("regression", "regress", args.before, out / "comparison", out / "regression")
        if args.source:
            for key in ("html", "react"):
                src[key] = [str((args.source.resolve().parent / v).resolve()) for v in src[key]]
            if src.get("reactHashes"):
                src["reactHashes"] = str((args.source.resolve().parent / src["reactHashes"]).resolve())
            src.update(run=str(run), side=side, reportDir=str(out / "comparison"))
            save(out / "linked.json", src)
            tool("linked", "source", out / "linked.json", out / "linked")
    if args.subset:
        tool("resolution", "resolve", run, out / "resolution", side, args.subset)
    if "channels" in problems or "comparison" in problems:
        save(out / "errors.json", {"codes": codes, "errors": problems})
        raise ValueError(f"Evidence invalid: {problems}")
    ch = out / "channels"
    codes.update(load(ch / "codes.json"))
    v = load(ch / "visual.json")
    entries = {(x["scene"], x["state"]): x for x in v["states"]}
    if len(entries) != len(jobs) or v["planHash"] != m["planHash"]:
        raise ValueError("Different scope")
    signals = check_signals(ch,required)
    if signals:
        save(out/"checks.json",signals)
        codes["checks"]=2 if any(r[5]!="same" for r in signals) else 0
    coverage = Coverage()
    groups = Counter()
    with gzip.open(out / "review.jsonl.gz", "xt", encoding="utf-8") as stream:
        def emit(kind, field, ids=None, values=None):
            counts[kind] += 1
            groups[kind, field] += 1
            stream.write(json.dumps([scene, state, kind, field, ids, values], ensure_ascii=False) + "\n")

        for item in required:
            scene, state = item["scene"], item["state"]
            if (scene, state) not in entries:
                emit("gap", "unplanned-state")
        for job in jobs:
            scene, state = job["scene"], job["state"]
            if args.full and (scene, state) not in seen:
                emit("gap", "undeclared-state")
            entry = entries[scene, state]
            if entry["status"] == "blocked":
                emit("blocked", "capture", entry["serial"])
                continue
            def snapshot(i):
                r = m["results"][i]
                return load(run / identifier(r["raw"]), r["digest"])
            raw = list(map(snapshot, entry["serial"]))
            if args.source and src.get("documentHash") and not any(
                r.get("type") == "document" and r.get("sha256") == src["documentHash"]
                for r in raw[0]["resources"]
            ):
                emit("gap", "source-document")

            report = load(ch / identifier(entry["file"]))
            for specimen in raw:
                coverage.record(specimen, job.get("actions", []))
            a, b = inspect_pair(*raw, report, emit)
            counts["reference"] += a
            counts["implementation"] += b
            if report["gaps"]:
                emit("gap", "channel", entry["serial"], report["gaps"])
            if report["screen"]["status"] != "equal":
                emit("screen", report["screen"]["status"], entry["serial"], report["screen"])
            for item in required:
                if (item["scene"], item["state"]) != (scene, state):
                    continue
                for key, sample in zip(("reference", "implementation"), raw):
                    ids = Counter(alias for f in sample["frames"] for r in f["rows"] for alias in r["aliases"])
                    for alias, n in item.get(key, {}).items():
                        if type(n) is not int or n < 0:
                            raise ValueError("Bad expected instance count")
                        actual = sum(c for name, c in ids.items() if name == alias or name.startswith(alias + "["))
                        if actual != n:
                            emit("gap", "expected-count", [key, alias], [n, actual])
                    for digest in item.get(key + "Resources", []):
                        if not any(r.get("sha256") == digest and digest for r in sample["resources"]):
                            emit("gap", "resource", [key, digest])
        pending = coverage.finish(out)
        for scene,state,side_name,issue in coverage.gaps:
            emit("gap",issue,[side_name])
        for scene,side_name,node,reason,unseen in pending:
            state = "default"
            emit("state-gap",reason,[side_name,node],unseen)
        for scene,state,phase,obj,field,verdict,ref,impl,proof in signals:
            if verdict!="same":
                emit("checks",field,[phase,obj],[verdict,ref,impl,proof])
        if args.before and "regression" in codes and "regression" not in problems:
            with (out / "regression/regression.tsv").open(encoding="utf-8-sig") as f:
                lines = csv.reader(f, delimiter="\t", quoting=csv.QUOTE_NONE)
                next(lines)
                for scene, state, obj, field, status, x, y in lines:
                    if status not in ("unchanged", "screen-equal"):
                        emit("regression", status, [obj, field], [x, y])
    if (counts["reference"], counts["implementation"]) != (v["reference"], v["implementation"]):
        raise ValueError("Incorrect inventory totals")
    with (out / "groups.tsv").open("x", encoding="utf-8-sig") as f:
        csv.writer(f, delimiter="\t").writerows([["category","field","count"]]+[[*k,n] for k,n in groups.most_common()])
    codes["evidence"] = 2 if counts["gap"] or counts["css"] or counts["blocked"] else 0
    status = 3 if problems else 2 if any(codes.values()) else 0
    if args.full and pending:
        codes["stateCoverage"] = 2
        if status == 0:
            status = 2
    diagnosis=triage.index(run,out)
    if args.reach and pending:
        tool("reach", "reach", args.reach, run, out / "state-coverage.tsv", out / "reach")
        if "reach" in problems:
            status = 3
        else:
            diagnosis["reach"] = load(out / "reach/summary.json")
            if codes["reach"] and not status:
                status = 2
    if "impact" in codes and "impact" not in problems:
        diagnosis["impact"] = load(out / "impact/summary.json")
    if args.gallery:
        triage.gallery(run,out,m,side,args.before_side)
    if args.before and (out/"regression/summary.json").exists():
        diagnosis["newEvidence"]=triage.regressions(run,out,m,side,args.before_side)
        diagnosis["regression"]=load(out/"regression/summary.json")
    if signals:
        diagnosis["checks"]=dict(Counter(r[5] for r in signals))
    summary = {"diagnosis":diagnosis,"status":status,"codes":codes,"errors":problems,"planHash":m["planHash"],"side":side,
               "states":len(jobs),"failedVisual":v["failed"],"paired":v["paired"],"counts":dict(counts),
               "unmatched":v["unmatched"],"expected":len(required),"manualReviewRequired":True}
    save(out / "summary.json", summary)

    if args.brief:
        print(json.dumps(dict(status=status,codes=codes,states=len(jobs),blocked=counts["blocked"],
            gaps=counts["gap"],statesToCheck=len(pending),groups=diagnosis["groups"],checks=diagnosis.get("checks"),
            new=diagnosis.get("regression",{}).get("new"),review=True, **({"reach":diagnosis["reach"]} if "reach" in diagnosis else {})),
            ensure_ascii=False, separators=(",",":")))
    else:
        print(json.dumps(summary, ensure_ascii=False))
    return status


def show(args):
    if not 1 <= args.limit <= 20 or args.offset < 0:
        raise ValueError("Invalid page")
    if args.shifts:
        shifts = load(args.show / "impact/shifts.json")
        for row in shifts[args.offset:args.offset+args.limit]:
            print(json.dumps(row, ensure_ascii=False)[:400])
        return 0
    if args.new:
        with (args.show/"new.jsonl").open(encoding="utf8") as f:
            results = (json.loads(line) for line in f)
            results = (v for v in results if (args.scene is None or v["scene"]==args.scene)
                       and (args.state is None or v["state"]==args.state)
                       and (args.field is None or v["field"]==args.field))
            for i,v in enumerate(results):
                if i>=args.offset+args.limit:
                    break
                if i>=args.offset:
                    print(json.dumps(v,ensure_ascii=False)[:500])
        return 0
    if args.item is not None:
        print(json.dumps(triage.explain(args.show,args.item,args.limit,args.offset),ensure_ascii=False))
        return 0
    if args.top:
        for result in triage.query(args.show,args.limit,args.offset,args.scene,args.state,
                                   args.property or args.field,args.kind,args.subject):
            print(json.dumps(result,ensure_ascii=False))
        return 0
    total = 0
    with gzip.open(args.show / "review.jsonl.gz","rt",encoding="utf-8") as f:
        for line in f:
            row = json.loads(line)
            if any(v is not None and row[i] != v for i,v in enumerate((args.scene,args.state,args.kind,args.field))):
                continue
            if args.property:
                if row[2] != "css" or not isinstance(row[5], dict) or args.property not in row[5]:
                    continue
                row[5] = {args.property: row[5][args.property]}
                line = json.dumps(row, ensure_ascii=False)
            if args.offset <= total < args.offset+args.limit:
                print(line.strip()[:400])
            total += 1
    print("matches", total)
    return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    group = parser.add_mutually_exclusive_group(required=True)
    for k in ("plan","run","show"):
        group.add_argument("--"+k,type=Path)
    for k in ("out","before","source","expected","subset"):
        parser.add_argument("--"+k,type=Path)
    for k in ("scene","state","kind","field","side","property"):
        parser.add_argument("--"+k)
    parser.add_argument("--reach", type=Path)
    parser.add_argument("--gallery",action="store_true")
    parser.add_argument("--shifts",action="store_true")
    parser.add_argument("--new",action="store_true")
    parser.add_argument("--brief",action="store_true")
    parser.add_argument("--top",action="store_true")
    parser.add_argument("--subject")
    parser.add_argument("--item",type=int)
    parser.add_argument("--before-side")
    parser.add_argument("--full", action="store_true")
    parser.add_argument("--coverage",type=Path,nargs=2)
    parser.add_argument("--scope",type=Path,nargs=3)
    parser.add_argument("--offset",type=int,default=0)
    parser.add_argument("--limit",type=int,default=3)
    args=parser.parse_args()
    if not args.show and not (args.out and args.side):
        parser.error("need --side and --out")
    try:
        sys.exit(show(args) if args.show else audit(args))
    except (OSError,ValueError,KeyError,IndexError,TypeError,sqlite3.Error,csv.Error) as e:
        print(str(e)[:400],file=sys.stderr)
        sys.exit(3)

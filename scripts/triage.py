"""Supplementary offline diagnosis. Nothing in this index waives an audit finding."""
import collections
import gzip
import hashlib
import json
import re
import sqlite3
import sys
from functools import lru_cache
from pathlib import Path


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True)


def read(path, digest=None):
    data = path.read_bytes()
    if digest and hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("Changed evidence: " + path.name)
    return json.loads(gzip.decompress(data) if path.suffix == ".gz" else data)


def inside(root, name):
    p = (root / name).resolve()
    if root.resolve() not in p.parents:
        raise ValueError("Invalid evidence path")
    return p


def raw(run, receipt):
    if not receipt.get("digest"):
        raise ValueError("Missing snapshot digest")
    d = read(inside(run, receipt["raw"]), receipt["digest"])
    if any(d[k] != receipt[k] for k in ("side", "scene", "state", "serial", "imageHash")):
        raise ValueError("Mismatched snapshot")
    return [node for frame in d["frames"] for node in frame["rows"]]


def location(x):
    return f"{x['file']}:{x['line']}:{x['column']}"


def keys(part):
    return set(re.findall(r"[.#][\w-]+", part))


class Sources:
    """Index parser output once. These are candidates, never cascade decisions."""
    def __init__(self, file):
        self.nodes = collections.defaultdict(set)
        self.rules = collections.defaultdict(set)
        if not file.is_file():
            return
        data = read(file)
        for n in data["nodes"]:
            a = n["attrs"]
            for attr in ("class", "className", "id"):
                value = a.get(attr)
                if not isinstance(value, str):
                    continue
                for token in re.findall(r"[\w-]+", value):
                    self.nodes[("#" if attr == "id" else ".") + token].add(location(n))
        for rule in data["rules"]:
            for sel in rule.get("selectors", []):
                for kind, value, *_ in sel.get("right", []):
                    if kind not in ("class", "id", "tag"):
                        continue
                    token = {"id": "#", "class": ".", "tag": ""}[kind] + value
                    context = tuple({"id":"#", "class":".", "tag":""}[k]+v
                                    for k,v,*_ in sel.get("context",[]) if k in ("class","tag","id"))
                    needed = tuple({"id":"#", "class":".", "tag":""}[k]+v
                                   for k,v,*_ in sel.get("right",[]) if k in ("class","tag","id"))
                    for dec in rule.get("declarations", []):
                        self.rules[token, dec["prop"]].add((location(dec),context,needed))

    @lru_cache(maxsize=4096)
    def lookup(self, path, field):
        parts = path.split(" > ")
        prop = re.sub("[A-Z]", lambda m: "-" + m.group().lower(), field)
        props = {prop, "all"}
        if prop.startswith(("background-", "border-", "transition-", "animation-", "font-")):
            props.add(prop.split("-")[0])
        if prop in ("x", "y", "width", "height", "rect"):
            props.update(("margin", "padding", "gap", "transform", "width", "height"))
        if prop in ("color", "background-color"):
            props.update(("fill", "stroke"))
        declarations, components = [], []
        tokens = [keys(v) | {re.split("[.#]", v)[0]} for v in parts]
        for i in range(len(parts)-1,-1,-1):
            ancestry = set().union(*tokens[:i])
            hits = {}
            for token in tokens[i]:
                for prop_name in props:
                    for ref, context, needed in self.rules[token, prop_name]:
                        if not set(needed) <= tokens[i] or not set(context) <= ancestry:
                            continue
                        rank = (len(context)+len(needed), prop_name == prop, token.startswith((".","#")))
                        hits[ref]=max(rank,hits.get(ref,rank))
            declarations.extend(h for h in sorted(sorted(hits),key=hits.get,reverse=True)
                                if h not in declarations)
            if not components:
                components = sorted({v for t in tokens[i] for v in self.nodes[t]})
        return {"declarations": declarations, "components": components}


def signature(row):
    return (row["scene"], row["state"])


def short_class(p):
    return re.sub(r"#[^. ]+|\.css-[\w-]+", "", p.split(" > ")[-1])[:100]


def row_key(row):
    return (row["scope"][0], row["kind"], row["label"])


def mapping(rows):
    return {r["id"]: r for r in rows}


def candidates(rows):
    by_name = collections.defaultdict(list)
    for r in rows:
        if r["label"]:
            by_name[row_key(r)].append(r)
    return by_name


def visible(r):
    return r["hit"] == "self" and not r.get("unstable")


def painted(r):
    p = r["paint"]
    return (p.get("backgroundImage", "none") != "none" or
            p.get("backgroundColor") not in (None, "transparent", "rgba(0, 0, 0, 0)") or
            p.get("borderWidth") not in (None, "0px"))


def enclosing(r, index):
    """Find the painted ancestor of a transparent caption without crossing a control."""
    p = r
    visited = set()
    while p and not painted(p) and p["id"] not in visited:
        visited.add(p["id"])
        p = index.get(p["parentId"])
        if not p or p["label"] != r["label"] or p["scope"] != r["scope"]:
            return r
    return p if p and painted(p) else r


def diagnostics(db, run, out, manifest, review):
    locators = [Sources(out / "linked" / (name + ".json.gz")) for name in ("html", "react")]
    notices = collections.Counter()
    db.executescript("""
    CREATE TABLE finding (scene, state, kind, field, subject, expected, actual,
      left_id, right_id, left_path, right_path, pixels, priority);
    CREATE TABLE source (side, path, field, candidates, PRIMARY KEY(side,path,field));
    CREATE TABLE screen (scene, state, ref, impl, pixels, blocked);
    """)
    located = set()
    def add(kind, field, x, y, a, b, px=None, priority=1):
        subject = short_class(y["path"])
        db.execute("INSERT INTO finding VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                   (scene, state, kind, field, subject, compact(a), compact(b),
                    x["id"], y["id"], x["path"], y["path"], px, priority))
        notices[kind] += 1
        for side, r in enumerate([x, y]):
            token = side, r["path"], field
            if token not in located:
                located.add(token)
                db.execute("INSERT INTO source VALUES(?,?,?,?)",
                           (*token, compact(locators[side].lookup(r["path"], field))))

    for entry in review["states"]:
        scene, state = signature(entry)
        left, right = (manifest["results"][i] for i in entry["serial"])
        blocked = entry["status"] == "blocked"
        db.execute("INSERT INTO screen VALUES(?,?,?,?,?,?)",
                   (scene, state, left.get("png"), right.get("png"),
                    entry.get("screen", {}).get("changed"), blocked))
        if blocked:
            continue
        l, r = raw(run, left), raw(run, right)
        a, b = mapping(l), mapping(r)
        detail = read(inside(out / "channels", entry["file"]))
        if detail["serial"] != entry["serial"] or signature(detail) != (scene, state):
            raise ValueError("Changed comparison")
        seen = set()
        def compare(x, y, kind, px):
            pair = x["id"], y["id"]
            if pair in seen:
                return
            if not visible(x) or not visible(y):
                return
            seen.add(pair)
            samples = x["label"] != y["label"]
            risk = "content" if samples else kind
            priority = 1 if samples else (4 if px and x["rect"] == y["rect"] else 3)
            if x["rect"] != y["rect"]:
                add(risk, "rect", x, y, x["rect"], y["rect"], px, priority)
            for group in ("paint", "font", "motion"):
                for key in sorted(x[group].keys() | y[group].keys()):
                    old, new = x[group].get(key), y[group].get(key)
                    if old == new:
                        continue
                    if key in ("borderColor", "borderStyle") and x["paint"]["borderWidth"] == y["paint"]["borderWidth"] == "0px":
                        continue  # Remains in full audit, not promoted as a painted border.
                    add(risk, key, x, y, old, new, px, priority)
            for key in ("icons", "pseudo", "texts"):
                if x.get(key) != y.get(key):
                    add(risk, key, x, y, x.get(key), y.get(key), px, priority)
            if not samples and x["label"]:
                u, v = enclosing(x, a), enclosing(y, b)
                if (u["id"],v["id"]) != pair:
                    compare(u, v, "wrapper", None)

        # The outer frame may be the sole visible hit while the inner text is
        # measured in another node. These comparisons do not change pair IDs.
        for pair in detail["matched"]:
            i, j = pair["ids"]
            compare(a[i], b[j], "paired", pair["local"].get("changed"))
        # Supplementary reverse pass. Never promote these suggestions to confirmed matches.
        ca, cb = candidates(l), candidates(r)
        for k in sorted(ca.keys() & cb.keys()):
            if len(ca[k]) == len(cb[k]) == 1:
                compare(ca[k][0], cb[k][0], "candidate", None)

        def by_box(rows):
            result = collections.defaultdict(list)
            for node in rows:
                if visible(node) and node["label"] and len(node["label"]) < 100:
                    result[node["label"], tuple(node["rect"])].append(node)
            return result
        ca, cb = by_box(l), by_box(r)
        for k in sorted(ca.keys() & cb.keys()):
            if len(ca[k]) == len(cb[k]) == 1:
                compare(ca[k][0], cb[k][0], "same-box-hint", None)
    db.executescript("""
    CREATE INDEX subjects ON finding(subject,field,kind);
    CREATE INDEX slots ON finding(scene,state);
    CREATE TABLE groups AS SELECT min(rowid) example, count(*) frequency,
      max(priority) priority, kind,field,subject,expected,actual FROM finding
      GROUP BY kind,field,subject,expected,actual;
    """)
    return notices


def index(run, out):
    m = read(run / "manifest.json")
    visual = read(out / "channels/visual.json")
    if visual["planHash"] != m["planHash"]:
        raise ValueError("Plan mismatch")
    if visual["side"] not in m["sides"] or visual["side"] == m["reference"]:
        raise ValueError("Wrong side")
    expected=[(r["scene"],r["state"]) for r in m["jobs"] if r["side"]==visual["side"]]
    if [signature(v) for v in visual["states"]] != expected:
        raise ValueError("Incomplete diagnosis")
    p = out / "findings.sqlite"
    if p.exists():
        raise ValueError("Index already exists")
    db = sqlite3.connect(p.with_suffix(".partial"))
    try:
        counts = diagnostics(db, run, out, m, visual)
        n = db.execute("SELECT count(*) FROM groups").fetchone()[0]
        db.commit()
    finally:
        db.close()
    p.with_suffix(".partial").rename(p)
    return {"groups": n, "observations": dict(counts)}


def query(folder, limit, offset, scene=None, state=None, field=None, kind=None, subject=None):
    db = sqlite3.connect((folder / "findings.sqlite").resolve().as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    try:
        args = {k:v for k,v in dict(scene=scene,state=state,field=field,kind=kind,subject=subject).items() if v is not None}
        clauses = " AND ".join(k+"=?" for k in args) or "1"
        sql = f"""SELECT min(rowid) example,count(*) frequency,max(priority) score
                 FROM finding WHERE {clauses} GROUP BY kind,field,subject,expected,actual
                 ORDER BY score DESC,frequency DESC,example LIMIT ? OFFSET ?"""
        for v in db.execute(sql, (*args.values(),limit,offset)):
            row = db.execute("SELECT * FROM finding WHERE rowid=?",(v["example"],)).fetchone()
            paths = read_candidates(db,row,1)
            links = paths["declarations"][:2] or paths["components"][:2]
            yield [v["example"],v["frequency"],row["scene"],row["state"],row["subject"],row["kind"],
                   row["field"],row["expected"][:85],row["actual"][:85], [p.split("/")[-1] for p in links]]
    finally:
        db.close()


def read_candidates(db,row,side):
    value=db.execute("SELECT candidates FROM source WHERE side=? AND path=? AND field=?",
                     (side,row["right_path" if side else "left_path"],row["field"])).fetchone()
    return json.loads(value[0])


def explain(folder, item, limit, offset):
    db=sqlite3.connect((folder/"findings.sqlite").resolve().as_uri()+"?mode=ro",uri=True)
    db.row_factory=sqlite3.Row
    try:
        row=db.execute("SELECT * FROM finding WHERE rowid=?",(item,)).fetchone()
        if not row:
            raise ValueError("No such finding")
        result={k:str(row[k])[:140] for k in row.keys()}
        for side in (0,1):
            details=read_candidates(db,row,side)
            result["implementation" if side else "reference"]={k:v[offset:offset+limit] for k,v in details.items()}
        return result
    finally:
        db.close()


def gallery(run, out, m, side, before):
    """Build a portable, read-only gallery; never mix separate reference runs."""
    folder = out / "gallery"
    folder.mkdir()
    lookup = {(r["side"],r["scene"],r["state"]):r for r in m["results"]}
    images = []
    for job in m["jobs"]:
        if job["side"] != side:
            continue
        scene,state = signature(job)
        slots = []
        for name in (m["reference"],before,side):
            r = lookup.get((name,scene,state))
            slot = {"status":r["status"] if r else "missing"}
            if r and r["status"] == "captured":
                data = inside(run,r["png"]).read_bytes()
                if hashlib.sha256(data).hexdigest() != r["imageHash"]:
                    raise ValueError("Changed image")
                slot["file"] = str(r["serial"])+".png"
                (folder/slot["file"]).write_bytes(data)
            slots.append(slot)
        images.append([scene,state,slots])
    template=Path(__file__).with_name("gallery.html").read_text(encoding="utf8")
    (folder/"index.html").write_text(template.replace("__DATA__",compact(images).replace("<","\\u003c")),encoding="utf8")


def regressions(run, out, manifest, side, before):
    """Recheck new observations against both raw snapshots, never auto-exempt them."""
    import csv
    stream = out / "regression/regression.tsv"
    if not stream.exists():
        return {}
    grouped = collections.defaultdict(list)
    with stream.open(encoding="utf-8-sig") as src:
        csv.field_size_limit(sys.maxsize)
        for r in csv.DictReader(src, delimiter="\t", quoting=csv.QUOTE_NONE):
            if r["result"] == "new":
                grouped[signature(r)].append(r)
    receipts = {(r["side"], *signature(r)): r for r in manifest["results"]}
    counts = collections.Counter()
    with (out / "new.jsonl").open("x", encoding="utf8") as f:
        for (scene, state), items in grouped.items():
            sides=[]
            for target in (before, side):
                lookup=collections.defaultdict(list)
                rec=receipts.get((target,scene,state))
                if rec and rec["status"]=="captured":
                    snap=read(inside(run,rec["raw"]),rec["digest"])
                    for frame in snap["frames"]:
                        for r in frame["rows"]:
                            names=["'@"+v for v in r["aliases"]] or ["auto:"+compact([r["kind"],*r["scope"],r["label"]])]
                            ix=r.get("styleIndex")
                            for name in names:
                                lookup[name].append((r,frame["styles"][ix] if ix is not None else {}))
                sides.append(lookup)
            for item in items:
                a,b=[s[item["object"]] for s in sides]
                note="unknown"
                if len(a)==len(b)==1:
                    (x,old),(y,new)=a[0],b[0]
                    item["ids"]=[x["id"],y["id"]]
                    item["path"]=[x["path"],y["path"]]
                    item["box"]=[x["rect"],y["rect"]]
                    item["css"]=[k for k in sorted(old.keys()|new.keys()) if old.get(k)!=new.get(k)]
                    if not visible(x) or not visible(y) or not old or not new:
                        note="unverified"
                    elif x["rect"]!=y["rect"]:
                        note="geometry"
                    elif item["css"]:
                        note="computed"
                    elif item["field"]=="pixels":
                        note="pixels-without-css-change"
                    else:
                        note="other"
                counts[note]+=1
                item["review"]=note
                f.write(compact(item)+"\n")
    return dict(counts)

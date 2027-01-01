"""Identify interaction coverage holes from both independent raw inventories."""
from collections import Counter, defaultdict
import csv
import re


def family(row):
    tag = row["tag"]
    if tag in ("input", "textarea"):
        if row["kind"] in ("text", "search", "textarea", "textbox", "email", "url", "tel"):
            return "editor"
        return "control"
    if tag in ("button", "a", "select", "summary") or row["kind"] in (
            "button", "link", "tab", "combobox", "checkbox", "menuitem", "radio", "switch"):
        return "control"
    return None


def key(row):
    # Do not carry an ordinal or coordinates over to another snapshot.
    ids = [s for s in row["aliases"] if not re.search(r"\[\d+\]$", s)]
    return (tuple(row["scope"]), row["tag"], row["kind"],
            tuple(sorted(ids)) or row["label"])


def swept(row, sample):
    if not sample or sample["element"] != row["tag"]:
        return False
    # Within this receipt only, identify the measured element. Ambiguity is a gap.
    return row["rect"] == [sample["values"].get("element." + k)
                           for k in ("x", "y", "width", "height")]


class Coverage:
    def __init__(self):
        self.observed = defaultdict(set)
        self.instances = []
        self.gaps = []

    def record(self, raw, actions):
        rows = [r for frame in raw["frames"] for r in frame["rows"] if family(r)]
        seen = Counter(key(r) for r in rows)
        sample = raw.get("sweep")
        owners = [r for r in rows if swept(r, sample)]
        if sample and len(owners) != 1:
            self.gaps.append((raw["scene"], raw["state"], raw["side"], "sweep-owner"))
        for r in rows:
            identity = (raw["side"], raw["scene"], tuple(sorted(raw["viewport"].items())), key(r))
            stable = seen[key(r)] == 1 and bool(key(r)[-1])
            usable = r["hit"] == "self" and not r.get("unstable") and not r["state"]["disabled"]
            if stable and usable:
                if not r["state"]["hover"] and not r["state"]["focus"] and not r["state"]["press"]:
                    self.observed[identity].add("idle")
                for name in ("focus", "hover", "keyboard", "press"):
                    if r["state"][name] and (name != "keyboard" or ("tab" in actions and r["state"]["focus"])):
                        self.observed[identity].add(name)
                if sample and len(owners) == 1 and r is owners[0]:
                    self.observed[identity].add(sample["mode"])
            if raw["state"] == "default":
                self.instances.append((identity, r["id"], r["path"], family(r), stable, usable))

    def finish(self, folder):
        pending = []
        with (folder/"state-coverage.tsv").open("x",encoding="utf-8-sig") as f:
            out = csv.writer(f, delimiter="\t")
            out.writerow(["side","scene","node","kind","reason","seen","unseen","path"])
            for identity, node, path, role, stable, usable in self.instances:
                side, scene = identity[:2]
                expected = {"idle","hover","focus","keyboard","press"}
                if role == "editor":
                    expected.update(("input","clear"))
                states = self.observed[identity] if stable and usable else set()
                missing = sorted(expected - states)
                reason = ("nonunique" if not stable else "check-visibility-or-disabled" if not usable
                          else "check-applicability" if missing else "observed")
                if missing:
                    pending.append((scene,side,node,reason,missing))
                def literal(s):
                    return "'" + s if s.startswith(("=", "+", "-", "@")) else s
                out.writerow([literal(side),literal(scene),node,role,reason,
                              ",".join(sorted(states)),",".join(missing),literal(path)])
        return pending

"""Compare two independently collected UI inventories. No browser or third-party modules required."""
import argparse
import json
import sys
from collections import Counter
from pathlib import Path
from functools import lru_cache

GROUPS = "structure geometry text paint icons motion interaction source pixels".split()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"重复键 {key}")
        result[key] = value
    return result


def load(path):
    data = json.loads(path.read_text(encoding="utf-8-sig"), object_pairs_hook=unique)
    require(isinstance(data, dict), f"{path} 须为对象")
    return data


def text(value):
    return isinstance(value, str) and bool(value.strip())


@lru_cache(maxsize=4096)
def nonempty(file):
    return file.is_file() and file.stat().st_size > 0


def evidence(path, row, key):
    files = row.get("evidence")
    require(isinstance(files, list) and files, f"{key} 缺证据列表")
    for name in files:
        require(text(name) and not Path(name).is_absolute(), f"{key} 证据须为相对路径")
        file = path.parent / name
        require(nonempty(file), f"{key} 证据缺失或为空 {file}")


def inventory(path):
    rows = load(path)
    require(rows, f"{path} 清单为空")
    seen = set()
    for key in sorted(rows, key=lambda k: not k.endswith("/default")):
        row = rows[key]
        parts = key.split("/")
        require(len(parts) == 3 and all(text(x) for x in parts), f"无效键 {key}")
        scene, target, state = parts
        require(f"{scene}/@scene/default" in rows, f"{key} 缺整屏记录")
        require(f"{scene}/{target}/default" in rows, f"{key} 缺默认态")
        require(isinstance(row, dict) and text(row.get("id")), f"{key} 缺定位标识")
        identity = (scene, row["id"], state)
        require(identity not in seen, f"{key} 重复使用同一节点和状态")
        seen.add(identity)
        evidence(path, row, key)
        fields = set(GROUPS) | {"id", "evidence"}
        if state == "default":
            fields.add("states")
            states = row.get("states")
            require(isinstance(states, list) and all(text(s) and "/" not in s for s in states)
                    and len(states) == len(set(states)) and "default" in states, f"{key} 缺有效状态计划")
            for planned in states:
                require(f"{scene}/{target}/{planned}" in rows, f"{key} 漏测状态 {planned}")
        else:
            require(state in rows[f"{scene}/{target}/default"]["states"], f"{key} 未登记状态")
        require(set(row) == fields, f"{key} 属性组缺失或多余")
        for group in GROUPS:
            value = row[group]
            require(isinstance(value, (dict, list)) and value, f"{key} {group} 缺有效数据")
            if isinstance(value, dict) and {"unknown", "na"} & value.keys():
                require(len(value) == 1 and text(next(iter(value.values()))), f"{key} {group} 缺原因")
        require(not all(isinstance(row[g], dict) and "na" in row[g] for g in GROUPS),
                f"{key} 不能整行不适用")
    return rows


def unknown(value):
    if isinstance(value, dict):
        return "unknown" in value or any(unknown(v) for v in value.values())
    if isinstance(value, list):
        return any(unknown(v) for v in value)
    return value is None or (isinstance(value, str) and not value.strip())


def canonical(value):
    return json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False)


def verify_plan(path, a, b):
    """Check independent source IDs, even if both comparison files omitted the same item."""
    plan = load(path)
    require(set(plan) == {"reference", "implementation", "scenes"}, "计划须含两侧清单及场景")
    scenes = plan["scenes"]
    require(isinstance(scenes, list) and scenes and all(text(s) for s in scenes)
            and len(scenes) == len(set(scenes)), "场景计划缺失或重复")
    for side, rows in (("reference", a), ("implementation", b)):
        expected = plan[side]
        require(isinstance(expected, dict) and expected, f"{side} 缺独立清单")
        actual = {}
        for key, row in rows.items():
            scene, target, state = key.split("/")
            if state != "default":
                require(row["id"] == rows[f"{scene}/{target}/default"]["id"], f"{key} 状态指向不同实例")
                continue
            actual.setdefault(scene, {})[row["id"]] = set(row["states"])
        require(set(actual) == set(expected), f"{side} 场景不符 {sorted(set(actual) ^ set(expected))}")
        for scene, items in expected.items():
            require(isinstance(items, dict) and items, f"{side} {scene} 缺节点清单")
            missing = set(items) ^ set(actual[scene])
            require(not missing, f"{side} {scene} 节点清单不符 {sorted(missing)[:12]}")
            for node, states in items.items():
                require(isinstance(states, list) and all(text(s) for s in states)
                        and len(states) == len(set(states)) and set(states) == actual[scene][node],
                        f"{side} {scene} {node} 计划状态未覆盖或未登记")
    require(set(scenes) == set(plan["reference"]) | set(plan["implementation"]), "场景并集不符")


def compare(left, right, decisions, plan=None):
    a, b = inventory(left), inventory(right)
    if plan:
        verify_plan(plan, a, b)
    else:
        print("未提供独立计划，仅核对输入记录，不能确认范围完整", file=sys.stderr)
    extras = load(decisions) if decisions else {}
    counts = Counter()
    keys = sorted(set(a) | set(b))
    for key in keys:
        rules = extras.pop(key, {})
        require(isinstance(rules, dict), f"{key} 裁定格式错误")
        groups = GROUPS if key in a and key in b else ["presence"]
        status = set()
        for group in groups:
            if group == "presence":
                issue = "仅参考" if key in a else "仅实现"
            else:
                x, y = a[key][group], b[key][group]
                if unknown(x) or unknown(y):
                    issue = "未验证"
                elif canonical(x) == canonical(y):
                    continue
                else:
                    issue = "差异"
            if group in rules:
                rule = rules.pop(group)
                require(isinstance(rule, dict) and text(rule.get("reason")), f"{key} {group} 缺裁定理由")
                kind = rule.get("kind")
                require(kind in ("business", "equivalent") and issue != "未验证",
                        f"{key} {group} 非法裁定")
                if group == "presence":
                    require(not unknown(a.get(key) or b.get(key)), f"{key} 单侧未验证项不可豁免")
                require(kind != "equivalent" or group not in ("presence", "pixels"),
                        f"{key} 缺失和像素差不可标为等效")
                evidence(decisions, rule, key)
                issue += "→" + ("业务保留" if kind == "business" else "已证等效")
                status.add("裁定")
            else:
                status.add("待核")
            print(key, group, issue)
        require(not rules, f"{key} 无对应差异的裁定 {list(rules)}")
        counts["待核" if "待核" in status else "裁定" if status else "相同"] += 1
    require(not extras, f"无对应记录的裁定 {list(extras)}")
    print(f"参考 {len(a)} 实现 {len(b)} 并集 {len(keys)} 配对 {len(a.keys() & b.keys())} "
          f"相同 {counts['相同']} 待核 {counts['待核']} 仅裁定 {counts['裁定']}")
    return 2 if counts["待核"] else 3 if counts["裁定"] else 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("implementation", type=Path)
    parser.add_argument("decisions", nargs="?", type=Path)
    parser.add_argument("--plan", type=Path, help="Independent scene and node state manifests")
    args = parser.parse_args()
    try:
        sys.exit(compare(args.reference, args.implementation, args.decisions, args.plan))
    except (ValueError, OSError) as error:
        print(f"校验失败 {error}", file=sys.stderr)
        sys.exit(1)

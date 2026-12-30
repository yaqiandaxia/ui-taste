#!/usr/bin/env python3
"""Build and check evidence records against a separately captured UI inventory."""
import argparse
import json
import os
import re
import sys
from collections import Counter
from pathlib import Path
from tempfile import NamedTemporaryFile

FIRST = ("整屏层级", "理解与判断", "跨处一致性")
SECOND = ("操作成本", "可访问性", "反馈与动效", "异常恢复")
CHALLENGE = "反向复核"
BASE = FIRST + SECOND + (CHALLENGE,)
EXTRA = {
    "高频": ("连续处理",),
    "编辑": ("离开再返回", "编辑中刷新", "外部更新", "保存中输入"),
    "查询": ("条件组合与重置", "翻页返回"),
    "指标": ("数字与落点",),
    "异步": ("慢响应与切换", "成功后失败再重试"),
    "流程": ("节点前后对照", "分支与返回"),
    "长内容": ("同名长文与定位", "键盘遍历"),
    "触控": ("触控与重排",),
    "读屏": ("读屏实测",),
}
# Each assertion has a separate outcome. The row owns the shared evidence.
RULES = {
    "整屏层级": ("H8", "阅读与辨识"),
    "理解与判断": ("H2", "H5", "H6", "H10"),
    "跨处一致性": ("H4",),
    "操作成本": ("H3", "H7"),
    "可访问性": ("键盘路径", "名称与状态", "对比度", "缩放与重排"),
    "反馈与动效": ("H1", "减少动态效果"),
    "异常恢复": ("H9",),
    "连续处理": ("首条", "后续接续"),
    "离开再返回": ("切换再回", "退出再回"),
    "保存中输入": ("成功回执", "失败回执"),
    "条件组合与重置": ("条件生效", "重置"),
    "慢响应与切换": ("等待", "切换与晚到"),
    "成功后失败再重试": ("首次成功", "异步失败", "重试"),
    "分支与返回": ("分支", "返回"),
    "触控与重排": ("触控", "重排"),
}
STATUS = ("通过", "问题", "受阻", "不适用")
OBSERVED = STATUS[:2]
REQUIRED = {"整屏层级", "理解与判断", CHALLENGE, "读屏实测"}
METHODS = {"操作", "模拟操作", "量测", "观察", "材料", "读屏", "真机", "实听"}
TASK = "任务·"
HANDS_ON = {item for items in EXTRA.values() for item in items} - {"同名长文与定位"}
EMPTY = {"", "-", "—", "...", "…", "待填", "待检查", "待查", "未测", "暂无", "无", "正常",
         "已检查", "已覆盖", "同上", "todo", "tbd", "n/a", "ok", "pass", *STATUS}
# Only explicit statements about the check itself contradict a positive result.
BLOCKER = re.compile(r"无权限|权限不足|权限不够|无权访问|无法访问|未授权|时间不足|环境受限|"
                     r"缺少.{0,5}(环境|权限|样本|设备)|没有安全样本|登录失败|"
                     r"\b(?:(?:permission|access) denied|no (?:access|permission)|unauthorized)\b", re.I)
OMISSION = re.compile(r"(?:^|[，。；、\s])未(?:核对|验证|覆盖|执行|尝试)(?:$|[，。；、\s])|"
                      r"未(?:执行(?:校验|检查|反例|测试)|实测|测(?:试)?|做反例)|全部跳过|"
                      r"没有改变任何条件|仅凭截图|跳过(?:了)?(?:检查|复核|测试)|"
                      r"\b(?:not (?:tested|checked|verified)|untested|skipped (?:the )?test)\b", re.I)
BARE_FILE = re.compile(r"[\w./-]+\.(?:png|jpe?g|webp|gif|log|txt|json|mp4|webm|csv|har)", re.I)
FIELD = "现场核对"


def contradicts(text, exempt=False):
    # UI labels can quote status messages, including negative phrases.
    prose = re.sub(r'“[^”]*”|「[^」]*」|"[^"]*"|`[^`]*`', '', text)
    return OMISSION.search(prose.strip()) or (exempt and BLOCKER.search(prose))


def present(value):
    if not isinstance(value, str) or value.strip().lower() in EMPTY:
        return False
    return not re.match(r"^(示例|占位|模拟示例)(动作|观察|记录|证据)|^待[填补写]", value.strip())


def unique(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"重复键 {key}")
        result[key] = value
    return result


def load(path):
    data = json.loads(path.read_text(encoding="utf-8"), object_pairs_hook=unique)
    if not isinstance(data, dict) or not data:
        raise ValueError(f"{path} 须为非空 JSON 对象")
    return data


def dump(path, data, replace=False):
    text = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
    if not replace:
        with path.open("x", encoding="utf-8") as stream:
            stream.write(text)
        return
    with NamedTemporaryFile("w", dir=path.parent, delete=False, encoding="utf-8") as temp:
        temp.write(text)
    os.replace(temp.name, path)


def split_scope(name, spec):
    if isinstance(spec, list):
        tags, tasks = spec, []
    elif isinstance(spec, dict) and set(spec) == {"标签", "必查"}:
        tags, tasks = spec["标签"], spec["必查"]
    else:
        raise ValueError(f"{name} 须为标签数组或包含标签和必查的对象")
    if not present(name) or not isinstance(tags, list) or any(
        not isinstance(tag, str) or tag not in EXTRA for tag in tags
    ) or len(tags) != len(set(tags)):
        raise ValueError(f"范围或标签无效 {name!r} {tags!r}")
    if (not isinstance(tasks, (list, dict)) or any(not present(t) or t != t.strip() for t in tasks)
            or len(tasks) != len(set(tasks)) or (isinstance(spec, dict) and not tasks)):
        raise ValueError(f"{name} 必查须为非空、无重复的任务数组或取证映射")
    if isinstance(tasks, dict) and any(not isinstance(v, str) or v not in METHODS - {"材料"} for v in tasks.values()):
        raise ValueError(f"{name} 必查指定的取证方式无效")
    return tags, tasks


def plan(scope):
    matrix = {}
    for name, spec in scope.items():
        tags, tasks = split_scope(name, spec)
        rows = {FIELD: {"入口": "", "能力": dict.fromkeys(EXTRA), "关联": [], "依据": ""}}
        items = [*BASE, *(item for tag in tags for item in EXTRA[tag]), *(TASK + t for t in tasks)]
        for item in items:
            row = {"轮次": 1 if item in FIRST else 3 if item == CHALLENGE else 2,
                   "状态": "待查", "方式": "", "动作": "", "观察": "", "证据": ""}
            if item == CHALLENGE:
                row.update({"原判断": "", "改变条件": ""})
            if item.startswith(TASK) and isinstance(tasks, dict):
                row["要求方式"] = tasks[item[len(TASK):]]
            if item in RULES:
                row["核对"] = {rule: ["待查", ""] for rule in RULES[item]}
            rows[item] = row
        matrix[name] = rows
    return matrix


def require(obj, *fields):
    missing = [key for key in fields if not present(obj.get(key))]
    if missing:
        raise ValueError("缺少有效内容 " + "、".join(missing))


def check_inventory(info, tags, scope, name, all_blocked):
    if not isinstance(info, dict):
        raise ValueError("缺少现场核对")
    require(info, "入口", "依据")
    links = info.get("关联")
    if not isinstance(links, list) or any(not isinstance(x, str) or x not in scope or x == name for x in links):
        raise ValueError("关联只填其他已登记范围名，请补登记漏掉的入口")
    caps = info.get("能力")
    if not isinstance(caps, dict) or caps.keys() != EXTRA.keys():
        raise ValueError("缺少或多出能力项，请对照模板")
    if any(type(v) is not bool and not (all_blocked and v is None) for v in caps.values()):
        raise ValueError("按实际页面逐项填写能力 true / false")
    mismatch = {k for k, enabled in caps.items() if enabled is not None and enabled != (k in tags)}
    if mismatch:
        raise ValueError("现场能力与范围标签不符 " + "、".join(sorted(mismatch)))


def check_notes(row, item):
    rules = RULES.get(item, ())
    notes = row.get("核对", {})
    if not isinstance(notes, dict) or set(notes) != set(rules):
        raise ValueError("核对项缺失或多余，应为 " + "、".join(rules))
    states = []
    seen = set()
    for key, pair in notes.items():
        if (not isinstance(pair, list) or len(pair) != 2 or pair[0] not in STATUS
                or not present(pair[1])):
            raise ValueError(f"{key} 须填写 [状态, 具体结论或原因]")
        state, note = pair
        if state == "不适用" and contradicts(note, exempt=True):
            raise ValueError(f"{key} 缺少条件不能代替不适用依据")
        if state == "通过" and contradicts(note):
            raise ValueError(f"{key} 有未核实内容，请补查或标受阻")
        if state in OBSERVED and note.strip() in seen:
            raise ValueError(f"{key} 重复结论，分别写明观察")
        seen.add(note.strip())
        states.append(state)
    if states:
        expected = next(s for s in ("受阻", "问题", "通过", "不适用") if s in states)
        if expected != row.get("状态"):
            raise ValueError("按分项结果，整格应为" + expected)
    return states


def check_evidence(row, folder):
    paths = row.get("附件", [])
    if not isinstance(paths, list) or not all(present(p) for p in paths):
        raise ValueError("附件须为文件路径数组")
    evidence = row.get("证据", "")
    if not isinstance(evidence, str):
        raise ValueError("证据须为文字")
    # Retain legacy path-only evidence. Never infer attachments from a sentence.
    if BARE_FILE.fullmatch(evidence.strip()):
        paths = [*paths, evidence.strip()]
    for file in paths:
        path = folder / file
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError(f"证据文件不存在或为空 {file}")


def check_row(row, template, item, folder, seen):
    if not isinstance(row, dict) or row.get("状态") not in STATUS:
        raise ValueError("缺项、待查或状态无效")
    if row.get("轮次") != template["轮次"] or type(row["轮次"]) is not int:
        raise ValueError(f"应记录第 {template['轮次']} 轮")
    state = row["状态"]
    states = check_notes(row, item)
    if state == "不适用":
        if item in REQUIRED or item.startswith(TASK):
            raise ValueError("不可豁免")
        require(row, "原因", "依据")
        basis = row["原因"] + " " + row["依据"]
        if row.get("已尝试") or row.get("剩余影响") or contradicts(basis, exempt=True):
            raise ValueError("无法核实须记受阻，不得豁免")
    if state in OBSERVED and (row.get("已尝试") or row.get("剩余影响")):
        raise ValueError("仍含受阻信息，核实后更新状态和字段")
    if state == "受阻":
        require(row, "原因", "已尝试", "剩余影响")
    if state in OBSERVED or any(s in OBSERVED for s in states):
        require(row, "动作", "观察", "证据")
        method = row.get("方式")
        if not isinstance(method, str) or method not in METHODS:
            raise ValueError("补充取证方式 " + "、".join(sorted(METHODS)))
        if item.startswith(TASK):
            required = template.get("要求方式")
            if method == "材料" or (required and method != required):
                raise ValueError(f"任务须用{required or '实际操作或量测'}取证，无法执行请记受阻")
        if item == "读屏实测" or template.get("要求方式") == "读屏":
            require(row, "平台", "读屏软件")
            if method != "读屏":
                raise ValueError("读屏结论须有实听记录")
        keys = row.get("核对", {})
        if item in HANDS_ON or keys.get("键盘路径", [None])[0] in OBSERVED:
            if method not in ("操作", "模拟操作", "真机", "读屏"):
                raise ValueError("交互结论需要操作证据")
        if state == "通过" and any(contradicts(row[k]) for k in ("动作", "观察", "证据")):
            raise ValueError("通过记录仍有未核实内容，补查或单列受阻项")
        if item == CHALLENGE:
            require(row, "原判断", "改变条件")
            if method == "材料":
                raise ValueError("仅有材料无法证明已实测反例")
            if row["原判断"].strip() == row["改变条件"].strip() or contradicts(row["改变条件"]):
                raise ValueError("需说明具体改变的条件")
        evidence = tuple(row[k].strip() for k in ("动作", "观察", "证据"))
        if evidence in seen:
            raise ValueError("重复使用同一动作、观察和证据")
        seen.add(evidence)
    check_evidence(row, folder)


def check(scope, matrix, records, folder):
    errors, blocked, counts = [], [], Counter()
    heuristic_counts = Counter()
    missing_rounds = {1: [], 2: [], 3: []}
    for name in records.keys() - scope.keys():
        errors.append(f"范围未登记 {name}")
    for name, expected in matrix.items():
        rows = records.get(name)
        if not isinstance(rows, dict):
            errors.append(f"缺少记录或格式错误 {name}")
            for missing in missing_rounds.values():
                missing.append(name)
            continue
        for item in rows.keys() - expected.keys():
            errors.append(f"范围未登记 {name} / {item}")
        tags, _ = split_scope(name, scope[name])
        for tag in tags:
            if all(isinstance(rows.get(k), dict) and rows[k].get("状态") == "不适用"
                   for k in EXTRA[tag]):
                errors.append(f"{name} / {tag} 已登记但整组被豁免，请核实适用性")
        seen = set()
        observed_rounds = set()
        for item, template in expected.items():
            label = f"{name} / {item}"
            row = rows.get(item)
            try:
                if item == FIELD:
                    all_blocked = all(isinstance(rows.get(k), dict) and rows[k].get("状态") == "受阻"
                                      for k in expected if k != FIELD)
                    check_inventory(row, tags, scope, name, all_blocked)
                    continue
                check_row(row, template, item, folder, seen)
            except ValueError as error:
                errors.append(f"{label} {error}")
                continue
            counts[row["状态"]] += 1
            notes = row.get("核对", {})
            # A blocked row may still contain independently verified observations.
            if row["状态"] in OBSERVED or any(v[0] in OBSERVED for v in notes.values()):
                observed_rounds.add(row["轮次"])
            heuristic_counts.update(v[0] for k, v in notes.items() if k.startswith("H"))
            if row["状态"] == "受阻":
                issues = [k for k, v in notes.items() if v[0] == "问题"]
                blocked.append(label + ("，已确认问题 " + "、".join(issues) if issues else ""))
        for number, missing in missing_rounds.items():
            if number not in observed_rounds:
                missing.append(name)
    for error in errors:
        print(error, file=sys.stderr)
    for label in blocked:
        print(f"受阻 {label}", file=sys.stderr)
    total = sum(len(items) - 1 for items in matrix.values())
    print(f"范围 {len(matrix)} 项，计划 {total} 格，" +
          "，".join(f"{s} {counts[s]}" for s in STATUS) + f"，缺项或无效 {total - sum(counts.values())}")
    verified = sum(heuristic_counts[s] for s in OBSERVED)
    print(f"尼尔森分项通过或发现问题 {verified}/{len(matrix) * 10}，" +
          "，".join(f"{s} {heuristic_counts[s]}" for s in STATUS))
    for number, missing in missing_rounds.items():
        if missing:
            print(f"第 {number} 轮无有效通过或问题记录的范围（{len(missing)}）：" + "、".join(missing))
    if errors:
        print(f"校验未通过，共 {len(errors)} 处错误。禁止宣称已完整覆盖。", file=sys.stderr)
        return 1
    if blocked:
        print("仅部分覆盖，保留已证实问题和受阻分支。")
        return 2
    print("记录结构完整，仍须人工核对真实入口和原始证据。问题项不代表已修复。")
    return 0


class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(1, f"输入错误 {message}\n")


def main():
    parser = Parser(description=__doc__)
    parser.add_argument("scope", type=Path)
    parser.add_argument("records", type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--init", action="store_true", help="首次登记范围并生成空白记录")
    group.add_argument("--extend", action="store_true", help="增补范围、标签和必查任务，保留已有记录")
    args = parser.parse_args()
    src, target = args.scope, args.records
    snapshot = target.with_name(target.name + ".scope")
    if len({p.resolve() for p in (src, target, snapshot)}) != 3:
        raise ValueError("范围、底稿和快照必须使用不同文件")
    scope = load(src)
    matrix = plan(scope)
    if args.init:
        if snapshot.exists() or target.exists():
            raise ValueError("已有底稿或快照，禁止覆盖")
        dump(snapshot, scope)
        dump(target, matrix)
        print("已生成待查模板和范围快照，尚未校验。")
        return 0
    if not snapshot.is_file():
        raise ValueError("缺少首次登记的范围快照，旧版请用新文件 --init 并逐项补证")
    original = plan(load(snapshot))
    for name, rows in original.items():
        if name not in matrix or rows.keys() - matrix[name].keys():
            raise ValueError(f"已登记的范围或标签被移除，或必查任务缺失 {name}")
        if any(rows[item] != matrix[name][item] for item in rows):
            raise ValueError(f"已登记的必查取证方式被更改 {name}")
    records = load(target)
    if args.extend:
        for name, expected in matrix.items():
            rows = records.setdefault(name, {})
            if not isinstance(rows, dict):
                raise ValueError(f"底稿格式错误 {name}")
            for item, value in expected.items():
                rows.setdefault(item, value)
        dump(target, records, replace=True)
        dump(snapshot, scope, replace=True)
        print("已增补待查项，尚未校验。")
        return 0
    if original != matrix:
        raise ValueError("新增范围、标签或必查任务需先 --extend 补全模板")
    return check(scope, matrix, records, target.parent)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError) as exc:
        print(f"输入错误 {exc}", file=sys.stderr)
        sys.exit(1)

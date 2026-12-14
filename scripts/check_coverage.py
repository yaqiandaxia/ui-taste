#!/usr/bin/env python3
"""Build or check a UI review record against an independent scope file."""
import argparse
import json
import sys
from collections import Counter
from pathlib import Path

BASE = ("整屏层级", "理解与判断", "操作成本", "跨处一致性", "可访问性", "反馈与动效", "异常恢复", "反向复核")
EXTRA = {
    "高频": ("连续处理",),
    "编辑": ("离开再返回", "编辑中刷新", "保存中输入"),
    "查询": ("条件组合与重置", "翻页返回"),
    "指标": ("数字与落点",),
    "异步": ("慢响应与切换", "成功后失败再重试"),
    "流程": ("节点前后对照", "分支与返回"),
    "长内容": ("同名长文与定位", "键盘遍历"),
    "触控": ("触控与重排",),
}
EMPTY = {"-", "—", "...", "…", "待填", "待检查", "未测", "暂无", "无", "正常", "通过",
         "已检查", "已覆盖", "同上", "不适用", "受阻", "todo", "tbd", "n/a", "ok", "pass"}


def present(value):
    return isinstance(value, str) and bool(value.strip()) and value.strip().lower() not in EMPTY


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


def plan(scope):
    matrix = {}
    for name, tags in scope.items():
        if not present(name) or not isinstance(tags, list) or any(
            not isinstance(tag, str) or tag not in EXTRA for tag in tags
        ) or len(tags) != len(set(tags)):
            raise ValueError(f"范围或标签无效 {name!r} {tags!r}")
        items = [*BASE, *(item for tag in tags for item in EXTRA[tag])]
        matrix[name] = {item: {"状态": "待查", "动作": "", "观察": "", "证据": ""} for item in items}
    return matrix


def check(matrix, records):
    errors, blocked, counts = [], [], Counter()
    for name in records.keys() - matrix.keys():
        errors.append(f"范围未登记 {name}")
    for name, expected in matrix.items():
        rows = records.get(name)
        if not isinstance(rows, dict):
            errors.append(f"缺少记录或格式错误 {name}")
            continue
        for item in rows.keys() - expected.keys():
            errors.append(f"范围未登记 {name} / {item}")
        seen = set()
        for item in expected:
            label = f"{name} / {item}"
            row = rows.get(item)
            state = row.get("状态") if isinstance(row, dict) else None
            if state in ("通过", "问题"):
                fields = ("动作", "观察", "证据")
            elif state == "受阻":
                fields = ("原因", "已尝试", "剩余影响")
                blocked.append(label)
            elif state == "不适用" and item not in ("整屏层级", "理解与判断", "反向复核"):
                fields = ("原因",)
            else:
                errors.append(f"缺项、待查或状态无效 {label}")
                continue
            missing = [key for key in fields if not present(row.get(key))]
            if missing:
                errors.append(f"{label} 缺少有效内容 {'、'.join(missing)}")
                continue
            if state in ("通过", "问题"):
                evidence = tuple(row[k].strip() for k in fields)
                if evidence in seen:
                    errors.append(f"{label} 重复使用同一动作、观察和证据")
                seen.add(evidence)
            counts[state] += 1
    for error in errors:
        print(error, file=sys.stderr)
    for label in blocked:
        print(f"受阻 {label}", file=sys.stderr)
    print(f"范围 {len(matrix)} 项，计划 {sum(map(len, matrix.values()))} 个检查，" +
          "，".join(f"{k} {counts[k]}" for k in ("通过", "问题", "不适用", "受阻")))
    if errors:
        return 1
    if blocked:
        return 2
    print("记录完整。仍须人工核对范围与证据，问题项不代表已修复。")
    return 0


class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(1, f"{message}\n")


def main():
    parser = Parser(description=__doc__)
    parser.add_argument("scope", type=Path)
    parser.add_argument("records", type=Path)
    parser.add_argument("--init", action="store_true", help="生成待查模板，不覆盖已有文件")
    args = parser.parse_args()
    matrix = plan(load(args.scope))
    if args.init:
        with args.records.open("x", encoding="utf-8") as stream:
            json.dump(matrix, stream, indent=2, ensure_ascii=False)
            stream.write("\n")
        print("已生成待查模板，尚未校验。")
        return 0
    return check(matrix, load(args.records))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ValueError, OSError) as exc:
        print(f"输入错误 {exc}", file=sys.stderr)
        sys.exit(1)

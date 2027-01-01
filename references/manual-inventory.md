# 手工清单与九组严格校验

从需求与两侧源码独立冻结计划。每场景保留整屏 @scene/default。动态发现的增删记录原因并复测。键为 场景/实例/状态，转义内部斜杠，跨状态实例标识稳定，单侧项仍保留。各侧每个 default 行的 states 预列 default 和全部适用分支，不适用须有依据。

计划 JSON 示例：
```json
{"scenes":["A"],"reference":{"A":{"screen":["default"]}},"implementation":{"A":{"screen":["default"]}}}
```

两侧各交一个 JSON 对象，示例键 A/@scene/default。每行含该侧 id（示例 screen）、evidence（相对路径数组）、上述 states 和 structure、geometry、text、paint、icons、motion、interaction、source、pixels 九组原始数据。仅清除有依据的非界面噪声。无适用项或限定范围外填 {"na":"原因"}，受阻或无法证实填 {"unknown":"原因"}。保存清单快照和非空证据。

运行 `python3 scripts/check_fidelity.py REF IMPL --plan PLAN`。局部可省计划但不推断完整性。逐项裁定 JSON 作为 IMPL 后的位置参数，按原键及属性组（单侧用 presence）写 kind、reason、evidence。kind 仅 business 或 equivalent，后者不可豁免缺失和像素。未验证项不得豁免。

退出 1 为输入或证据无效，2 有差异或缺证，3 只剩已裁定项，0 仅表示记录相同。另核真实入口、两侧共同遗漏、构建指纹及时间；分别报告待核数、候选数、确认缺陷和覆盖校验结果。

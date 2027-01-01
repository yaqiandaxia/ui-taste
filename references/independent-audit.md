# 分项校验与补查

命令前缀 `node scripts/visual/cli.mjs`。用 --help 查参数。目录不能覆盖，证据仅本地保存，敏感数据脱敏。

- structure 只比声明层级、顺序、标记、属性名与事件，动态声明待核。source 负责定位。channels 实测 DOM 结构与视觉各自出码，视觉不因源码路径或资源摘要不同直接失败。完整 RGBA 任一变化均保留。结构、内容、样本和业务分别归因。
- verify 保留原采集及双通道输出。compare、attribute、regress、report 可独立重算、归因、回归或生成离线对照。归因文件按 scene、state、id、field 给单项 kind、reason 和相对 evidence 文件，不批量豁免。recover 仅在输入、引擎、浏览器和不可变版本相符时补阻塞任务。命令 1 有差异，2 差异或待核，3 执行错误，0 仅说明本步骤正常。旧九组校验退出码见[专项](manual-inventory.md)。
- 重复绑定设 `{"css":"tr button","repeat":true,"keyBy":{"closest":"tr","css":"[data-key]","attr":"data-key"}}`。键节点唯一，空键、重复键须排查。省略 css 取当前主体，省略 attr 取文字。透明行按单元格父 ID 恢复分组，冲突不强配。
- resolve 的子集 JSON 含 planHash、side 及 nodes 数组，每项含 scene、state、side（reference 或 implementation）、node 和原快照 digest。省略子集查全部。按节点计，peer 为对应候选，group 仅关联区域，同坐标像素不可证明身份，重叠框不累加。
- 场景或状态可按端配置 trace。例如 `{"root":".preview","targets":{"layers":".plane","light":{"css":".cover","pseudo":"::after"}},"steps":[{"id":"move","move":[40,50],"ms":800},{"id":"hold","button":"down","ms":500},{"id":"release","button":"up","ms":600}]}`。根在各 frame 中唯一可见，坐标相对根左上。检查局部与屏幕轨迹、遮罩及截图。复杂变换下伪元素位置为估计，暗色包围盒仅作单色图形诊断，均不替代像素或时序验收。

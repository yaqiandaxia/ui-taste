# 组件反馈与动效

## 连续请求与结果时效

在安全模拟条件下，先成功，再让下一次变慢、失败并重试。核对旧结果是否标明所属对象、条件和时间，失败后还能否误读为本次结果。快速切换 A、B 并让 A 晚到，记录标题、内容、焦点和加载反馈是否一致。

## 设计与复验

- **用途。** 明确触发动作、起止状态和要表达的关系。下拉菜单从触发点展开，抽屉从所属边缘进出。高频搜索、排序、键盘导航和刷新避免整页进场或逐行延迟。
- **等待。** 操作后立即反馈，保持按钮尺寸与布局稳定，同一状态避免多处重复。结束后就地显示结果和必要的下一步。
- **过渡。** 复用组件库，同类组件节奏一致。常规动效可从 150–250 ms 试起，进入自然减速、退出更快。优先用 `transform` 和 `opacity`，只过渡必要属性。快速切换时从当前画面接续或反转，焦点和操作无需等待动画结束。
- **复验。** 正常操作后连续触发、反向切换，查反馈滞后、卡顿、闪烁、跳动和状态错乱，可疑过渡慢放检查。验证键盘与[焦点恢复](accessibility.md)。开启 `prefers-reduced-motion` 后减弱或取消位移和缩放，结果仍须易懂。建议写清触发条件、预期反馈和验收动作。

动效参考见 [Emil Kowalski](https://github.com/emilkowalski/skills/blob/main/skills/review-animations/SKILL.md) 和 [Impeccable · Animate](https://github.com/pbakaus/impeccable/blob/main/skill/reference/animate.md)。

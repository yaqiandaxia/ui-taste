# 组件反馈与动效

## 连续请求与结果时效

在安全模拟条件下，先成功，再让下一次变慢、失败并重试。核对旧结果是否标明所属对象、条件和时间，失败后还能否误读为本次结果。快速切换 A、B 并让 A 晚到，记录标题、内容、焦点和加载反馈是否一致。

## 设计与复验

- **什么时候值得加。** 为关键动效确定触发动作、起止状态和要表达的关系，再选过渡。例如从旧筛选项切换到新筛选项时，选中底板及时移动，布局保持稳定。高频搜索、排序、键盘导航和表格刷新应快速响应，避免整页进场和逐行延迟。
- **怎么做。** 操作后立即给出反馈，等待时保持按钮尺寸和布局稳定，结束后就地显示结果及必要的下一步。一个位置已显示「查询中」时，省去其他位置的重复提示。下拉菜单从触发点附近展开，抽屉从所属边缘进出。优先复用组件库的过渡，常规动效可从 150–250 ms 试起，进入自然减速，退出更快。位移和淡入淡出优先用 `transform` 和 `opacity`，仅过渡所需属性。同类组件保持一致的节奏，快速切换时从当前画面接续或反转，焦点和后续操作无需等待动画结束。尊重 `prefers-reduced-motion`，减弱或取消位移、缩放，保留可理解的状态反馈。
- **怎么验收。** 在浏览器以正常速度操作，再快速连续触发或反向操作，检查反馈是否跟手，有无卡顿、闪烁、布局跳动或状态错乱。对可疑的过渡慢放检查。验证受影响的键盘操作和减少动态效果路径，检查过渡是否干扰[焦点恢复](accessibility.md)，减少动画后仍应能理解结果。评审建议写清触发条件、预期反馈和验收动作。

动效参考：[Emil Kowalski · Review Animations](https://github.com/emilkowalski/skills/blob/main/skills/review-animations/SKILL.md)、[Impeccable · Animate](https://github.com/pbakaus/impeccable/blob/main/skill/reference/animate.md) 和 [Operate](https://github.com/pbakaus/impeccable/blob/main/skill/reference/operate.md)。

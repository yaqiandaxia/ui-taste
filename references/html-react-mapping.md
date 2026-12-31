# HTML 原型到 React 的数值映射

适用于 React DOM。先选同一场景、视口、数据和状态。以下机制通用，末尾的项目数值只作为查法示例。新项目按其实际原型和设计体系重新取值。

## 对照的最小单位

按「页面 → 区域 → 业务字段或动作 → 状态 → 绘制层」配对。分别记录原型声明、原型计算值、项目组件或 token、项目计算值、实际边界。自动核对每个实例，模型只看变化、缺证和反例。

- 从父容器走到实际绘制文字的元素。表头、正文主列、普通列、次要说明、徽标、操作按钮分别量。原型 `td` 直接写字时，项目可能是 `td > div > strong`。同列逐行核对，覆盖省略、脱敏、换行、固定列及移动视图。跳过重复测量行时须证实不绘制、不交互，并保留原始节点。
- 用原型确定预期值。既有测试、样式变量和组件默认值都可能记录了旧错误。修预期要给出原型证据，保留原行为断言，新增能在旧实现失败的断言。用户指出一处就反查同类控件及采集遗漏。
- 记录设计值、真实渲染和交互命中三者。CSS 字符串、源码片段或节点数不同只能作为线索。技术差异、样本差异、业务约束、确认缺陷和待核项逐项分列。分类不改变原校验结果。

## 数值怎么落到 React

React DOM 和 HTML 使用相同的 CSS 像素，不乘设备像素比。下表的数字写法用于 JSX 的 style 属性。组件 props 依组件契约解释，不能把同名数字直接当 CSS。

| 原型或实测项 | React DOM 写法 | 容易漏掉的检查 |
|---|---|---|
| 字体族、字号、字重 | `fontFamily: 'var(--font-body)', fontSize: 14, fontWeight: 500` | 按原顺序保留字体栈和回退字体。检查字体文件、字重范围、合成粗体、数字与中文分别实际命中哪款字体 |
| 行高、字距 | `lineHeight: '20px', letterSpacing: '0.2px'` | 数字行高是倍率，`lineHeight: 20` 会变成字号的 20 倍。原型若是比例则保留无单位值，检查子节点继承 |
| 内边距、外边距 | `padding: '8px 16px', marginBlockEnd: 12` | 分清父容器留白和子项外距。考虑外边距折叠、逻辑方向、首末项例外 |
| 水平、垂直间距 | `columnGap: 8, rowGap: 12` | 实际横距是右项 left 减左项 right，纵距是下项 top 减上项 bottom。检查 Space、按钮组、换行及分布对齐额外留白 |
| 宽高与伸缩 | `boxSizing: 'border-box', height: 40, minWidth: 80, width: '100%'` | 比较内容盒与边框盒。宽度受 flex、grid、min/max、滚动条和图标槽影响。实测宽度不一定应硬编码 |
| 单位、变量 | `width: 'calc(100% - 32px)', padding: 'var(--space-md)'` | rem 按根字号换算，em 和百分比按具体属性确定基准。自定义属性需要显式单位，例如 `'--space-md': '12px'` |
| 颜色、边框、圆角、阴影 | `color: '#1d2939', border: '1px solid #dbe2ec', borderRadius: 8` | 核实透明度、渐变色标、叠底、内阴影、遮罩、禁用态和父级滤镜。阴影不占布局尺寸 |
| 图标与动效 | SVG 保留 viewBox、路径、strokeWidth，伪元素与状态用 CSS 类 | 图标画布、图形边界、点击热区分开量。核对动画起止值、持续时间、延迟、曲线、循环、退出与减少动效 |

**测量方法**　等待 `document.fonts.ready` 和内容稳定。对文字实际宿主读取 `getComputedStyle(el)`，用 `getBoundingClientRect()` 测元素，文字节点用 `Range.getClientRects()` 看每行实际位置。保留小数，区分 transform 后的外框与布局尺寸。字体栈相同仍要用浏览器 Rendered Fonts 或 Chromium 的 `CSS.getPlatformFontsForNode` 确认字形来源。无法确认实际字体时明确缺证。静态尺寸要避开入场过程，动态过程独立采样。

**组件库落点**　先查主题预设及生成变量，再查组件 token、局部样式、内联声明和最后生效的选择器。全局规则只承载跨页面一致的值。表格具体列、按钮变体、弹窗正文的差异在对应层处理。Portal 弹层要核对真实挂载处的主题与作用域。原生选择器与组合框分别配对外框、值、箭头、清除区、下拉项和高亮层，不能拿隐藏输入框代表整个控件。

## 干部管理平台 V1 实测例

以下样本使用 1440 × 900 的 Chrome 桌面视口，字体按「字号 / 字重 / 行高」记录，尺寸和距离单位为 CSS px。换项目或原型版本需重新核实。

| 原型 | React / Ant Design 落点 | 数值与例外 |
|---|---|---|
| `--site-font` | `cadre.font.family` → `--chrs-font-family` 与 `token.fontFamily` | `NUM, "PingFang SC", helvetica, arial, verdana, sans-serif`。需核对不同文字的实际字体 |
| 4 / 8 / 12 / 16 / 20 间距 | `size.spaceXs/Sm/Md/Lg/Xl` 对应 `--chrs-size-space-xs/sm/md/lg/xl` | 示例中按钮间距 8、弹窗左右内距 20。按钮内部 6px 图文间距保留 6，不能就近取 8 |
| 页面标题、列表标题、计数 | `.chrs-page-heading h1`、`.chrs-list-heading h2`、计数 span | 数据同步和功能角色页分别按层核对 28 / 650 / 36、16 / 600 / 24、12 / 400 / 18。主题 heading 为 600，页面标题局部覆盖为 650 |
| 数据同步表头、任务名 | 表头 th 与 `.sync-task-name` | 表头 13 / 400 / 20，任务名 14 / 500 / 20。原型 7 行均为 14px，旧测试曾错误期待 13px |
| 功能角色名称、菜单与用户数 | `.function-roles-page .security-role-name strong` 与普通列 | 名称 14 / 700 / 20，普通列 14 / 400 / 20，文字色 #1d2939。此机上 700 命中 PingFangSC-Semibold，仍保留原声明 700 |
| 更多筛选、重置 | `.roster-more-filters`、`.roster-reset-filters` | 前者 112×40、14 / 500 / 20、左右 16、图文距 6。后者 80×40、14 / 400 / 20、左右 13、图文距 4 |
| 开始对比 | `CompareStartButton` 与 `.chrs-compare-start` | 109×40、14 / 500 / 18、圆角 6。宽度分解为边框 2 + 左右留白 32 + 四字 56 + 间隔 6 + 右箭头 13。另测禁用、启用渐变、按下缩放 0.975、伪元素流光周期 5.6s 与减少动效 |
| 页码与每页条数 | `.roster-pager` 与 `.roster-page-size` | 页码 32×32、12 / 400 / 18，横距 8。选择框 136×32，另查内部字号和展开选项。核验首尾页、跳页及改变条数后的请求 |
| 标准弹窗 | `ChrsModal`、`.ant-modal-content`、标题、正文、底栏 | 桌面标准宽 560，不能套主题 dialog 的 640。标题 16 / 600 / 24，关闭热区 32×32、图标 16×16。内容改变后复量整窗和滚动，并测打开即 Esc、切换视口、关闭后焦点返回 |

本项目样式入口为 `packages/chrs-ui/src/tokens.ts`、`components.css` 和 `apps/cadre/src` 下页面样式。生成的 tokens.css 不手改。历史漏扫常见于只量表头、只量第一行、忽略 strong/span、只比文字截图或直接沿用项目测试。尤其要检查行高变化但文字位置未动、字重声明不同但落到相同字体文件的情况。

# UI Taste · UI 评审与优化

`ui-experience-review` 是一个可在 Codex、Claude Code、Qoder CLI 和 Grok Build 终端版中使用的 UI 体验评审技能。它从用户要完成的任务出发，在浏览器里检查界面，解释哪里影响阅读或操作，给出设计方案。你也可以让它直接修改项目，再用相同的数据和操作路径复验。

例如，审核员每天要连续核对几十张单据。除了检查表格是否好读，它还会关注打开详情后能否看到审核依据、返回时是否还在原来那一行，以及能否用键盘继续处理下一单。

## 安装与调用

仓库名是 `ui-taste`，技能名是 `ui-experience-review`。按所用客户端选择一个安装位置。用户目录适用于个人的所有项目，项目目录相对于项目根目录。

| 客户端与官方文档 | 用户目录 | 项目目录 | 手动调用 |
| --- | --- | --- | --- |
| [Codex](https://developers.openai.com/codex/skills/) | `~/.agents/skills/` | `.agents/skills/` | `$ui-experience-review` |
| [Claude Code](https://code.claude.com/docs/en/skills) | `~/.claude/skills/` | `.claude/skills/` | `/ui-experience-review` |
| [Qoder CLI](https://docs.qoder.com/cli/Skills) | `~/.qoder/skills/` | `.qoder/skills/` | `/ui-experience-review` |
| [Grok Build 终端版](https://docs.grok.com/build/features/skills-plugins-marketplaces) | `~/.grok/skills/` | `.grok/skills/` | `/ui-experience-review` |

### 从安装包或 Git 安装

使用安装包时，把解压出的 `ui-experience-review` 文件夹放到上表对应的技能目录，避免多嵌套一层。

在 macOS、Linux 或 Git Bash 中执行。下面以 Claude Code 为例。使用其他客户端时，按表格替换第一行，例如 Qoder CLI 用 `skills_dir="$HOME/.qoder/skills"`。

```bash
skills_dir="$HOME/.claude/skills"
mkdir -p "$skills_dir"
git clone --depth 1 https://github.com/yaqiandaxia/ui-taste.git "$skills_dir/ui-experience-review"
```

只在当前项目使用时，将 [SKILL.md](SKILL.md)、[references/](references/)、[agents/](agents/)、[scripts/](scripts/) 和 [assets/](assets/) 一起复制到项目的 `ui-experience-review` 目录下，保留完整脚本、依赖锁文件和报告模板，跳过 `.git`、`node_modules` 和 `__pycache__` 目录。

### Codex 也可用技能安装器

已用 Git 安装的用户可跳过这一步。把下面这段话发给 Codex。

```text
$skill-installer 请从 https://github.com/yaqiandaxia/ui-taste 安装技能。
SKILL.md 位于仓库根目录，请使用路径 .，安装目录名为 ui-experience-review。
```

### 检查是否加载

打开新会话，输入表中的调用命令，检查能否选中技能。若找不到，先核对目录层级。Qoder CLI 还可以用 `/skills` 检查启用状态。

覆盖校验使用 Python 3 标准库。在技能根目录运行以下命令，帮助中应同时出现 `--init` 和 `--extend`。该命令只检查脚本能否启动，不代表评审完成。

```sh
python3 scripts/check_coverage.py --help
```

其他支持 Agent Skills 的客户端可按各自文档安装完整技能目录。[agents/openai.yaml](agents/openai.yaml) 提供 Codex 的展示信息和默认提示，评审规则写在 `SKILL.md` 和 `references/` 中。如果客户端能读取项目文件但不支持技能发现，可以直接要求它读取这两个位置并按任务选用专项。

**浏览器与截图**　技能本身不附带浏览器。检查点击、滚动、焦点和返回行为时，客户端需要能操作浏览器并访问目标页面。只有截图时，需使用支持图像输入的模型，评审范围限于画面中可见的内容。

### 运行自动化还原检查

网页对照工具需要 Python 3.9+、Node.js 20+ 和可用的 Chrome 或 Chromium。首次使用时，在技能根目录安装依赖并查看命令帮助。

```sh
npm --prefix scripts/visual ci --ignore-scripts
python3 scripts/audit.py --help
```

按[采集计划与绑定](references/visual-tools.md)配置两侧入口和状态，按[还原专项](references/fidelity.md)分别查看源码结构、视觉差异和证据缺口。键盘检查可用 `keyboard: true` 采集真实 Tab 焦点。[批量控件复核](references/reach.md)涉及按压、输入或退出遮挡层时，只在授权的隔离环境执行。

## 使用方法

在项目中打开客户端，输入上表中的调用命令，附上页面地址、项目路由或截图，再说明**谁在使用、要完成什么、希望改到哪一步**。只检查某个设备或需要保留某项交互时，直接写进请求。

| 你的要求 | 技能会做什么 |
| --- | --- |
| 评审 HTML 原型、设计稿或交互方案 | 逐页查看已有画面、弹窗和分支，重点分析审美、信息层级与操作路径 |
| 评审已开发的页面、系统或流程 | 在指定范围内分三轮实测交付物，核对关联弹窗、状态和分支，运行覆盖校验 |
| 对照设计稿、截图或原型验收实现 | 按范围核对控件、样式、图标、动效与交互。只查样式时区分内容变化与样式偏差，复验沿用问题编号 |
| 只给地址，未说明评审对象 | 先看已有上下文。仍无法判断且影响检查内容时，只问一次要评原型还是交付物 |
| 只看一个组件、只查某个方面 | 局部检查及直接影响，不强制整页矩阵 |
| 给设计方案、做原型 | 说明推荐布局、核心组件和取舍，按需制作局部可运行原型，不改业务项目 |
| 直接优化并复验 | 在授权范围内修改界面，检查受影响的操作和状态，对照改动前后的效果 |

默认只评审，不改项目。技能不会仅凭 `.html` 后缀判断是否为原型。如果已经明确要求实施，再补发地址会继续原任务。希望先看方案时，加上“等我确认后再改”。

### 专项按实际任务选择

只有项目涉及手机端且本次也覆盖手机时才加载手机专项。纯 PC、桌面缩放、触屏电脑和仅平板项目不加载。平板与触屏输入仍检查手势、可达性及重排。

无需预先指定行业。全面评审交付物时，评审者根据用户目标，把标准检查未覆盖的关键动作登记为必查项，例如切换商品规格后重核缺货状态、换语言后找回原章节、播客中断后实听续播位置。指定取证方式后不能用截图替代。旧标签数组继续可用，新增任务通过 `--extend` 补入，详见[覆盖与校验](references/coverage.md)。

### 怎样判断是否查全

两种模式的全面评审都会逐页、逐节点核对尼尔森十大原则和适用专项，说明范围及缺口。同一次操作可以支持多项判断。明确要求“按尼尔森十条逐条展示”时，会逐条列出证据。

**原型评审**用简要清单核对已有画面和可演示路径。已有失败页会检查提示和恢复入口，默认不制造网络异常、不反复点击占位按钮。可单独指定实测项，例如检查编辑弹窗按 Esc 能否返回。无需三轮实测和覆盖脚本。

**交付物全面评审**先登记页面、弹窗和能力，再检查正常使用、深入场景和反向复核。报告会说明校验结果。需要读屏实听时请说明目标平台。

交付物全面评审按[覆盖说明](references/coverage.md)在临时目录保留范围、底稿和快照。校验模式返回 0 只说明结构完整，仍须核对入口及真实证据。返回 1 需修正记录或补查，返回 2 只能报告部分覆盖。旧版底稿缺少快照和分项记录时，请保留原文件，在新文件初始化后迁移可核实的证据。

## 使用示例

前两个示例使用 Claude Code、Qoder CLI 和 Grok Build 终端版的 `/` 命令，第三个使用 Codex 的 `$` 调用方式。切换客户端时只需替换开头的调用命令，再把路由换成自己的页面。

### 1. 评审 PC 审批流程

```text
/ui-experience-review 只评审 PC 端 /approvals，不改代码。
审核员要连续处理多张单据。请从待办列表进入详情，逐个查看审批节点，
比较同一单据在列表和详情里的状态、操作入口和提示。
连续查看两条后，检查返回时的筛选、页码、滚动位置和键盘焦点。
说明哪些状态实际看过、哪些没看到，以及最应该先解决的问题。
```

一条有用的评审意见会写清问题如何复现。假设实际观察到返回列表后筛选被清空，结果可以这样写。

> **P1 · 返回待办后丢失筛选条件**  
> 在第 3 页打开详情再返回，仓库筛选被清空，列表回到第 1 页。审核员每核对一单都要重新筛选、翻页。建议恢复筛选和原行位置。用同一组单据连续查看两条，确认返回后能直接接着核对。

### 2. 给普通的数据看板重新设计布局

```text
/ui-experience-review 参考我上传的看板截图，给区域经理设计两个布局方案。
经理每天先找偏离目标最大的区域，再看趋势。请保留现有指标和单位，
比较两种构图的首屏信息、阅读顺序和取舍，推荐一版。只给方案，不改代码。
```

### 3. 直接优化移动端表单并复验

```text
$ui-experience-review 直接优化 /stores/edit 的移动端表单。
重点处理长门店名换行、表单报错后找不到字段、底部按钮遮挡输入框的问题。
保留现有校验、权限和提交逻辑，使用本地模拟数据，不提交真实业务数据。
修改后对照相同视口复验，区分浏览器模拟结果和仍需真机确认的部分。
```

## 能力与参考

| 专项 | 重点 |
| --- | --- |
| [UI 还原度审查](references/fidelity.md) | 全量验收先冻结两侧清单，再用 [专项脚本](scripts/check_fidelity.py) 校验记录。可按[单场景模板](assets/report-template.md)和[总报告模板](assets/index-template.md)交付 |
| [视觉设计](references/visual-design.md) | 判断整屏焦点，探索不同构图，打磨字阶、留白、色彩和组件比例 |
| [体验评审](references/review.md) | 对照尼尔森十大原则与专项依据，检查一致性和连续操作负担，区分 P0–P3 严重程度和修复顺序 |
| [原型评审](references/prototype.md) | 逐页分析已有设计、关键决策和操作成本，区分设计问题与演示限制 |
| [覆盖与校验](references/coverage.md) | 核对交付物的范围变化、三轮记录、分项结论、证据及受阻原因 |
| [交互重构](references/interaction.md) | 找出重复输入、跳转和定位成本，比较行内展开、主从分栏与独立详情页 |
| [长流程与复杂表单](references/complex-forms.md) | 按步骤依赖安排填写顺序，减少跨表重复录入，检查缺件续填、进度变化与提交前纠错 |
| 手机专项（仅涉及手机时读取） | 检查触控区域、软键盘、手势、横竖屏、长列表和横向表格 |
| [可访问性](references/accessibility.md) | 检查键盘路径、焦点、对比度、缩放与辅助技术可识别的信息 |
| [反馈与动效](references/motion.md) | 检查等待反馈、快速切换、布局跳动和减少动态效果模式 |

**验证范围**　截图只能支持可见范围内的判断。原型或设备模拟结果不能代替真实系统或真机验证。修改代码后会检查直接受影响的交互，业务计算、接口、数据写入和权限正确性需要单独安排验证。

# 批量控件复核

只在已授权且真实隔离的页面执行。先校准正常、同名、滚动、禁用和弹窗场景。常规 audit 传 --reach 可在完整核验后自动补查；复用冻结清单可直接运行：

```sh
node scripts/visual/cli.mjs reach adapter.mjs RUN OUT/state-coverage.tsv NEW
```

适配器为可信本地 ES 模块，默认导出对象。设置 isolated 为 true，sides 按原计划端名提供 documentHash 和必要配置；setup(page,ctx) 负责在导航前拦截请求、匹配原场景和加载状态，ctx 包含 scene、state、side、config 和 viewport。用 bind(ctx) 返回该侧解析后的绑定；locale、timezoneId、context、launch 与原采集保持一致。默认先 Tab 后悬停；Tab 会关闭菜单时另设 pointerFirst 为 true，独立复测。按需开启 press、escape；仅显式给 sample 和 editable(ctx,row) 且返回 true 时试填空白文本框并清空。点击抑制不能阻止按下即提交、失焦写入和页面脚本，未完成隔离不得运行。勿输入密码、凭据或真实个人资料。

每条保留原始侧、页面、节点、缺测项，严格复查原回执和新页面的资源。按语义、行、字段和唯一键找回节点，不能按旧序号或近似尺寸匹配。使用多点命中和滚动，检查真实键盘目标、焦点轮廓和各层样式，裁片前后核实身份、状态与稳定性。弹窗退出后重新定位，不沿用旧节点。重建频繁时先关闭输入和按压单独取证，再按范围补查。独立重试保存到新目录。

controls.tsv 分列 direct、afterRecovery 和 remaining；同一条可在不同列有不同状态。仅原场景有证据才计直接触达，退出遮挡后保留原缺口。covered、outside、disabled-or-inert、detached、ambiguous、missed 和缺资源要分别处理。编号 JSON.GZ 与 PNG 可复查。退出 0 只说明目标状态取得证据，2 仍有缺口，3 为执行错误。触达不代表两侧视觉相同；使用 sweep 的 keyboard:true 为重点实例独立取证，按阶段和控件逐项复验。复查 state-coverage.tsv，保留未验证、单侧和业务例外。

合并补测：`python3 scripts/merge_reach.py 原清单 新目录 首轮目录 补测目录`。核对同一计划、源快照、节点、待核状态和图片摘要，保留每次记录。ledger.tsv 仅在原场景直接取证齐全时标 complete，partial 表示只补到部分，recovery-only 仅恢复后触达，unverified 仍缺证。据此复查实际控件与适用性，不作为自动视觉通过判据。

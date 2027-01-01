# 采集计划与绑定

从[入口](fidelity.md)运行，[源码](source-mapping.md)单独配置。每端提供 url 或可信 setup；场景例子：

```json
{"id":"edit","bind":{"save":"button"},"required":["save"],"expect":[{"action":"visible","target":"form"}],
 "sweep":[{"id":"lookup","keyboard":true,"target":{"reference":"#q","implementation":"form input"},"sample":"abc"}]}
```

sweep 每个目标必须唯一可见。独立采 idle、hover、focus；仅授权隔离输入传 sample，另测 input、clear。预期状态名为 ID-阶段，checks 用 phase=sweep，查 element、frame、placeholder 各层。keyboard:true 增加真实 Tab，核对 activeElement、:focus-visible、外沿和偏移。程序焦点不可替代。
全量预列每态含 default，别名填数量，资源用响应 SHA-256。
```json
[{"scene":"edit","state":"default","reference":{"save":1},"implementation":{"save":1},"implementationResources":[]}]
```

- 每场景同时有参考和至少一个实现。可覆盖 url、viewport、sides、bind、steps、states、expect。状态对象至少含 id，可单列 viewport。不同分支、弹层、宽度独立编号。默认浅色、UTC、DPR 1。固定 locale、timezone、context、字体与数据。
- bind 值为 CSS 或 {css,text,name,within,closest,child,nth,repeat,keyBy,frame}，匹配可见节点后取祖先和后代。frame 从 0 开始，默认逐文档查找。按端名或 reference/implementation 映射，端名优先。跨 frame 变换、封闭影子树、画布内部及未读样式另证。
- 先场景 steps 再状态 steps，最后 expect。target 用 CSS、{role,name}、{text} 或双端映射。动作 click、hover、press、visible、hidden、scroll，fill 配 value，tab 可配 reverse/max，assert 配 selector。另有 key、release、move、wait、reduced。释放可能触发写入，先隔离。
- 可信 .mjs 默认导出计划。端级 setup(page,ctx) 在自动导航前执行，自动导航后执行全局和场景 prepare。verify({page,resources,frames,ctx}) 可断言加载版本，documentHash 锁定入口，inputs 声明依赖文件。用 settleTimeout 等稳定，requireStatic 拒绝动态画面。atMs 只记录定点样本。

每个预期状态可加 `"checks":[{"object":"save","field":"color","value":"rgb(0, 0, 0)"}]`。按 signals.tsv 的文本精确比，phase 默认 static，运动用步骤 ID。省略 value 只比双侧；缺证、歧义、基线变化均不通过。

--top 可按 --scene、--state、--subject、--kind、--property、--offset 查询。findings.sqlite 中同框和父层反查及源码定位仅为候选。--new 查新增，--shifts 查位移，缺修前节点保留未知。gallery 不代替报告标注。

批量补证传 `--reach adapter.mjs`，仅在授权隔离环境使用。按需查[触达协议](reach.md)。原清单保留，关闭遮挡后的结果另记，不能抵扣原状态。

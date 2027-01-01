# 源码定位

src.json 中路径相对该文件。列齐外部 CSS、共享组件和可读嵌入文档。静态分析不执行目标代码或下载资源，跳过构建、缓存、依赖与符号链接。

```json
{"html":["design.html","design.css"],"react":["src","shared"]}
```

可选 documentHash 锁定参考，reactHashes 指向含 files 路径摘要映射的 JSON。targets 可按 id、scene、state 指定 html 与 react 过滤器，支持 tag、class、id、text、attrs、file 后缀、line 和 component。例子：

```json
[{"id":"@save","html":{"attrs":{"data-action":"save"}},"react":{"file":"Editor.tsx","tag":"Button"}}]
```

直接调用 `node scripts/visual/cli.mjs source src.json OUT` 可纯静态使用，或增加 run 与 side 关联现有采集，auto 选 false 仅查指定项，"all" 包含自动候选。mapping.tsv 记录行列和候选，transfer.tsv 列出事件及转换，style-map.tsv 与 declarations.tsv 给出静态样式线索，surface.tsv 对照跨结构绘制层。reference.tsx 为语法检查过的草稿，不迁移事件、动态资源或业务逻辑，不能直接替换组件或用作安全清洗器。

动态表达式、CSS-in-JS、条件、变量、继承和默认样式须回查生效层。单候选也要验证，同名或行号漂移时查实际字段。保留原始表达式，不执行 eval。

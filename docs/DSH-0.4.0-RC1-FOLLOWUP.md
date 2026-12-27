# DSH 0.4.0-rc.1 宿主适配取证（1.2.2）

> 本文记录 1.2.1 → 1.2.2 的宿主适配：为什么升 0.4.0-rc.1 后插件被「不兼容」挡住、
> `engines.dsh` 与 peer 怎么改、`cordis-associate-colon`（`.` → `:` 子服务键）怎么迁，
> 以及其余升级指南逐条排除的依据。日期：2026-12-28（装机时间 2026-12-27 深夜起）。

## 一、现象与一句话结论

桌面端升到 **DSH 0.4.0-rc.1** 后，已装的 1.2.1 在插件卡片上显示「与当前 DSH 不兼容」：
`engines.dsh` 上界为 `<0.4.0-0`，宿主门禁（`includePrerelease: true`）据此拒绝运行。

一句话：**1.2.1 的代码在 0.4.0-rc.1 上靠 cordis 4.3.0 的 P19 兼容层不会触发 1.2.0 那类 503，
真正挡住它的是版本范围上界；1.2.2 把范围补第六支 `>=0.4.0-rc.1 <0.5.0-0`（天花板 `<0.5.0-0`，
与 workbuddy 的上界同值），同时按指南主动迁到 `connection:authentication` 冒号键，不再把
正确性押在「P19 过渡兼容不会移除」上。**

## 二、装机产物盘点（逐版本以产物为准）

- 运行版本：`cordis_inspect` 的 Host `Runtime.getVersion()` 返回 `0.4.0-rc.1`。
- `app.asar` sha256：`b641e38981f3dd26b1bc872d364df14f9958c06f31cde0dd9c8165cdb5108b29`。
- 包计数（遍历 asar 内 `dsh/node_modules/@deepseek-ai/*/package.json`）：
  - `@deepseek-ai/dsh` 与 `@deepseek-ai/dsh-*` 共 **384** 个，**384 个全部为 `0.4.0-rc.1`**（末项 `dsh-typert-protocol` 等均为同号）；
  - `@deepseek-ai/cordis` 为 **`4.3.0`**；`schemastery` 为 **`3.21.0`**；`@earendil-works/pi-ai` 为 **`1.11.0`**；
  - `dsh-app-boot` 的 `unmetRequirements` 仍用 `semver.satisfies(range, { includePrerelease: true })`（产物 `dsh-app-boot/lib/index.js:1424`），且 `engines.dsh` 单独决定、peer 被忽略。
- 升级指南索引 `docs/upgrade-guide/README.md`：共 **29** 个 `v*` 版本目录、**335** 个条目目录。
  索引里最高的目录是 `v0.4.0-alpha.3`（**没有** `v0.4.0-rc.1` 目录——该索引由 `0.4.0-rc.1` 打包时生成，只收当时已写下的条目）。

### 底座版本变化（0.3.0-rc.1 → 0.4.0-rc.1）

| 底座 | 0.3.0-rc.1 | 0.4.0-rc.1 | 对本插件的影响 |
|---|---|---|---|
| `@deepseek-ai/cordis` | 4.2.0 | **4.3.0** | 关联服务键改 `:`；带 P19 `.`→`:` 规范化（过渡兼容） |
| `@deepseek-ai/schemastery` | 3.20.0 | **3.21.0** | 类型检查 0 错误；插件 peer `<4.0.0` 已覆盖 |
| `@earendil-works/pi-ai` | 1.9.0 | **1.11.0** | `parseChunkUsage` 逐字未变；`classifyPiAiError` 增 1 条分支（见 §五） |
| `@deepseek-ai/dsh-*` | 0.3.0-rc.1 | **0.4.0-rc.1** | 主树 `pnpm-workspace.yaml` overrides 与 dev/peer 同号跟进，`tsc` 双树 0 错误 |

## 三、升级指南核对（`v0.3.0-rc.2` → `v0.4.0-alpha.3`，共 6 个目录 57 项）

按 `dsh-doc` 规则：`upgrade-guide/v<T>/` 描述从 `vT` 升级到下一版的改动；本插件上一轮真机基线为
`0.3.0-rc.2`（代码同时声明支持 `0.2.0-rc.1` 起的 `0.2.x`），目标为已发布的 `0.4.0-rc.1`，故核对
索引中 `v0.3.0-rc.2`、`v0.3.0-rc.3`、`v0.3.0-rc.4`、`v0.4.0-alpha.1`、`v0.4.0-alpha.2`、`v0.4.0-alpha.3`
共 6 个目录（11 + 5 + 13 + 12 + 15 + 1 = **57** 项）。

插件实际 `import` / `declare module` 的宿主包集合（脚本枚举 `src/**/*.ts(x)`）：
`dsh-atomic-write`、`dsh-home-paths`、`dsh-llm`（`resolveRetryPolicy`、类型）、`dsh-llm-pi-ai`
（`PiAiAdapter`、`ResolvedPiAiProviderProfile`）、`dsh-attachment`（类型）、`schemastery`、
`dsh-client-connection`（仅 `import type {}`）、`dsh-host-webserver`（仅类型）、
`dsh-client-ui-settings/client`、`dsh-client-locale/client`、`dsh-client-ui-slots`（类型 + `declare module`）、
`dsh-client-ui-renderer/client`（类型）。客户端注入的槽位为 `settings.section`、`conversation.input.right`、
`conversation.composer.dock`、模型标签槽、`sidebar.panellist`、`main`（不用 `conversation.chat.node`）。

### 读了全文并处理的 7 篇

| 指南 | 处理结论 |
|---|---|
| `v0.4.0-alpha.1/cordis-associate-colon` | **适用，已迁移（代码改动）**。详见 §四。 |
| `v0.4.0-alpha.2/cordis-std-timer` | 不适用：`timer` 服务键改为 `std:timer`，注入 `timer` 不再激活。插件不 inject `timer`、不读 `ctx.timer`，也不调用 `ctx.timeout` / `ctx.interval` / `ctx.throttle` / `ctx.debounce`（grep 全仓 0 命中）。 |
| `v0.4.0-alpha.1/cordis-event-options` | 不适用：`ctx.on/once` 布尔第三参不再作 `prepend` 简写。插件对宿主只有 `loader/volatile-update` 的两参 `on`（`src/index.ts`），无布尔第三参；4.3.0 类型检查 0 错误。 |
| `v0.4.0-alpha.3/llm-type-map-declarations` | 不适用：`MessageSourceMap` 等映射表需改在 `@deepseek-ai/dsh-llm/types` 声明。插件源码中无 `declare module '@deepseek-ai/dsh-llm'`（唯一 `declare module` 在 `dsh-client-ui-slots`），`dsh-llm` 类型检查 0 错误。 |
| `v0.4.0-alpha.2/transcript-width-variables` | 不适用：`--dsh-chat-content-width` / `--dsh-composer-card-max-width` 只在消息列内重置；插件两个变量名 grep 0 命中，且不在消息列内渲染（见上槽位列表）。 |
| `v0.4.0-alpha.1/pi-ai-1-11-model-catalog` | 不影响 Qoder：移除/降容的是 `openai` / `azure` / `openrouter` / `zai` 等内置目录项，本插件走自己的 Qoder provider 与模型目录，不写 `modelOverrides`；pi-ai peer `>=1.0.0 <2.0.0` 已覆盖 1.11.0。 |
| `v0.3.0-rc.2/pi-ai-1-10-model-catalog` | 同上：移除项均在 `github-copilot` / `huggingface` / `opencode` / `openrouter` / `radius` / `vercel-ai-gateway`，与 Qoder 无关。 |

### 其余 50 项按摘要与插件使用面排除（分组列出依据）

- **`v0.3.0-rc.2`（其余 10 项）**：`agent-testing-register`（测试用 `AgentRegistry.register`）、`chat-session-stats`（`ChatSnapshot.legacy`，插件不读 Chat 快照）、`chat-tools`（内置 Chat preset 工具集）、`computer-use-skill` / `cua-default-enabled` / `cua-native-cleanup`（CUA）、`pi-image-dimensions`（pi-ai 请求图片尺寸缺省上限 2000px——插件只做图片开关与尺寸目录透传，未写死该默认值且与 Qoder 网关自有约束无关；双树类型检查通过）、`session-fork-origin-removed` / `session-fork-stored-cut` / `session-persistence-fork-continuation`（会话 fork 与持久化，插件不调用）。
- **`v0.3.0-rc.3`（全部 5 项）**：`exec-host-allowed-hosts` / `exec-host-policy-rename` / `exec-host-workspaces`（执行主机策略）、`session-history-events`（`session/page` → `session/events`）、`workflow-ralph-removal`。插件不读 session 历史、不用执行主机或 workflow。
- **`v0.3.0-rc.4`（全部 13 项）**：`agent-factory-start`、`agent-request-finish-event`（插件不监听 `agent/request-error` 或 `agent/request-finish`）、`compaction-*`（2 项）、`credentials-required-at-startup`、`cua-*`（2 项）、`forge-worktree-split`、`session-directory-readers`（Session Controller `/client/directories`，插件未 import）、`session-persistence-deletion-members`、`ssh-connect-timeout`、`subagent-results`、`tool-registry-selector`。插件均不触及。
- **`v0.4.0-alpha.1`（其余 9 项）**：`agent-carrier`、`auxiliary-models`（辅助模型设置取代标题/Timeline 覆盖，插件不改这两类模型设置）、`compaction-pressure-trigger`（压缩阈值）、`job-registry-detach`、`new-file-preview-removal`、`subagent-parent-options`、`workspace-client-environments`、`workspace-environment`、`workspace-identity-by-id`。插件不读压缩配置、jobs、workspace 存储域或对应 Remote 接口。
- **`v0.4.0-alpha.2`（其余 13 项）**：`agent-loop-create`（`ctx.agentLoop.create()` → `ctx.agents.create()`，插件不创建 Agent）、`client-commands` 与 `input-trigger`（自定义 Web 组合页面须自带的服务，本插件走宿主既有 Web 组合与槽位，不自建组合页）、`conversation-scroll-marks`（Conversation scrollport 滚动标记，插件不在 Conversation 内挂载滚动视图）、`cua-helper-build`、`explicit-hostid-workspace-files`（Workspace Files RPC 参数）、`forge-service-domains`、`ptc-remove-execution-mode`、`session-search-remote-stream`、`session-search-service`、`subagent-fork-step`、`team-menu-default`、`workspace-session-stop-session-ids`。上述 Remote / 服务 / 事件名在 `src/` 与 `cordis.patch.yml` 中均为 0 命中。

## 四、`cordis-associate-colon`：P19 证据与三分支条件注入

### 4.1 装机产物里的事实（逐行核对）

- cordis **4.3.0** `lib/index.js`：
  - `normalizeServiceName(name)` = `name.includes('.') ? name.replaceAll('.', ':') : name`（注释标注 `P19 transition compatibility`）。
  - 调用点覆盖：`provide`、`_getImpl`（`reflect.get`）、`locate`、`inject` 的 `Inject.resolve`（数组与对象键都过它）、`ReflectService.handler.get/set/has`，以及 `Service` 构造器（`super(ctx, name)`）。
  - `createTraceable` 第 136 行：`const associated = tracker.associate && normalizeServiceName(`${tracker.associate}:${prop}`)`，命中 `useSite.reflect.props[associated]` 时执行 `Reflect.get(ctx, associated, ...)`。
- `dsh-client-connection@0.4.0-rc.1`：
  - `ConnectionAuthentication` 构造器：`super(ctx, 'connection:authentication')`；
  - `HostConnectionService` 构造器：`this.authentication = ctx["connection:authentication"]`（第 370 行）；
  - `admit(request)` 仍是先 `isTrustedRequest`（读 `this.owner.get("webServer")`）再 `this.authentication.authenticate(request)`（第 411–415 行）。
  - `HostConnectionService` 新增 `ctx.on("webserver/authorize", ...)` 监听（宿主侧注册路由的第二道门，≥0.2.3-alpha.1 的 `auth: 'required'` 由它执行）。

### 4.2 两个推论（与「1.2.1 在 0.4.0 上是不是本来就 503」有关）

1. **1.2.1 的代码在 0.4.0-rc.1 上不会因为 503 坏掉**：插件写 `.` 键时，`reflect.get('connection.authentication')`
   和 `inject(['connection.authentication'])` 都被 P19 规范化成 `connection:authentication`，与宿主一致。
   用户看到的「不能用」是 **`engines.dsh` 门禁拒绝装载**（卡片显示「与当前 DSH 不兼容」），根本没走到插件代码。
2. **但仍应主动迁到冒号键**：指南明写 P19 是过渡方案，会在后续破坏性发布窗口移除。迁到冒号后，
   即便 P19 被移除，0.4.x 上路由依然正常。

### 4.3 为什么不只写 `inject(['webServer', 'connection', 'connection:authentication'])`

与 1.2.1 不照 issue 建议无条件加 `.` 键同理，还多一层键名跨线：

- `0.2.0-rc.1 ~ 0.2.2-rc.5` 根本没有 authentication 子服务 → 无条件 inject 任何键都会让 fiber 永不激活、一条路由都不注册。
- `0.2.3-alpha.1 ~ 0.3.x`（cordis ≤4.2.x，无 P19）只提供字面点号键 `connection.authentication`；若在代码里写死 `connection:authentication`，在 cordis 4.2.0 上 `Inject.resolve` 不做规范化，冒号服务永远 unavailable → 同样一条路由都不注册。

因此 1.2.2 采用**三分支探测**（先冒号、再点号、都没有走老路）：

```ts
if (ctxWithWeb.reflect.get('connection:authentication', true) !== undefined) {
  ctxWithWeb.inject(['connection:authentication'], (ctxWithAuth) => registerRoutes(ctxWithAuth))
} else if (ctxWithWeb.reflect.get('connection.authentication', true) !== undefined) {
  ctxWithWeb.inject(['connection.authentication'], (ctxWithAuth) => registerRoutes(ctxWithAuth))
} else {
  registerRoutes(ctxWithWeb)
}
```

两套 cordis 下的实测（用真实 `Context` / `Service` 子类跑过）：

| 运行时 | 模型 | 结果 |
|---|---|---|
| 装机 cordis **4.3.0**（asar 提取直跑） | 0.4.0 冒号模型 | `{"peer":{"id":"peer-04"}}` |
| 装机 cordis **4.3.0** | 0.3.x 点号模型（P19 规范化后走第一分支） | `{"peer":{"id":"peer-03"}}` |
| 装机 cordis **4.3.0** | 0.2.2 无子服务模型 | `{"peer":{"id":"old"}}` |
| 本地 cordis **4.2.0** | 0.4.0 冒号模型（4.2.0 把 `:` 键当普通字符串键，不改道） | `{"peer":{"id":"colon-on-42"}}` |

## 五、`classifyPiAiError` 与 `parseChunkUsage`（pi-ai 1.9.0 → 1.11.0）

- `parseChunkUsage`：装机 pi-ai **1.11.0** 的函数体与现有夹具 `host-usage-parsing.json` 的 `parseChunkUsage`
  **逐字相同**（脚本比对 `true`），仅更新夹具 `source` 元数据为 `dshVersion 0.4.0-rc.1` / `piAiVersion 1.11.0` / 新 asar 哈希。
- `classifyPiAiError`：跑 `DSH_ASAR="<装机路径>/resources/app.asar" node scripts/extract-host-classifier.mjs --check`
  确认夹具不一致；重提取后唯一代码差异是新增一行（当 `status === void 0` 时）：
  `if (/schema_enforcement_failed/i.test(message)) return "SERVER";`
  （结构化输出 schema 强制失败归 `SERVER`，排在 `Throttling error:` 之后、`transportCode` 之前）。
- 对本插件 7 档失败 × 两种读法的映射**零影响**：`shim.spec.ts` 的对齐用例在重提取后通过；带 `DSH_ASAR` 跑全量测试时
  golden 自检用例也实际执行并通过了（不依赖「CI 没装宿主所以跳过」）。

## 六、版本范围：为什么上界 `<0.5.0-0`，却仍写六支而不是一支

workbuddy 5.43.8 写的是 `engines.dsh: ">=0.1.7-rc.1 <0.5.0-0"` 单支。它在宿主门禁（`includePrerelease: true`）和
DSH profile 的 pnpm（`autoInstallPeers: false`，profile 不强制解 peer）下都能跑通；但在 **node-semver 标准语义**下，
`>=0.1.7-rc.1 <0.5.0-0` 只会对 `0.1.7` 元组的预发布开口，`0.4.0-rc.1` 的标准 `satisfies()` 为 **false**（若用户或工具按标准
语义跑 `npm/pnpm` 装带 peer 的工程就会 `ERESOLVE`）。

本仓库 `tests/dsh-line.spec.ts` 从 1.2.0 起钉住「`engines.dsh` 与全部 `dsh-*` peer/dev 同一个字符串、逐元组开分支、
两套语义在已测宿主上都判 true」。因此 1.2.2 保持下界 `>=0.2.0-rc.1`（不跟 workbuddy 回到 0.1.7），只补第六支并抬上界：

```
>=0.2.0-rc.1 <0.3.0-0 || >=0.2.1-rc.1 <0.3.0-0 || >=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0 || >=0.4.0-rc.1 <0.5.0-0
```

- 上界 `<0.5.0-0`：与 workbuddy 的 `<0.5.0-0` 完全同值；带 `-0` 才能挡住 `0.5.0-rc.1`（写 `<0.5.0` 会静默放行整条 0.5 预发布线）。
- `0.4.1-rc.1` 这类未来补丁号在标准语义下仍拒（元组规则），已加进 `UNGATED_PRERELEASES` 待办表。

## 七、验证记录

- **先红**：仅把 `tests/dsh-line.spec.ts` 改成上述新范围预期而 `package.json` 未改时，该文件 **9 条失败 / 15 条通过**。
- **后绿**：改 `package.json`（`1.2.2` + 六支范围 + `files` 增加本文件）、`pnpm-workspace.yaml` overrides、
  条件注入与重提取夹具后：
  - `tsc -p tsconfig.json && tsc -p tsconfig.client.json`：**0 错误**；
  - `DSH_ASAR` 指向装机 `0.4.0-rc.1` asar 的 `pnpm run test`：**1555 通过 / 18 跳过**（67 文件通过 / 2 跳过），
    比 1.2.1 的 1553 多出的 2 条是新加的 0.4.0 通过性用例与 0.4.0 401/403 门禁透传用例；
  - `tests/route-admission-real-cordis.spec.ts`：8 条（含 0.4.0 冒号模型正常放行 + 401/403 全路由拦截）。诚实说明：
    在 cordis 4.3.0 下，即使不改 `src/index.ts` 这 8 条也会因 P19 通过——它们钉住的是「0.4.0 形态下门禁没丢、正常路径不 503」，
    而不是区分 1.2.1/1.2.2 条件注入代码的负控（那要靠 4.3.0 去掉 P19 或未来版本验证）。同时顺手修正了 1.2.1 独立审查指出的
    测试文件头两处表述不准确注释。
- **真机（DSH 0.4.0-rc.1 桌面端，维护者本机）**：link 安装后重启，维护者确认插件卡正常显示、不再报不兼容，功能正常。
- **独立代理审查**：PASS（隐私无泄漏；复核了 384 个同号包、57 项指南计数与全量 1555/18 结果；指出的标签与注释笔误已全部修掉）。

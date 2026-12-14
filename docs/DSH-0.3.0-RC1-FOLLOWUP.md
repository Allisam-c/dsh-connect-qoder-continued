# DSH 0.3.0-rc.1 升级跟进调研 —— dsh-connect-qoder-continued

> 调研日期：2026-12-13
> 宿主：DSH Desktop **`0.3.0-rc.1`**（本机 `app.asar` 内 382 个 `@deepseek-ai/dsh*`
> 全部为 `0.3.0-rc.1`；asar sha256 `a9d03513…38ced1`；宿主包发布于 2026-12-12）
> 插件：`dsh-connect-qoder-continued` **1.0.1 → 1.1.0**（本轮**要改代码**，
> 与前几轮「只升依赖树」不同）
> 上一轮：[`docs/DSH-0.2.2-RC5-FOLLOWUP.md`](DSH-0.2.2-RC5-FOLLOWUP.md)

---

## 零、结论摘要

**结论：这是换线，不是推进。** 0.2.2-rc.5 → 0.3.0-rc.1 同时换了 **cordis**
（4.1.0 → 4.2.0）、**schemastery**（3.19.0 → 3.20.0）与 **pi-ai**
（1.3.0 → 1.9.0）三条底座，本插件被三处类型/结构破坏打断：

| 层 | 结论 | 所需动作 |
|---|---|---|
| `ResolvedPiAiProviderProfile` 新增必填 `requestImageBudgetCount` | 🔴 `src/adapter.ts` 手工装配 profile、不走 `resolveProfile`，宿主默认值不会替我们补 → **TS2741** | **补字段**（取宿主默认 `20`，已做） |
| `dsh-client-ui-slots` 根导出改成宿主侧 stub | 🔴 `types` 仍指向同一份 client d.ts，**类型全过、运行时炸**（`SlotCore is not a constructor`，12 例） | **测试侧改加载真 bundle**（`tests/host-slots.ts`，已做） |
| `classifyPiAiError` 换签名 + 新 `transportCode` / `EMPTY_RESPONSE` | 🟡 判据本体没动，但 `status` 现在**直接参与**分类 → 本插件 `ERROR_MAP` 挑的状态码成了新的输入 | **重提取夹具 + 新增两读法对齐用例**（已做） |
| pi-ai 1.3.0 → 1.9.0 的 `parseChunkUsage` | 🟡 usage 帧的读法多了一条 OpenRouter 通道，缓存命中判定不变 | **重提取 usage 夹具**（已做） |
| `dsh-client-ui-settings-plugins` 在 0.3.0 线**没有对应版本**（停在 0.2.2-rc.5） | 🟡 本插件对它只剩一条 `import type {}` 残留（1.18.0 起不再注册那两个槽） | **删声明**（peer / inject / files，已做） |
| peer 范围覆盖 `0.3.0-rc.1` | 🔴 标准语义判 false —— 第五支 `>=0.3.0-rc.1 <0.4.0-0` 必须补 | **补分支**（已做） |
| 版本基线测试 `tests/dsh-line.spec.ts` | 🟡 `0.3.0-rc.1` 还躺在排除表里 | **移入放行表**（已做） |
| 开发依赖树 | 🟡 钉在 0.2.2-rc.5；pi-ai 覆盖曾误取 1.10.0 | **整线升 0.3.0-rc.1、pi-ai 对齐宿主实际的 1.9.0**（已做） |
| 宿主路由准入（注册表那条安全说明） | 🟡 1.1.0 那套处置（显式 `auth: 'required'` + `engines.dsh` 下界 0.2.2-rc.2）**依据是错的**：宿主执行 `auth` 从 **0.2.3-alpha.1** 起，整条 0.2.x 忽略该字段；而 `requestRejection` 在 0.2.x 全线可用、`admit` 两线都有 | 见 §十：门搬进插件（`ctx.connection.admit`），下界改 0.2.0-rc.1（1.2.0） |

真机：维护者在 0.3.0-rc.1 桌面端 `link:` 实测通过（§8.4 末）。

回归：`pnpm run check` 全绿（**1540 通过 / 18 跳过**，typecheck 双树 + build）。

---

## 一、实测环境

装机 `app.asar` 里 `node_modules` 的实际版本（`node .tmp-release/asar-030-summary.mjs`
一次性统计，脚本见 §七，不进仓库）：

| 包 | 0.2.2-rc.5（上一轮基线） | **0.3.0-rc.1（本机）** |
|---|---|---|
| `@deepseek-ai/dsh` 及全部 `@deepseek-ai/dsh*` | 0.2.2-rc.5（329 个） | **0.3.0-rc.1（382 个，无一例外）** |
| `@deepseek-ai/cordis` | 4.1.0 | **4.2.0** |
| `@deepseek-ai/schemastery` | 3.19.0 | **3.20.0** |
| `@earendil-works/pi-ai` | 1.3.0 | **1.9.0** |
| `@deepseek-ai/dsh-client-ui-settings-plugins` | 0.2.2-rc.5 | **不存在**（npm 上也停在 0.2.2-rc.5） |

> **0.3.0 线上只有一份指南，且与本插件无关**：asar 内
> `@deepseek-ai/dsh/docs/upgrade-guide/` 共 **278 个指南目录**，覆盖
> `v0.1.7-rc.2` 到 **`v0.3.0-alpha.1`**；`v0.3.0` 线只有
> `v0.3.0-alpha.1/client-ui-rewind-removed` 一条，讲的是移除
> `@deepseek-ai/dsh-client-ui-rewind` 那个实验性 bundle——本插件既不装它也不在
> `cordis.patch.yml` 里插 `id: rewind` 行，**不受影响**。
> 本轮判据因此仍主要来自**装机产物本身**：类型破坏由 `tsc` 报出，行为变化由逐字
> 提取的宿主原文比对。
>
> 本版本用得上的是**前几条**（§二/§三/§四 的判据都从这些来）：
> `v0.2.2-rc.5/pi-image-resize-defaults`、`v0.2.3-alpha.4/pi-ai-1-9-model-catalog`、
> `v0.2.2-alpha.2/pi-ai-request-image-count`。另两条与本节末尾的准入改动直接相关，
> 记在 §九：`v0.2.2-rc.2/connection-page-peer`、`v0.2.1-alpha.3/plugin-engines-dsh`。
>
> ⚠️ **本文件初版（提交 `69ee0c2`）在这里写过一句错话**：「最新只到
> `v0.2.1-alpha.1`，没有任何 `v0.3.0*` 目录」。前半句错在只打印了每行的
> `md.slice(0, 40)`，把 278 条按字典序截断成了看着像全表的前缀——结论正好把
> `connection-page-peer` 这条**最该读的指南**漏掉了。教训：**清单类结论要打印
> 计数与末项**，否则「没找到」和「打印被截断」在输出里长得一模一样。

### 1.1 为什么 rc.1 就动手，不等 GA

宿主的兼容门禁带 `{ includePrerelease: true }`（README「受支持的宿主范围」§），
`0.3.0-rc.1` 的桌面端用户装得上、且装上就是**当前坏掉的插件**——本轮的直接触发
就是用户升级后插件加载失败。等 GA 再适配等于让整条 rc 线的用户裸奔一个版本。

---

## 二、P0：会让编译或运行失败的三处

### P0-1 · `requestImageBudgetCount` 成为必填

```ts
// node_modules/@deepseek-ai/dsh-llm-pi-ai/lib/types/image-policy.d.ts
export declare function resolveImageRequestBudget(
  model: Pick<Model<Api>, 'inputLimits'>,
  profile: Pick<ResolvedPiAiProviderProfile,
    'requestImagePixelBudget' | 'requestImageMaxDimension' | 'maxImageBytes'
    | 'maxRequestImageBytes' | 'requestImageBudgetCount'>,
): PiImageRequestBudget;
```

本插件在 `src/adapter.ts` 里**手工拼** `ResolvedPiAiProviderProfile`（走的是
「路由自带凭据与图片预算，不查宿主 profile」那条路），所以宿主那套
`?? 20` 的默认化**从不为我们执行**——和前两轮那对
`maxRequestImages` / `imageOffloadCountQuantum` 一模一样。少写就是
TS2741，而运行时表现是「Qoder 路由没有分摊张数约束，而宿主自己每条路由都有」。

取 `20` 而不是自创数值：`dsh-llm-pi-ai` 的 README.zh 写明它是**固定分摊张数**，
最终单图硬上限为
`min(3 × floor(maxRequestImageBytes / (4 × requestImageBudgetCount)), requestImageMaxBytes 或目录上限或 1 MiB)`。
我们那组值（`maxRequestImageBytes` 20 MiB、`requestImageMaxBytes` 1 MiB）代入
= `min(0.75 MiB, 1 MiB)` = **0.75 MiB**，与宿主默认逐字相同。**改动分摊数就是改动
画质预算**，没有实测的网关限制之前不该动它。

### P0-2 · `dsh-client-ui-slots` 根导出变成宿主 stub

0.3.0 给这个包换了导出形状（`exports["."]` 与 `exports["./client"]` 的 `types`
指向**同一份** `lib/types/client/index.d.ts`）：

- `lib/index.js`：只导出一个空的 `apply()`。文件头注释自己说明了原因——宿主侧
  （tsx 跑源码形态）解析包根时**不该**评估 `client/index.ts`，因为那里的样式表
  import 只有浏览器 bundle 能加载。
- `lib/client.js`：真正的实现，注册进 `window.__ModuleLoader__`，模块 id 就是
  包名本身。

于是「类型说 `SlotCore` 存在」与「运行时拿到空 stub」同时成立。这对**插件运行时
无害**——`src/client/index.tsx` 对 slots 只有 `import type {}`，构建产物
`lib/client.js` 里对外部包的引用只剩 `@deepseek-ai/dsh-client-modules` 与
`@deepseek-ai/dsh-client-ui-primitives`（`grep -o "@deepseek-ai/[^\"']*" lib/client.js`
可复核）。被打断的是**测试**：`tests/model-label-*.spec.tsx` 要拿真 `SlotCore`
声明槽位，才能验证「宿主给的座位基数」这件事。

修法不是手写一个假 `SlotCore`，而是**加载宿主真 bundle**（`tests/host-slots.ts`）：
用一个最小的 `window.__ModuleLoader__` 替身跑 `lib/client.js`，把 factory 的导出
取出来。理由与本轮所有其他修法同一条：**副本会跟着我们一起漂移**（「403 被判
AUTH」整整一个版本没被发现，就是因为测试里跑的是手抄的宿主实现）。bundle 里
若出现意外 `require`，替身当场抛错而不是静默兜住。

### P0-3 · peer 范围少了第五支

node-semver 的预发布元组规则（README 已写）：光把上界抬到 `<0.4.0-0` **不放行**
`0.3.0-rc.1`，因为 `0.3.0` 元组上没有任何带预发布标签的比较符。所以 12 个
`@deepseek-ai/dsh-*` 包在 `peerDependencies` 与 `devDependencies` 里的范围
**各补一支**（共 24 处声明），形态统一为：

```
>=0.1.7-rc.1 <0.2.0-0 || >=0.2.0-rc.1 <0.3.0-0 || >=0.2.1-rc.1 <0.3.0-0
  || >=0.2.2-rc.1 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0
```

`tests/dsh-line.spec.ts` 里 `0.3.0-rc.1` 从 `EXCLUDED_PRERELEASES` 移到
`ADMITTED_PRERELEASES`——**方向反过来即测试红**，这张表就是「下一次换线要做的事」。

---

## 三、P1：失败分类器换形（本插件最该盯的一处）

宿主 `dsh-llm-pi-ai` 里 `mapStopReason` 的 `case "error"` 分支（逐字取自装机 asar）：

```js
const text = message.errorMessage ?? "pi-ai stream error";
return { kind: "error", failure: {
  message: text,
  code: classifyPiAiError(text, failedResponse(text, response)?.status, message.rawStopReason),
  ...responseFacts(text, response)
} };
```

而 `failedResponse` 自己：

```js
function failedResponse(message, response) {
  if (response === void 0 || !(response.status >= 400)) return void 0;
  if (transportCode(message) !== void 0 && !new RegExp(`\\b${String(response.status)}\\b`).test(message)) return void 0;
  return response;
}
```

分类器本体（夹具逐字比对，旧 → 新）：

```diff
-function classifyPiAiError(message) {
-	const statusSource = LEADING_HTTP_STATUS.exec(message)?.[0] ?? message;
+function classifyPiAiError(message, status, rawStopReason) {
+	const statusSource = status === void 0 ? LEADING_HTTP_STATUS.exec(message)?.[0] ?? message : String(status);
 	if (/\b(?:401|403)\b/.test(statusSource)) return "AUTH";
 	if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE;
 	…429 → RATE_LIMIT、413/400 → INVALID_REQUEST、5\d\d → SERVER…
-	if (/\btime(?:d)?\s*out\b|timeout/i.test(message)) return "TIMEOUT";
-	if (/stream ended (?:before|without)\b/i.test(message)) return "TRANSPORT";
-	if (/\b(?:network|connection|socket|fetch)\b…/) return "TRANSPORT";
-	return "PI_AI_ERROR";
+	if (status === void 0 && /upstream.?sse.?stream.?failed/i.test(message)) return "TRANSPORT";
+	if (status === void 0 && rawStopReason === "MALFORMED_RESPONSE") return "SERVER";
+	if (status === void 0 && /returned an empty response/i.test(message)) return EMPTY_RESPONSE_CODE;
+	if (status === void 0 && /^Throttling error:/i.test(message)) return "RATE_LIMIT";
+	return transportCode(message) ?? "PI_AI_ERROR";
```

三点要紧的：

1. **`isQuotaExceededError` 与 `LEADING_HTTP_STATUS` 逐字未变**（本轮实测：
   两段文本 diff 为空）。所以「配额不能被第一道 401/403 截走」这套判据仍然成立。
2. **TIMEOUT / 两条 TRANSPORT 判据搬进 `transportCode`，文本逐字搬迁**，
   语义没动——本插件那几档超时/断流不会被重新分类。搬运的直接后果是**提取必须
   带上这一段**：少一段，`new Function` 当场 `ReferenceError`。这正是
   `scripts/extract-host-classifier.mjs` 按签名截取而不是手抄的理由。
   同一段里**新增**的是四条只在 `status === void 0` 时生效的分支：
   `upstream sse stream failed → TRANSPORT`、
   `rawStopReason === "MALFORMED_RESPONSE" → SERVER`、
   `returned an empty response → EMPTY_RESPONSE`、
   `^Throttling error: → RATE_LIMIT`。对本插件而言它们**通常**进不来：我们每条
   失败路径都回一个 ≥400 的响应，且文案里总带着 `(http <状态>)`，于是
   `failedResponse` 那道「传输类文案且状态数字不在文本里」的例外不成立，
   `status` 一般有值。写「通常」而不是「绝不」——`EMPTY_RESPONSE` 那条的枚举位
   仍留在夹具里，正是为了宿主下次改动时**先看到**（见 §六）。
3. **`status` 现在真的参与分类**：第一道 `/\b(?:401|403)\b/` 读的是
   `statusSource`，而有 `status` 时它就是 `String(status)`。于是
   **本插件 `ERROR_MAP` 里挑的那个 HTTP 状态，从「只给 pi-ai 看」变成了
   「决定宿主显示哪句话」。** 这是本轮新增的跨仓约束。

   `ERROR_MAP`（`src/shim.ts:403`）现状：`network/transient → 502`、
   `auth → 401`、`rate-limited → 429`、`quota-exhausted → 429`、
   `invalid-request/content-policy → 400`、`unknown → 500`。八档里有七档在
   `tests/shim.spec.ts` 按**两种读法**各断言一次（§五）；`network` 没单独列，
   因为它与 `transient` 同一状态（502）、同一 host code，路径完全重合。

   最容易被将来改坏的一条：配额的上游**本来就是 HTTP 403**。若哪天为了「贴合
   上游」把 `quota-exhausted` 的 status 改成 403，旧宿主照样读成 QUOTA
   （`isQuotaExceededError` 排在第二道，且 `status` 缺席），新宿主却在第一道就
   落 `AUTH` → 用户又看到「API 密钥无效」。这就是**1.0.0 之前那整个版本**的缺陷
   形状，只是换了入口。

### 3.1 提取脚本的两处必要改动

夹具要与装机宿主逐字相同，靠的是 `scripts/extract-host-classifier.mjs`。本轮它
自己被宿主改了两处：

- **精确签名 → 模式定位**。原来写死 `function classifyPiAiError(message)`，宿主
  加了两个形参后提取报「找不到 → 已改名？」，把一次真同步指错方向。现在按
  `function classifyPiAiError\([^):]*\) \{` 定位、按花括号配平截取。
- **模式里排除 `:`**。asar 里同一个包同时躺着构建版与 `src/*.ts` 源形副本
  （`message: string, status?: number`）。两份都算命中之后「取第一处」变成掷硬币，
  所以按**形态**分辨；脚本还会核对所有命中在归一化后是否同文，不一致就停下问人
  （本轮 `classifyPiAiError` 命中数被显式限制为 1：>1 直接报错，因为那意味着宿主
  内嵌了两代 pi-ai 桥）。

另外 `source.app` 的写法改了：原先能算出带**本机盘符**的
`<盘符>:/DeepSeek Harness/resources/app.asar`，也就是把「维护者的装在哪个盘」写进了
随仓库发布的证据文件。现在从「应用目录那一格」起截（`/^[^/]*Harness(\.app)?$/u`），
得到平台无关的 `DeepSeek Harness/resources/app.asar`，认不出来就只写 `app.asar`。

> **为什么护栏没拦住它**：`tests/privacy.spec.ts` 的盘符判据要 **≥3 段**路径，而
> `DeepSeek Harness` 里那个空格把首段变成了一段目录名，于是
> `<盘符>:/DeepSeek Harness/…` 整串逃过正则。这正是 `docs/PRIVACY.md` §4 说
> 「财务数值那一类只能靠人」的同一形状问题——**自动化挡不住带空格的机器路径**，
> 所以本轮把它写进文档，而不是改判据（放宽成 ≥2 段会误伤
> `~/.dsh/profiles/desktop` 这类正当写法）。

---

## 四、P1：pi-ai 1.3.0 → 1.9.0 对 usage 帧的影响

`parseChunkUsage` 的改动逐字很小（+245 字节，几乎全是注释与一个形参换行）：

```diff
-        reasoning: rawUsage.completion_tokens_details?.reasoning_tokens || 0,
+        reasoning: rawUsage.completion_tokens_details?.reasoning_tokens || rawUsage.reasoning_tokens || 0,
         …
     calculateCost(model, usage);
+    if (isOpenRouterModel(model)) { applyOpenRouterReportedCost(usage, rawUsage); }
```

**与本插件相关的部分没变**：`cacheReadTokens` 仍是
`prompt_tokens_details?.cached_tokens ?? prompt_cache_hit_tokens ?? cached_tokens ?? 0`，
`input` 仍是 `promptTokens − cacheRead − cacheWrite`。所以 issue #4 的修法
（把 `prompt_tokens_details.cached_tokens` 原样透传，**不要**加进
`prompt_tokens`）在 1.9.0 上照样成立——夹具里那条「双重计数会被宿主再减一次」的
反例守卫也照旧。

执行体需要三个惰性替身（`tests/host-piai.ts` 的 `hostParseChunkUsage`）：
`calculateCost` 只写 `cost`，`isOpenRouterModel` 恒 `false`（本插件走 Qoder 网关，
不是 OpenRouter 模型形状），`applyOpenRouterReportedCost` 因此永不进。连「永远不进」
的也要定义，因为 `isOpenRouterModel(model)` 是无条件调的——缺了它，用例红的原因是
「夹具没拼全」，不是「宿主读不懂我们的帧」。

顺带把 usage 执行体**收成一个**：原先 `tests/shim.spec.ts` 与
`tests/host-usage-parsing.spec.ts` 各有一份 loader，夹具里还留着一个没人用的
`calculateCost` 字段。两份 loader 就是两个可以各自漂移的地方。

### 4.1 开发树的 pi-ai 覆盖回到 1.9.0

`pnpm-workspace.yaml` 的 override 一度写 `1.10.0`（npm 上的最新）。**宿主跑的是
1.9.0**，而 `@deepseek-ai/dsh-llm-pi-ai@0.3.0-rc.1` 只声明 `^1.9.0`（两个都满足）。
主树跟宿主跑同一个副本，本轮那份逐字提取的 `parseChunkUsage` 才真的是「我们在测的
那份代码」；1.10.0 里它已经变了。

---

## 五、测试侧新增与验证

| 用例 | 钉住什么 |
|---|---|
| `宿主 0.3.0 起把 HTTP 状态一并交给分类器：本 shim 挑的状态不翻转任何一档` | 7 档失败 × 两种读法（旧宿主 `classifyPiAiError("429 " + text)`、新宿主机 `classifyPiAiError(text, resp.status)`）必须同一码 |
| `golden 分类器仍与装机宿主逐字一致（宿主升级即变红，提示重新提取）` | 夹具四段（含 `transportCode`）与本机宿主逐字比对；读不到 asar 时**跳过而不是红** |
| `SlotCore is not a constructor` → 12 例转绿 | 座位基数断言跑的是真宿主 bundle，不是手写替身 |
| usage 两读法（`host-usage-parsing.spec.ts` 5 例） | 1.9.0 原文仍读得出 `cacheRead`；双重计数仍是错的；缺字段仍回到修复前形状 |
| `每条路由都显式声明 auth: required —— 不靠宿主默认值`（§9.3） | 10 条注册全带 `auth`。写它之前先跑过一次：改代码前 10 个 `undefined` **当场红**，这才算证过缺陷存在 |
| `engines.dsh` 那组 4 例（`dsh-line.spec.ts`） | 1.2.0 改判：**与 peer 范围同一个字符串**、0.2.0-rc.1 起放行、**0.1.x 全线拒绝**（主动放弃）、上界仍咬住 0.4.x/1.0.x（`engines.dsh` 接管后唯一的上界来源）、声明形状是宿主读得懂的非空字符串、两套读法在实测宿主上一致 |

**变异检验**（证明新用例非空转）：把 `ERROR_MAP['quota-exhausted'].status` 从 `429`
临时改成 `403`（也就是「照搬上游状态码」那个诱人但错的做法），parity 用例立刻
`expected 'AUTH' to be 'QUOTA'`；改动已撤回。

---

## 六、明确排除的部分

- **`dsh.client.inject` 里的 `@deepseek-ai/dsh-client-ui-slots` 保留**。它现在
  注入的是宿主 stub，但本插件客户端**不在运行时 import 它**（§P0-2），注入只是
  给模块映射表占位。等真机确认客户端零告警后再考虑撤。
- **不改 `SANITIZE_BARE_STATUS` 的边界判据**。宿主新增的 `status` 通道让「正文里
  不留裸 401/403」这件事**多了一层意义**（旧宿主只看文本，新宿主机来自形参），
  但净化本身仍是必要的：传输类失败时 `failedResponse` 会因为「状态数字没出现在
  文本里」而返回 `undefined`，分类又落回文本。两条路都得干净。
- **不做 `EMPTY_RESPONSE` 适配**。它只在 `status === void 0` 时可能命中，而本
  插件每条失败路径都回一个 ≥400 的响应，`response` 由 pi-ai 带回来。留着夹具里
  的枚举位是为了下次宿主改动时**先看到**。
- **~~不碰 HTTP 路由的宿主准入层~~**：本条初版写的是「独立于本轮，另开 PR」，实际
  做在了同一版里（§九）。§九 当时判「`requestRejection` 已被宿主删除、`admit` 只是
  凭据提供方入口，所以都不是路由开关，只能显式写 `auth: 'required'` + 抬 `engines.dsh`
  下界」——**这两句都错**（见 §十）：`requestRejection` 在 0.1.7 → 0.2.2 全线可用且正是
  路由入口，`admit` 两线都有、形状一致。1.2.0 真的把接了：门在插件里。

---

## 七、复现方式（一次性调研，不进仓库）

本轮用的 asar 读法与前几轮同规（`json length = UInt32LE(12)`、header 在 offset 16、
payload base = `fileSize − max(offset+size)`）：

```bash
# 1) 宿主依赖线 + 0.3.0 有无升级指南
node .tmp-release/asar-030-summary.mjs "<装机路径>/resources/app.asar"

# 2) 取 failedResponse / classifyPiAiError 的调用点
node .tmp-release/asar-callsite.mjs "<装机路径>/resources/app.asar"

# 3) 夹具重提取（两份）+ 校验
DSH_ASAR="<装机路径>/resources/app.asar" node scripts/extract-host-classifier.mjs
DSH_ASAR="<装机路径>/resources/app.asar" node scripts/extract-host-classifier.mjs --check
```

`tests/host-piai.ts` 的自检在同一条命令里跑（`pnpm exec vitest run tests/shim.spec.ts`），
CI 上没有宿主，自检退化为跳过。

---

## 八、落地记录（2026-12-13，版本 1.1.0）

### 8.1 代码

- `src/adapter.ts`：`REQUEST_IMAGE_BUDGETS` 补 `requestImageBudgetCount: 20`，
  并把「为什么手工装配 profile 就必须自己写默认值」这段取舍续在注释里。
- `package.json`：删 `@deepseek-ai/dsh-client-ui-settings-plugins` 在
  `peerDependencies` / `devDependencies` 的两条声明，并从
  `dsh.client.inject` 里去掉这个包；12 个 `@deepseek-ai/dsh-*` 的 peer 与 dev
  范围各补第五支（共 24 处）。`@deepseek-ai/cordis`（`… <5.0.0`）与
  `@deepseek-ai/schemastery`（`… <4.0.0`）的既有范围**本来就覆盖**
  4.2.0 / 3.20.0，无需改动——这一点值得写下来，否则下次换线会误以为又要加一支。
- `tsdown.config.ts`：`CLIENT_EXTERNALS` 去掉 settings-plugins 一条。
- `src/client/index.tsx`：去掉那条 `import type {} from '@deepseek-ai/dsh-client-ui-settings-plugins/client'`
  残留（它曾用于给那两个已不再注册的槽做类型侧挂）。

### 8.2 夹具与测试

- `tests/fixtures/host-piai-classifier.json`：重提取（新增 `transportCode` 段，
  `source.dshVersion` = `0.3.0-rc.1`，asar sha 与提取日期刷新）。
- `tests/fixtures/host-usage-parsing.json`：重提取 1.9.0 原文，删掉没人用的
  `calculateCost` 字段。
- `tests/host-piai.ts`：`HostCode` 加 `EMPTY_RESPONSE`；执行体支持可选的
  `transportCode` 段；自检的锚点改为**取夹具自己的首行**（宿主只是加参数时不再
  假报「已改名」）；新增共享的 `hostParseChunkUsage`。
- `tests/host-slots.ts`（新）：用最小 `__ModuleLoader__` 替身加载真宿主 bundle。
- `tests/shim.spec.ts` / `tests/host-usage-parsing.spec.ts`：两份 usage loader
  合成一份；新增 §五 那条 parity 用例。
- `scripts/extract-host-classifier.mjs`：模式化定位、形态排除源形副本、多命中同文
  校验、平台无关的 `source.app`。
- 准入（§9.3）：`tests/web-status.spec.ts` 新增 `auth: 'required'` 注册断言
  （`CapturedEntry` 随之带 `auth?`），`tests/dsh-line.spec.ts` 新增 4 例 +
  `enginesDsh()` / `hostAdmitsEngines()` 两个读清单的辅助函数（后者**逐字对齐**
  `dsh-app-boot` 的 `semver(v, range, { includePrerelease: true })`，不是我们自己的近似）。

### 8.3 回归

`pnpm run check`（typecheck 双树 + **1540 通过 / 18 跳过** + build）全绿，
`pnpm install --frozen-lockfile` 通过，
`DSH_ASAR=… node scripts/extract-host-classifier.mjs --check` 与装机宿主一致。

### 8.4 真机 link 与检查清单

`~/.dsh/profiles/desktop/package.json` 重新加回两条（改动前的 profile 三件套已备份到
`.tmp-release/dsh-profile-backup/relink-2026-12-13/`，只在本机、不进仓库）：

```jsonc
"dependencies": { "dsh-connect-qoder-continued": "link:<仓库绝对路径>" },
"dsh": { "profile": { "bundles": [ …, "dsh-connect-qoder-continued", … ] } }
```

**profile 级 `cordis.patch.yml` 没有动**：卸载那一步并没有删掉
`- id: dsh-connect-qoder-continued` 那一段，用户的 PAT、区域开关与
`enabledModelKeys` 原样留着——这也印证了「配置与 bundle 生命周期是两件事」。
随后 `pnpm install`（该 profile 用 pnpm，锁文件是 `pnpm-lock.yaml`）。

启动 0.3.0-rc.1 桌面端后要看的四件事，按破坏顺序排：

1. **加载**：插件列表里本插件不再红。若红，先看 `requestImageBudgetCount` 那条
   是否真进了运行的 `lib/`（`link:` 装的是仓库里的构建产物，改过 `src/` 忘了
   `pnpm run build` 是这里最容易犯的错）。
2. **客户端半边**：侧边栏面板与模型行徽标能出现。P0-2 的形状变化只打测试，但
   `dsh.client.inject` 里那条 stub 注入值得看一眼控制台有无告警——若宿主因它报错，
   按 §六 第一条撤掉该注入。
3. **一次对话 + 一次失败**：正常回话后看缓存命中率（issue #4 的读数）非 0；再拿一条
   故意超配额/坏凭据的账号看宿主的提示语，**必须**是配额那句而不是「API 密钥无效」
   （§三 第 3 点那条新约束的真机面）。
4. **签到与积分瓦片**：`/plugins/dsh-connect-qoder-continued/…` 那 10 条路由在
   0.3.0 的 webServer 上仍通（宿主换了 web 层版本，路由前缀本身没动）。

**真机结果（2026-12-13，维护者在 0.3.0-rc.1 桌面端实测）**：上述四项全过，结论原话
是「没问题，插件可用」。`link:` 装的正是仓库里的 `lib/`，所以这一条同时覆盖了
「构建产物与源码一致」这个只有真机能证的点。

---

## 九、路由准入（dshmarket 安全说明的那一条）

> **⚠️ 本节的两条核心结论已被 §十 推翻**（1.2.0）：宿主执行 `auth` 从
> **0.2.3-alpha.1** 起而非 0.2.2-rc.2；`connection.requestRejection` 在 0.2.x 全线
> 可用。原文保留是为了记录「错在哪、为什么错」，现行做法看 §十。

注册表作者在 `a70dd66571` 里给本插件留的说明是：**注册了 webServer 路由且未接入
DSH 宿主准入层、亦未将 `engines.dsh` 限定为 `>=0.2.3`**。本节是实测结论与处理。

### 9.1 说明里建议的 API 在当前宿主上**已经不存在**

建议原文写的是 `connection.requestRejection` / `connection.admit`。装机 asar 的
`v0.2.2-rc.2/connection-page-peer` 指南把这一条逐字列在**移除清单**里：

> Connection 移除 BrowserAuth、`authorizeIndex`、`authenticatedUrl`、
> `requestRejection`、`ConnectionRequestRejection`、`peer(id)`、
> `createPeer.socketOwned`、`ConnectionAdmission` 与 `admitConnection`。
> ……使用 `admit` 替代 `requestRejection`。

`requestRejection` 早在 0.2.2-rc.2 就被删了，`admit` 则是 **Provider 侧**给
`connection.authentication` 注册凭据用的（第 5 条），不是插件给自家 HTTP 路由开门。
**照说明去接 `requestRejection` 只会接到一个 `undefined`。** 准入的现行入口是下面这个。

### 9.2 真正的准入层在哪：`webserver/authorize` + `auth` 策略

装机 asar 里两处原文：

```js
// @deepseek-ai/dsh-host-webserver/lib/index.js
authPolicy(auth, request) {
  return typeof auth === "function" ? auth(request) : auth ?? "required";
}
authorize(request, auth) {
  const policy = this.authPolicy(auth, request);
  if (policy === "deny") return { kind: "deny", status: 403 };
  const admission = this.ctx.bail(this, "webserver/authorize", request, policy)
    ?? (policy === "anonymous" ? { kind: "allow" } : { kind: "deny", status: 503 });
  if (admission.kind === "allow") {
    if (policy === "required" && admission.peer === void 0) return { kind: "deny", status: 503 };
    if (admission.peer?.signal.aborted) return { kind: "deny", status: 401 };
    …
```

```js
// @deepseek-ai/dsh-client-connection/lib/index.js
ctx.on("webserver/authorize", (request, policy) => {
  const facts = { ...request, url: request.url.href };
  if (!this.isTrustedRequest(facts)) return { kind: "deny", status: 403 };   // Host/Origin 来源围栏
  if (policy === "anonymous") return { kind: "allow" };
  const admission = this.authentication.authenticate(facts);                 // Cookie / Token 认证
  return "rejection" in admission ? { kind: "deny", status: admission.rejection } : …
});
```

三条结论：

1. **缺省即受保护**：`authPolicy` 的 `auth ?? "required"` 意味着不写 `auth` 的注册
   从 0.2.2-rc.2 起就落在 `required` 上——不是「公开」。本插件那 10 条路由一直没写
   `auth`，所以在 ≥0.2.2-rc.2 的宿主上**早已**走这条准入链（真机能读到积分即是证据）。
2. **但 `required` 在 <0.2.2-rc.2 的宿主上没有任何含义**：那批宿主的 webServer 没有
   `auth` 这个字段、也没有 `webserver/authorize` 这个 bail 钩子。说明里那句「未做
   权限校验」对**这批**宿主是成立的——这才是它真正指向的风险。
3. 准入由**宿主**统一做，插件不该自建第二套：我们原先在 handler 里手写的那层
   loopback / Origin 判定（见 `src/web-status.ts` 的写路由 403）与宿主的来源围栏
   重叠，但**不等价**——它只看 Origin，不做 Cookie/Token 认证。留着它是纵深，
   不是替代品。

### 9.3 处理：显式声明 + 抬高宿主下限

- **`src/web-status.ts` 的 `mount()` 显式写 `auth: 'required'`**。功能上是 no-op
  （默认本来就是它），写下来要的是两件事：意图进代码而不是留在注释里，以及
  `tests/web-status.spec.ts` 的注册断言从此能守住它——哪天宿主翻默认值、或有人新加
  一条忘了带策略的路由，测试先红。**没有**改成 `connection.admit`：那是 Provider
  注册凭据的入口（§9.1），不是路由开关。
- **`package.json` 新增 `engines.dsh: ">=0.2.2-rc.2 <0.3.0-0 || >=0.3.0-rc.1 <0.4.0-0"`**，
  即说明里的「限定宿主版本」那条补救。下界取 **0.2.2-rc.2** 而不是作者建议的
  `0.2.3`：`0.2.3` 是那条线第一个 **GA** 号，而 `0.2.2-rc.2/3/4/5` 都**已经有**准入层
  （§9.2）——把它们排除掉等于让整条 0.2.2 线（含本轮之前的实测基线 rc.5）的用户
  白装一版，换不来任何安全增量。上界**必须**写：宿主的兼容门禁在读到 `engines.dsh`
  时**只看它**（`v0.2.1-alpha.3/plugin-engines-dsh`："an own `engines.dsh` range decides
  alone and those peers are ignored"），peer 里那条 `<0.4.0-0` 从此不再兜底。
  逐元组分分支的理由与 peer 完全同源（预发布元组规则），`tests/dsh-line.spec.ts`
  里那四条新用例把「下界=准入生效版」「上界仍咬人」「两套读法一致」钉住。
- **代价要说清**：`engines.dsh` 生效后，0.1.7 / 0.2.0 / 0.2.1 线的宿主**不再被宿主
  门禁放行**，即便 peer 范围还写着它们。这是有意的——那批宿主上我们的路由是公开的，
  而它们也拿不到 0.2.2+ 的其它前提。真要支持它们得靠**宿主版本无关**的自建鉴权，
  那是另一件事，不在本轮。

### 9.4 注册表那条说明可以移除了

`a70dd66571` 的原文是「后续若接入 `connection.requestRejection` / `connection.admit`
**或限定宿主版本**，欢迎再提 PR 移除该提示」。走的是第二个条件（限定宿主版本），
外加把默认策略写成显式声明。提 PR 时建议顺带说明 §9.1——`requestRejection` 这个
API 名在现行宿主上已经不存在，留着会引导下一个插件作者去接一个 `undefined`。

---

## 十、市场复核之后的更正（1.2.0）

`awesome-dsh-plugin` 把我们那条移除披露的 PR（#22779）打了 `held: author`，理由是：
「`engines.dsh` 仍含 `>=0.2.2-rc.2 <0.3.0-0`，而 DSH 0.2.2 不会执行 `WebRoute.auth`」。
**这句是对的。** 复查之后，§九 的两条依据都站不住。

### 10.1 证据：逐版本读 npm 产物，而不是读指南目录名

`@deepseek-ai/dsh-host-webserver` 与 `@deepseek-ai/dsh-client-connection` 都是公开包
（各 53 个版本），且与宿主发布号**逐一对应**——`@deepseek-ai/dsh@X` 的 dependencies 把
每个 `dsh-*` 钉死在 `X`（实测 0.2.2-rc.5 / 0.2.3-alpha.1 / 0.3.0-rc.1 三档皆然）。
于是可以直接按宿主版本取产物，把字符串计数当证据：

| 宿主版本 | `authPolicy` | `webserver/authorize` | `requestRejection(` | `admit(` |
| --- | --- | --- | --- | --- |
| 0.1.7-rc.1 / rc.2 | 0 | 0 | 有 | 有 |
| 0.2.0-rc.1 / rc.2 | 0 | 0 | 有 | 有 |
| 0.2.1-rc.1 … rc.5 | 0 | 0 | 有 | 有 |
| 0.2.2-rc.1 … rc.5 | 0 | 0 | 有 | 有 |
| 0.2.3-alpha.1 … 4 | **3** | **1** | 0 | 有 |
| 0.3.0-alpha.1 / rc.1 | 3 | 1 | 0 | 有 |

0.2.2-rc.5 的 `dsh-host-webserver` 里，`register(route)` 全文就是：

```js
register(route) {
    const table = route.kind === "exact" ? this.exact : this.prefixes;
    if (table.has(route.path)) throw new Error(`webserver: duplicate ${route.kind} route "${route.path}"`);
    table.set(route.path, route);
    return () => { table.delete(route.path); };
}
```

包里 `authorize` / `policy` 出现 **0** 次；`required` 那 4 次全是 zod 的 `.required()`。
**结论：整条 0.2.x 上 `auth: 'required'` 不产生任何效果。** §9.2/§9.3 说它「缺省已是
required、所以路由本就在门后」，只在 ≥0.2.3-alpha.1 成立。

### 10.2 我是怎么错的（值得单独记）

指南目录叫 `upgrade-guide/v0.2.2-rc.2/connection-page-peer`，里面把 `requestRejection`
列进移除清单，并写「WebServer registrations now accept `auth` … defaulting to `required`」。
我把**目录名**当成了**生效版本**，于是推出「0.2.2-rc.2 起有准入层」，并据此选了 `engines.dsh`
的下界。但指南是按**变更**归档的，`v0.2.2-rc.2` 是这条变更被写下来的那一版，不代表
`dsh-host-webserver@0.2.2-rc.2` 的产物里就有它。

- **教训一：版本生效性只能由产物证明。** 一句「指南说 X 版起」要落成「下载 X 版 tarball，
  数 `authPolicy`」。
- **教训二：跨线 API 要按线列表，不要按「现行/已移除」二分。** `requestRejection` 在
  0.2.3-alpha.1 之后被移除，但在 0.1.7 → 0.2.2 全线可用且正是路由入口——我在 PR 正文里
  写「它已不是现行 API，所以无法接入」，等于把维护者给的合规路径判成了不可能。
- 顺带一条**生态实证**：`FelixRaySun/dsh-session-cleanup` 的移除披露 PR #22761（2026-12-13
  合并）走的正是「0.2.x 用 `requestRejection`、0.3.x 用 `admit`」，并附真机四行表
  （伪造 Origin → 403、`Sec-Fetch-Site: cross-site` → 403、未认证 → 401、浏览器内 → 200）。
  同批被加披露的 29 个条目里，**没有一个**靠把 `engines.dsh` 抬到 ≥0.2.3 过关。

### 10.3 1.2.0 的做法

- **门进插件**：`src/web-status.ts` 的 `admissionStatus()` 在每条路由的 handler 之前调
  `ctx.connection.admit(req)`。`admit` 是**两线唯一都有**且形状一致的那个
  （`{ peer }` / `{ rejection: 401|403|503 }`），所以我们不按版本分叉；描述也照实只写
  `admit`，不抄 #22761 的双 API 措辞。
- **两道 fail closed**：注册层 `ctx.inject(['webServer', 'connection'])`（没挂 connection
  的宿主一条路由都不注册）；请求层 `admit` 缺失或抛错答 503。
- **`auth: 'required'` 保留**，但降级为「≥0.2.3-alpha.1 的第二道门」，不再是主要依据。
- **`engines.dsh` 与 peer 同形**，下界 `0.2.0-rc.1`：门不再依赖宿主版本之后，下界就由
  「实测到哪一版」决定。**0.1.x 主动放弃**（没有真机），peer 里那条 0.1.7 分支一并删除。
  同形是必须的：`dsh plugin add` 走标准语义，两支写法会把 `0.2.2-rc.5` 判 false。
- 新增 `@deepseek-ai/dsh-client-connection` 的 peer / dev 与 workspace override（主树仍钉
  0.3.0-rc.1，与装机宿主同号）。

### 10.4 真机结果（2026-12-14）

宿主在验证当天又前进了一版：装机 `app.asar` 是 **`@deepseek-ai/dsh-desktop@0.3.0-rc.2`**
（381 个 `@deepseek-ai/dsh*` 全为 rc.2，cordis 4.2.0 / schemastery 3.20.0 未动，
asar sha256 前 8 位 `538cc0e2`）。rc.2 新增的唯一一条指南是
`v0.3.0-rc.2/cua-native-cleanup`，讲的是**从源码构建 DSH 时清理 CUA 旧产物**，与插件无关；
而 `admit` / `authPolicy` / `webserver/authorize` 在 rc.2 产物里的计数与 rc.1 完全一致，
所以 `engines.dsh` 不需要为它改动（同元组，`>=0.3.0-rc.1` 已覆盖）。

用 `link:` 把本仓库 1.2.0 挂进 `~/.dsh/profiles/desktop` 重启后跑四行表：

| 请求 | 结果 |
| --- | --- |
| 伪造 `Origin: https://evil.com` | **403** |
| `Sec-Fetch-Site: cross-site` | **403** |
| 裸请求（无 Cookie、无 Origin） | **401** |
| 浏览器内打开用量卡片 | **200**，对话正常 |

**但前三行不是我们的门答的**，这一点必须写下来：拒绝响应的 `Content-Type` 缺失、
正文是裸文本 `forbidden` / `unauthorized`，而 `src/web-status.ts` 的 `json()` 必定写
`application/json; charset=utf-8` + `{"error":"unauthorized"}`。也就是说请求在**宿主**的
准入链就被挡下，没走到 handler。

所以这次真机实际证明的是两件事：

1. ≥0.2.3-alpha.1 的宿主确实执行 `auth`（与 §10.1 的产物结论一致）；
2. 我们新加的那道门**不会误伤正常路径**——这是本次唯一可能伤到用户的地方（读路由
   以前不查身份，门一上就可能把面板挡成 401）。

而「0.2.x 上由插件这道门兜住」仍然只有单元用例背书（拒绝时不进 handler、缺 service
答 503、抛错答 503、注册层 fail closed）：手上没有 0.2.x 真机，那批宿主的产物里也
没有能执行 `auth` 的代码。这条局限要跟着这版一起说清楚，别让 Release 正文读成
「跨线实测通过」。

**顺带一个发现**：升级到 rc.2 时，桌面端把本插件从 profile 的 `dependencies` 与
`dsh.profile.bundles` 两处**一并摘掉**了（同批其它插件各自升了一位）。profile 级
`cordis.patch.yml` 里那段 `id: dsh-connect-qoder-continued` 仍在，PAT 与模型开关没丢
——再次印证「配置与 bundle 生命周期是两件事」。重新 link 即恢复。

/**
 * 宿主的 pi-ai 失败分类器：**直接执行 app.asar 里提取出来的原文**。
 *
 * 为什么不在这里再手抄一遍正则：手抄的副本与宿主漂移时，测试会一起漂过去，
 * 于是「测试通过」只证明副本自洽 —— 本仓库正是这么漏掉「403 被判 AUTH」整整
 * 一个版本的（对抗审核 §6 也指出：自称「逐字照抄」的副本无法被独立核实）。
 *
 * 现在断言的是**宿主真实代码的行为**：`tests/fixtures/host-piai-classifier.json`
 * 是从 `app.asar` 逐字提取的源码文本，本模块 `new Function` 执行它。宿主升级后
 * 重跑 `node scripts/extract-host-classifier.mjs` 即可（`--check` 只比对不写）；
 * 若宿主改了判据顺序（也就是本缺陷的成因），这些用例会立刻变红。
 *
 * 提取的是**四段**，不是两个函数：0.2.2-rc.2 起 `classifyPiAiError` 先取报文
 * 开头那个状态码（`const LEADING_HTTP_STATUS = /^[45]\d\d\b/`），漏了它
 * `new Function` 会当场 `ReferenceError`。0.3.0-rc.1 又把 TIMEOUT / TRANSPORT 两条
 * 判据从 `classifyPiAiError` 里搬进 `transportCode`（末尾变成
 * `transportCode(message) ?? "PI_AI_ERROR"`），少抽这一段同样是当场炸。
 * 这也是脚本按签名截取、而不是手抄的原因 —— 手抄已经漏过一次。
 *
 * 出处：装机宿主的 `app.asar`（mac：`DeepSeek Harness.app/Contents/Resources/`，
 * win：`DeepSeek Harness/resources/`，别处用 `DSH_ASAR` 指路），
 * `classifyPiAiError` 全 asar 仅一处构建形态（已核对；`isQuotaExceededError` 有两份，
 * 内容逐字相同）。宿主落在最后一个分支上的 code 是 `PI_AI_ERROR`。
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

interface HostFixture {
  source: { app: string, dshVersion: string, asarSha256: string, extractedAt: string }
  /** 0.2.2-rc.2 起分类器先取报文**开头**的状态码，`classifyPiAiError` 引用这个常量。 */
  leadingHttpStatus: string
  isQuotaExceededError: string
  classifyPiAiError: string
  /** 0.3.0-rc.1 起 `classifyPiAiError` 末尾委托的 TIMEOUT / TRANSPORT 判据。 */
  transportCode?: string
}

const fixturePath = fileURLToPath(new URL('./fixtures/host-piai-classifier.json', import.meta.url))

/** 宿主分类器的返回码。 */
export type HostCode =
  | 'AUTH'
  | 'QUOTA'
  | 'ACCOUNT_QUOTA'
  | 'RATE_LIMIT'
  | 'INVALID_REQUEST'
  | 'SERVER'
  | 'TIMEOUT'
  | 'TRANSPORT'
  /** 0.3.0-rc.1 新增：`status` 缺席且报文写着「returned an empty response」。 */
  | 'EMPTY_RESPONSE'
  | 'PI_AI_ERROR'

export const hostFixture: HostFixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as HostFixture

/**
 * 复核 golden 是否仍与**这台机器装着的宿主**一致。
 *
 * 对抗审核 §6 的最后一条：这些用例依赖 app.asar 的文本，而 app.asar 不在仓库里，
 * 谁都无法从仓库内部核实「副本 = 宿主」。所以自检直接去读装机的 asar，把两个函数
 * 的原文逐字比一遍。
 *
 * 返回结果而不是断言：宿主**没装**（CI / 非 macOS）与宿主**变了**是两件事，
 * 前者要跳过、后者才是问题。用 `undefined` 表示「无法核实（没装/读不到）」。
 */
export function verifyFixtureAgainstInstalledHost(): { ok: boolean, reason?: string } | undefined {
  let data: Buffer
  try {
    data = readFileSync(hostAsarPath)
  } catch {
    return undefined // 宿主不在这台机器上：无从核实，跳过而不是失败。
  }
  const raw = data.toString('latin1')
  // 三条判据都很朴素，但都是踩过坑的：
  //  1) **用原始签名定位**，不要在归一化后的文本里找 —— 源码里 `{` 后面是换行，
  //     把空白压成空格之后那串前缀在宿主里并不逐字存在。
  //  2) **取与 fixture 等长的窗口比较**，不能用 `includes(snippet)`：宿主里紧跟
  //     着别的代码，`includes` 会因为尾随文本永远比不中（第一版就是这么误报的）。
  //  3) 锚点取**夹具自己的首行**，不写死参数表：宿主在 0.3.0-rc.1 给
  //     `classifyPiAiError` 加了 `status` / `rawStopReason` 两个形参，写死
  //     `(message)` 的锚点会让这份自检在「宿主只是加了个参数」时报「已改名」，
  //     把一次真同步指错方向。夹具若真的过期，首行同样找不到 —— 信号不丢。
  // 函数的**正文里也含 `\s`** 这类转义（`\\b` / `\\s_-`），所以比较必须在
  // 「空白归一」之后做，否则换行/缩进差异会盖住真实差异。
  const collapse = (s: string): string => s.replace(/\s+/gu, ' ').trim()
  const anchorOf = (snippet: string): string => snippet.slice(0, snippet.indexOf('\n'))
  const targets: [string, string, string][] = [
    ['LEADING_HTTP_STATUS', `const LEADING_HTTP_STATUS = ${hostFixture.leadingHttpStatus}`, `const LEADING_HTTP_STATUS = ${hostFixture.leadingHttpStatus}`],
    ['isQuotaExceededError', anchorOf(hostFixture.isQuotaExceededError), hostFixture.isQuotaExceededError],
    ['classifyPiAiError', anchorOf(hostFixture.classifyPiAiError), hostFixture.classifyPiAiError],
  ]
  if (hostFixture.transportCode !== undefined) {
    targets.push(['transportCode', anchorOf(hostFixture.transportCode), hostFixture.transportCode])
  }
  for (const [name, signature, snippet] of targets) {
    const at = raw.indexOf(signature)
    if (at < 0) return { ok: false, reason: `装机宿主里找不到 ${name}（已改名或结构变了？）` }
    const want = collapse(snippet)
    const got = collapse(raw.slice(at, at + snippet.length + 200)).slice(0, want.length)
    if (got !== want) {
      let k = 0
      while (k < want.length && want[k] === got[k]) k++
      return {
        ok: false,
        reason: `${name} 第 ${k} 个字符起与装机宿主不一致：期望 ${JSON.stringify(want.slice(k, k + 48))}，实为 ${JSON.stringify(got.slice(k, k + 48))}`,
      }
    }
  }
  return { ok: true }
}

/**
 * 宿主 `classifyPiAiError` 的**可执行**版本。
 *
 * `QUOTA_EXCEEDED_CODE` 在宿主里有两个值（`QUOTA` 与独立的 `ACCOUNT_QUOTA`，
 * 前者是第三方 provider/API key 这一档，也就是本插件所在的档；两者在宿主渲染端
 * 都映射到同一句 `message.failure.quota`）。这里绑成 `QUOTA`。
 * `EMPTY_RESPONSE_CODE` 同理，宿主常量表里就一个值 `"EMPTY_RESPONSE"`（0.3.0-rc.1 起
 * 分类器会返回它）。
 *
 * 形参**保持可选**：宿主的调用点在 0.3.0 传 `status` / `rawStopReason`，但本仓库所有
 * 断言走的都是「pi-ai 只把错误塌成一句文本」那条路径，即 `status === undefined` —— 那正是
 * 分类器里 `status === void 0 ? LEADING_HTTP_STATUS.exec(message) : String(status)`
 * 的第一支，也是 0.2.2 的唯一一支。少传两个参数，行为逐字等于旧版。
 */
export const classifyPiAiError: (message: string, status?: number, rawStopReason?: string) => HostCode = (() => {
  const quotaCode = 'QUOTA'
  // `leadingHttpStatus` / `transportCode` 缺席时**不拼**那两段：0.1.7–0.2.2-rc.1 的
  // 夹具里没有它们，那时的 `classifyPiAiError` 也真的不引用。写成「缺席就填空」会让
  // `new Function` 拿到一句 `const LEADING_HTTP_STATUS = `，报的是语法错而不是「夹具该更新了」。
  const leading = hostFixture.leadingHttpStatus === undefined
    ? ''
    : `const LEADING_HTTP_STATUS = ${hostFixture.leadingHttpStatus}\n`
  const transport = hostFixture.transportCode === undefined ? '' : `${hostFixture.transportCode}\n`
  // eslint-disable-next-line no-new-func
  const factory = new Function(
    'QUOTA_EXCEEDED_CODE',
    'EMPTY_RESPONSE_CODE',
    `${leading}${hostFixture.isQuotaExceededError}\n${transport}${hostFixture.classifyPiAiError}\nreturn classifyPiAiError`,
  ) as (quota: string, empty: string) => (message: string, status?: number, rawStopReason?: string) => HostCode
  return factory(quotaCode, 'EMPTY_RESPONSE')
})()

/**
 * 宿主渲染层：这几种 code 会被**中立文案覆盖**提供方自己的消息
 * （`message.failure.auth` = 「API 密钥无效」、`message.failure.quota` = 「当前
 * 请求的额度已用尽」），其余 code 原样显示 message。判据取自 app.asar 渲染端
 * `code === "QUOTA" || code === "ACCOUNT_QUOTA"` … `code === "AUTH"` 那一段。
 */
export function hostRendersOwnCopy(code: HostCode): boolean {
  return code === 'AUTH' || code === 'QUOTA' || code === 'ACCOUNT_QUOTA'
}

/**
 * 这台机器上宿主 asar 的所在（用于「golden 是否与装机宿主一致」的自检）。
 *
 * 只读一次、且**允许缺失**：CI 或没装宿主的那台机器上读不到，自检退化为跳过，
 * 绝不能让测试因为「宿主没装」而红。默认写 macOS 的标准装机位；Windows 的装机目录
 * 随盘符变（本机就不在 C:），所以没有可写死的默认值 —— 用 `DSH_ASAR` 指过去，
 * 提取脚本 `scripts/extract-host-classifier.mjs` 认同一个变量。
 */
export const hostAsarPath = process.env.DSH_ASAR
  ?? '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'

// ==========================================================================
// 宿主的 usage 解析器：pi-ai `openai-completions.js` 里 `parseChunkUsage` 的原文
// （夹具 `tests/fixtures/host-usage-parsing.json`，提取规则同分类器）。
// ==========================================================================

interface HostUsageFixture {
  source: { app: string, module: string, dshVersion?: string, piAiVersion?: string, asarSha256?: string, extractedAt: string }
  parseChunkUsage: string
}

/** 宿主 `parseChunkUsage` 的输出里本仓库关心的那几个数。 */
export interface HostUsage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
  totalTokens: number
}

export const hostUsageFixture: HostUsageFixture = JSON.parse(
  readFileSync(fileURLToPath(new URL('./fixtures/host-usage-parsing.json', import.meta.url)), 'utf8'),
) as HostUsageFixture

/**
 * 执行宿主的 usage 解析器。
 *
 * 宿主这段会调三个协作者，都与本仓库的结论无关，一律以**惰性替身**顶上：
 *
 *   - `calculateCost`：只写 `cost` 字段，我们断言的是 `input` / `cacheRead`；
 *   - `isOpenRouterModel` / `applyOpenRouterReportedCost`：pi-ai 1.9.0（宿主
 *     0.3.0-rc.1 起内嵌）新加的 OpenRouter 计费通道。本插件走 Qoder 网关，模型
 *     形状不是 OpenRouter，那段永远不进，所以顶上 `false` 就是它的真值。
 *
 * 为什么连「永远不进」的也要定义：`new Function` 里未声明的标识符在**求值到**的
 * 那刻才 `ReferenceError`，而 `isOpenRouterModel(model)` 是无条件调的。缺了它，
 * 用例红的原因是「夹具没拼全」，不是「宿主读不懂我们的帧」—— 那是假警报。
 */
export function hostParseChunkUsage(rawUsage: Record<string, unknown>): HostUsage {
  const stubs = [
    'function calculateCost() {}',
    'function isOpenRouterModel() { return false }',
    'function applyOpenRouterReportedCost() {}',
  ].join('\n')
  // eslint-disable-next-line no-new-func
  const factory = new Function(
    `${stubs}\n${hostUsageFixture.parseChunkUsage}\nreturn parseChunkUsage;`,
  ) as () => (usage: Record<string, unknown>, model: unknown) => HostUsage
  return factory()(rawUsage, { cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })
}

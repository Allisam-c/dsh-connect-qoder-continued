#!/usr/bin/env node
/**
 * 从**装机的宿主** `app.asar` 逐字提取 pi-ai 失败分类器，重写 golden 夹取。
 *
 * ## 为什么这是一个脚本，而不是「照着抄一遍」
 *
 * `tests/fixtures/host-piai-classifier.json` 里的三段源码必须与装机宿主**逐字**
 * 相同 —— 否则 `tests/shim.spec.ts` 断言的就只是我们自己抄的副本，而副本会跟着
 * 我们一起漂移（本仓库为「403 被判 AUTH」这个假警报吃过的正是这一口）。
 *
 * 手抄已经漂移过一次：0.2.2-rc.2 把 `classifyPiAiError` 改成先取报文**开头**的
 * 状态码，并引入 `const LEADING_HTTP_STATUS = …`；手工补 fiducial 时只改了两个
 * 函数、漏了那个常量，于是 `new Function(...)` 在测试里直接
 * `ReferenceError: LEADING_HTTP_STATUS is not defined`。脚本按**签名**定位、按
 * **花括号配平**截取，漏一个依赖就会在自检里立刻暴露，而不是等到使用者报障。
 *
 * ## 用法
 *
 * ```bash
 * node scripts/extract-host-classifier.mjs            # 从默认安装路径提取
 * node scripts/extract-host-classifier.mjs --check    # 只比对，不写文件
 * node scripts/extract-host-classifier.mjs --asar /path/to/app.asar
 * DSH_ASAR="D:/DeepSeek Harness/resources/app.asar" node scripts/extract-host-classifier.mjs --check
 * ```
 *
 * 默认路径是 macOS 那套（`/Applications/…`）。Windows 的装机目录随盘符变，本机
 * 没有稳定的默认值可写（也不该把某个人的路径写进仓库），所以用 `--asar` 或
 * `DSH_ASAR` 指过去；`source.app` 只记相对形状，不含盘符。
 *
 * 写完请跑 `pnpm exec vitest run tests/shim.spec.ts` —— 里面的自检会把这份夹具
 * 再与装机 asar 比一遍。
 *
 * @module dsh-connect-qoder/scripts/extract-host-classifier
 */

import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const APP_ROOT_SEGMENT = /^[^/]*Harness(\.app)?$/u

/**
 * 写进夹具的相对路径，**不带本机绝对路径**。
 *
 * `tmp` 目录串、`/Users/<name>/…`、`<盘符>:\…` 这类前缀都会被 `tests/privacy.spec.ts`
 * 判死；而且夹具是随仓库发布的证据，读它的人要看到的是「哪个文件」，不是谁的机器。
 * 装机目录随平台/盘符变（macOS 在 `/Applications`，本机在别的盘），所以从**应用目录
 * 那一格**起截：`DeepSeek Harness.app/Contents/Resources/app.asar`（mac）与
 * `DeepSeek Harness/resources/app.asar`（win）都是平台无关的形状，认不出来就写
 * `app.asar`，绝不把本机路径带进仓库。
 */
function appLabel(asarPath) {
  const segments = asarPath.replace(/\\/gu, '/').split('/')
  const at = segments.findLastIndex(s => APP_ROOT_SEGMENT.test(s))
  return at < 0 ? 'app.asar' : segments.slice(at).join('/')
}

const DEFAULT_ASAR = process.env.DSH_ASAR ?? '/Applications/DeepSeek Harness.app/Contents/Resources/app.asar'

/**
 * 要提取的四段，按出现顺序排列。
 *
 * `pattern` 定位**构建产物**里的那一段，不写死参数表：宿主在 0.3.0-rc.1 把
 * `classifyPiAiError(message)` 改成 `classifyPiAiError(message, status, rawStopReason)`，
 * 判据本体仍是同一个函数，而写死整串参数的签名会让提取在每次改参数表时假死一次
 * （「找不到 → 已改名？」——那种猜法本轮已经付过一次学费）。
 *
 * 参数表里**排除 `:`** 是有意的：asar 里同时躺着 `src/*.ts` 源形副本，它的签名带类型
 * 标注（`message: string, status?: number`），与构建出的 JS 只差形状。两份都算命中会
 * 把「第一处」变成掷硬币，所以按形态分辨，而不是靠运气排序。
 */
const TARGETS = [
  {
    key: 'leadingHttpStatus',
    pattern: 'const LEADING_HTTP_STATUS = [^\\n;]*;',
    kind: 'declaration',
  },
  {
    key: 'isQuotaExceededError',
    pattern: 'function isQuotaExceededError\\([^):]*\\) \\{',
    kind: 'function',
  },
  {
    key: 'classifyPiAiError',
    pattern: 'function classifyPiAiError\\([^):]*\\) \\{',
    kind: 'function',
  },
  // 0.3.0-rc.1 起 `classifyPiAiError` 的末尾不再是硬编码的 TIMEOUT / TRANSPORT，
  // 而是 `transportCode(message) ?? "PI_AI_ERROR"`：TIMEOUT 与两条 TRANSPORT 判据
  // 逐字搬进了这个 helper（比对见 docs/DSH-0.3.0-RC1-FOLLOWUP.md）。
  // 少抽这一段，`new Function` 会当场 ReferenceError —— 这正是要「按签名截取」
  // 而不是手抄的理由：漏依赖是**响**的，不是静默的。
  {
    key: 'transportCode',
    pattern: 'function transportCode\\([^):]*\\) \\{',
    kind: 'function',
  },
]

/** 与 `tests/host-piai.ts` 的自检用同一套归一化，避免「换行不同就算不一致」。 */
function collapse(text) {
  return text.replace(/\s+/gu, ' ').trim()
}

/**
 * 从 `signature` 起按花括号配平截出一整个函数。
 *
 * 不用「截到下一个 `\n}`」：函数体里本来就有顶格的 `}`（模板串、嵌套块都有），
 * 而且宿主被打包后缩进不统一。配平是唯一稳定的判据。
 */
function functionAt(raw, start) {
  const open = raw.indexOf('{', start)
  if (open < 0) throw new Error('signature 之后没有 `{`：宿主结构变了')
  let depth = 0
  for (let i = open; i < raw.length; i += 1) {
    const char = raw[i]
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) return raw.slice(start, i + 1)
    }
  }
  throw new Error('花括号没有配平：文件被截断了？')
}

/** 从 `signature` 起截到该行行尾（`;` 之后），用于顶层常量。 */
function declarationAt(raw, start) {
  const semi = raw.indexOf(';', start)
  if (semi < 0) throw new Error('常量声明没有以 `;` 结束：宿主结构变了')
  return raw.slice(start, semi + 1)
}

/**
 * 常量只存**初始化部分**，不存 `const NAME = ` 前缀。
 *
 * 理由很实际：`tests/host-piai.ts` 要用同一个字符串拼出可执行源码，前缀在那边
 * 是跟着 `const ${name} = ` 一起拼的。存整行会让「同一段东西」有两个形状，
 * 而形状不一致正是上面说的漏提漂移 —— 这里只留一个形状。
 */
function initializerOf(declaration) {
  const at = declaration.indexOf('=')
  if (at < 0) throw new Error('常量声明里没有 `=`：宿主结构变了')
  return declaration.slice(at + 1).trim()
}

/**
 * 定位并截取一段，且**核对所有命中是否同文**。
 *
 * asar 里同一份判据往往不止一处：`dsh-llm` 另有一份外观相近的
 * `isQuotaExceededError`，而每个包都把 `src/*.ts` 源形一起打进产物（形状不同、
 * 语义相同）。取第一个命中即可，但「有几处」必须记录下来、且各处必须归一后相同
 * —— 若哪天 `classifyPiAiError` 出现**语义**分叉（宿主内嵌两代 `dsh-llm-pi-ai`），
 * 取哪一份就不再是无所谓的决定，脚本要当场停下问人。
 */
function locate(raw, target) {
  const pattern = new RegExp(target.pattern, 'gu')
  const positions = [...raw.matchAll(pattern)].map(m => m.index)
  if (positions.length === 0) {
    throw new Error(`装机宿主里找不到 ${target.key}（已改名？宿主升级后需要更新签名）`)
  }
  const first = positions[0]
  const body = target.kind === 'function' ? functionAt(raw, first) : initializerOf(declarationAt(raw, first))
  if (positions.length > 1) {
    // 「第一处」只有在各处**同文**时才是无所谓的决定。dsh-llm 里就另有两份
    // `isQuotaExceededError`（打包版与源形版，只差缩进/换行），所以比的是归一化后
    // 的文本；真出现语义分叉时停下问人，而不是悄悄取第一个。
    for (const at of positions.slice(1)) {
      const other = target.kind === 'function' ? functionAt(raw, at) : initializerOf(declarationAt(raw, at))
      if (collapse(other) !== collapse(body)) {
        throw new Error(`${target.key} 的多处命中内容不一致：取哪一份需要人工判断`)
      }
    }
  }
  return { body, occurrences: positions.length }
}

/** dsh 版本读不到就不写死：夹具里的 `source.dshVersion` 只作溯源提示。 */
function dshVersion(raw) {
  // 打包后的 asar 里 `@deepseek-ai/dsh` 的 package.json 是纯文本 json 片段。
  const match = /"name"\s*:\s*"@deepseek-ai\/dsh"[\s\S]{0,400}?"version"\s*:\s*"([^"]+)"/u.exec(raw)
  return match?.[1]
}

function main(argv) {
  const check = argv.includes('--check')
  const asarFlag = argv.indexOf('--asar')
  const asarPath = asarFlag >= 0 ? argv[asarFlag + 1] : DEFAULT_ASAR
  if (asarPath === undefined) throw new Error('--asar 后面要跟一个路径')

  const bytes = readFileSync(asarPath)
  // latin1 是**逐字节无损**的：asar 是二进制容器，用 utf8 解码会把非 UTF-8 的
  // 字节替换成 U+FFFD，于是「逐字比对」这条前提本身就不成立了。
  const raw = bytes.toString('latin1')

  const fixturePath = fileURLToPath(new URL('../tests/fixtures/host-piai-classifier.json', import.meta.url))
  const existing = JSON.parse(readFileSync(fixturePath, 'utf8'))

  const extracted = {}
  for (const target of TARGETS) {
    const { body, occurrences } = locate(raw, target)
    extracted[target.key] = body
    const label = target.key === 'leadingHttpStatus' ? 'LEADING_HTTP_STATUS' : target.key
    console.error(`${label}: 命中 ${occurrences} 处，取第一处（${body.length} 字节）`)
    if (target.key === 'classifyPiAiError' && occurrences > 1) {
      throw new Error('classifyPiAiError 出现多份：宿主内嵌了两代 dsh-llm-pi-ai，取哪一份不再是无所谓的决定')
    }
  }

  const next = {
    _comment: existing._comment,
    // 夹具里必须写着「怎么重新提取」。`tests/host-piai.ts` 的文件头原先写
    // 「提取脚本见 source 字段」，而 `source` 里从来没有那个字段 —— 那是本仓库
    // 明令禁止的悬空引用（`RELEASE_EXISTING` 那次就是这么来的）。所以把命令本身
    // 落进夹具：谁读到这份文件，都能在下一次宿主升级时重跑它。
    _refresh: 'node scripts/extract-host-classifier.mjs（--check 只比对不写；非默认装机路径用 --asar 或 DSH_ASAR）',
    source: {
      app: appLabel(asarPath),
      dshVersion: dshVersion(raw) ?? existing.source.dshVersion,
      asarSha256: createHash('sha256').update(bytes).digest('hex'),
      // **本地日期，不是 UTC。** 这里原本是 `toISOString().slice(0, 10)`，在
      // UTC+8 上任何一次 00:00–08:00 之间的提取都会写进**前一天** —— 0.2.2-rc.3
      // 那一轮就撞上了：11-14 凌晨跑的提取把 `extractedAt` 记成 `2026-11-13`。
      // 这个字段只作溯源提示，不影响任何断言，所以错一天不会红；正因为它不会红，
      // 只能靠这里写对它。用 `toLocaleDateString('sv-SE')`（ISO 形状的本地日期）。
      extractedAt: new Date().toLocaleDateString('sv-SE'),
    },
    quotaCodeConstant: existing.quotaCodeConstant,
    isQuotaExceededError: extracted.isQuotaExceededError,
    classifyPiAiError: extracted.classifyPiAiError,
    transportCode: extracted.transportCode,
    leadingHttpStatus: extracted.leadingHttpStatus,
  }

  // `--check`：只回答「夹具与装机宿主是否一致」，CI 与非 macOS 上用它替代手抄。
  if (check) {
    const same = ['isQuotaExceededError', 'classifyPiAiError', 'transportCode', 'leadingHttpStatus']
      .every(key => collapse(existing[key] ?? '') === collapse(next[key]))
    if (!same) {
      console.error('夹具与装机宿主不一致 —— 跑一次不带 --check 的提取。')
      process.exitCode = 1
      return
    }
    console.error('夹具与装机宿主一致。')
    return
  }

  writeFileSync(fixturePath, `${JSON.stringify(next, null, 2)}\n`)
  // 只打**仓库相对**路径，不打 `fixturePath`：后者含本机主目录
  // （`/Users/<name>/…`），而这段输出会被贴进 issue / 聊天记录里排查问题。
  // 它不会进仓库（`scripts/` 不在 `files` 清单里），所以这是洁癖不是泄漏 ——
  // 但贴日志是这类脚本最常见的用法，默认安全比事后删干净便宜。
  console.error('已写入 tests/fixtures/host-piai-classifier.json')
}

main(process.argv.slice(2))

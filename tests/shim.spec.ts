import { afterEach, describe, expect, it } from 'vitest'
import { classifyPiAiError, hostParseChunkUsage, hostRendersOwnCopy, verifyFixtureAgainstInstalledHost } from './host-piai.ts'
import { createQoderShim, hostFailureMessage, hostFailureMessageOf, hostMessageText, retryAfterNote, type QoderShim, type QoderShimOptions, type QoderServingAccount } from '../src/shim.ts'
import { failoverNoticeText } from '../src/failover-notice.ts'
import { QoderUpstreamError, classifyFailure, type QoderUpstreamClient, type UpstreamErrorKind } from '../src/upstream.ts'

const shims: QoderShim[] = []

type Delta = { role: string; content: string; reasoningContent: string; toolCalls: unknown[] | undefined; inputTokens: number; outputTokens: number; cachedTokens?: number | undefined }

interface ChatCall {
  credential: string
  modelKey: string
  tools?: unknown[] | undefined
  signal?: AbortSignal | undefined
  isReasoning?: boolean | undefined
  reasoningEffort?: string | undefined
  sessionId?: string | undefined
}

function delta(text: string): Delta {
  return { role: 'assistant', content: text, reasoningContent: '', toolCalls: undefined, inputTokens: 5, outputTokens: 2 }
}

/** A stub upstream that fails selected PATs with the given kind and answers the rest. */
function stubUpstream(failures: Record<string, UpstreamErrorKind>, calls: ChatCall[] = []): QoderUpstreamClient {
  return {
    chatStream: async (credential: string, modelKey: string, _messages: Array<Record<string, unknown>>, options: {
      tools?: unknown[]
      isReasoning?: boolean
      reasoningEffort?: string
      isVl?: boolean
      signal?: AbortSignal
      onDelta: (d: Delta) => void
      userType?: string
      sessionId?: string
    }) => {
      calls.push({
        credential, modelKey, tools: options.tools, signal: options.signal,
        isReasoning: options.isReasoning, reasoningEffort: options.reasoningEffort,
        sessionId: options.sessionId,
      })
      const kind = failures[credential]
      if (kind !== undefined) {
        const status = kind === 'rate-limited' ? 429 : kind === 'auth' ? 401 : 502
        throw new QoderUpstreamError(kind, `${status} upstream`, status)
      }
      options.onDelta(delta('Hello'))
    },
  } as unknown as QoderUpstreamClient
}

function startShim(overrides: Partial<QoderShimOptions> = {}): Promise<QoderShim> {
  const shim = createQoderShim({
    upstream: stubUpstream({}),
    credential: () => 'pt-stub',
    modelKeyOf: (name: string) => (name === 'dmodel' ? 'dmodel' : undefined),
    supportsImagesOf: () => false,
    logger: () => {},
    failoverGapMs: 0,
    ...overrides,
  })
  shims.push(shim)
  return shim.ready.then(() => shim)
}

function chat(shim: QoderShim, body: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Response> {
  return fetch(`${shim.baseUrl}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shim.secret}`, ...headers },
    body: JSON.stringify({ model: 'dmodel', messages: [{ role: 'user', content: 'hi' }], ...body }),
  })
}

function parseSse(text: string): Array<Record<string, unknown>> {
  return text.split('\n')
    .filter(line => line.startsWith('data: ') && !line.includes('[DONE]'))
    .map(line => JSON.parse(line.slice(6)) as Record<string, unknown>)
}

afterEach(async () => {
  while (shims.length > 0) {
    const shim = shims.pop()!
    await shim.close()
  }
})

describe('Qoder shim security model', () => {
  it('rejects requests without the shared secret', async () => {
    const shim = await startShim()
    const resp = await fetch(`${shim.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong' },
      body: JSON.stringify({ model: 'dmodel', messages: [{ role: 'user', content: 'hi' }] }),
    })
    expect(resp.status).toBe(401)
    const data = (await resp.json()) as { error: { code: string } }
    expect(data.error.code).toBe('invalid_api_key')
  })

  it('rejects wrong-origin hosts before auth', async () => {
    const shim = await startShim()
    const resp = await fetch(shim.baseUrl.replace('127.0.0.1', 'localhost'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shim.secret}` },
      body: JSON.stringify({ model: 'dmodel', messages: [{ role: 'user', content: 'hi' }] }),
    })
    // Host header must be 127.0.0.1:<port>; localhost is rejected.
    expect(resp.status).toBe(403)
    const data = (await resp.json()) as { error: { code: string } }
    expect(data.error.code).toBe('host_not_allowed')
  })

  it('rejects a browser Origin that is not loopback', async () => {
    const shim = await startShim()
    const resp = await chat(shim, {}, { Origin: 'https://evil.example.com' })
    expect(resp.status).toBe(403)
    const data = (await resp.json()) as { error: { code: string } }
    expect(data.error.code).toBe('origin_not_allowed')
  })

  it('accepts a loopback browser Origin', async () => {
    const shim = await startShim()
    const resp = await chat(shim, {}, { Origin: 'http://127.0.0.1:19387' })
    expect(resp.status).toBe(200)
  })

  it('rejects bodies over the size cap', async () => {
    const shim = await startShim({ requestBodyLimit: 1024 })
    const resp = await fetch(`${shim.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shim.secret}` },
      body: JSON.stringify({ model: 'dmodel', messages: [{ role: 'user', content: 'x'.repeat(4096) }] }),
    })
    expect(resp.status).toBe(413)
    const data = (await resp.json()) as { error: { code: string; message: string } }
    expect(data.error.message).toBe('request body too large')
  })

  it('rejects non-JSON content types', async () => {
    const shim = await startShim()
    const resp = await fetch(`${shim.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain', Authorization: `Bearer ${shim.secret}` },
      body: 'hi',
    })
    expect(resp.status).toBe(415)
  })

  it('answers /healthz for an authorized caller', async () => {
    const shim = await startShim()
    const ok = await fetch(`${shim.baseUrl}/healthz`, { headers: { Authorization: `Bearer ${shim.secret}` } })
    expect(ok.status).toBe(200)
    expect(((await ok.json()) as { ok: boolean }).ok).toBe(true)
    const denied = await fetch(`${shim.baseUrl}/healthz`)
    expect(denied.status).toBe(401)
  })
})

describe('Qoder shim chat translation', () => {
  it('streams OpenAI-shaped SSE chunks and a final chunk', async () => {
    const shim = await startShim()
    const resp = await chat(shim, { stream: true })
    expect(resp.status).toBe(200)
    expect(resp.headers.get('content-type')).toContain('text/event-stream')
    const text = await resp.text()
    const lines = text.split('\n').filter(line => line.startsWith('data: '))
    const chunks = parseSse(text) as Array<{ choices?: Array<{ delta?: Record<string, unknown>; finish_reason?: string | null }>; usage?: Record<string, unknown> }>
    expect(chunks.length).toBe(2)
    // content chunk
    expect(chunks[0]!.choices?.[0]?.delta?.content).toBe('Hello')
    // done chunk
    expect(chunks[1]!.choices?.[0]?.finish_reason).toBe('stop')
    expect(chunks[1]!.usage?.prompt_tokens).toBe(5)
    expect(chunks[1]!.usage?.completion_tokens).toBe(2)
    // 上游没报缓存命中时，**不写** `prompt_tokens_details`（不是写 0）：
    // 「没报」与「命中 0 个」在宿主那里含义不同（issue #4）。
    expect(chunks[1]!.usage?.prompt_tokens_details).toBeUndefined()
    // [DONE]
    expect(lines.at(-1)).toBe('data: [DONE]')
  })

  /**
   * 缓存命中数要一路透传到宿主读的那一帧（issue #4）。
   *
   * 断言的落点是**最终 `done` 帧的 `usage.prompt_tokens_details.cached_tokens`**
   * ——宿主 `parseChunkUsage` 只读这一处。这里刻意检查「原样、不相加」：
   * 上游实测 `cached_tokens` 是 `prompt_tokens` 的子集（2032 / 2038），宿主自己
   * 会做 `input = prompt_tokens - cacheRead`，我们若在这之前加过一次就会重复计数。
   */
  it('forwards cached_tokens to the host without folding it into prompt_tokens', async () => {
    const upstream = {
      chatStream: async (_c: string, _m: string, _msgs: unknown[], options: { onDelta: (d: Delta) => void }) => {
        options.onDelta({ ...delta('Hello'), inputTokens: 2038, outputTokens: 38, cachedTokens: 2032 })
      },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({ upstream })
    const text = await (await chat(shim, {})).text()
    const chunks = parseSse(text) as Array<{ usage?: Record<string, unknown> }>
    const usage = chunks.at(-1)!.usage as {
      prompt_tokens: number
      completion_tokens: number
      total_tokens: number
      prompt_tokens_details?: { cached_tokens?: number }
    }
    expect(usage.prompt_tokens_details?.cached_tokens).toBe(2032)
    // **关键的「别双重计数」**：prompt_tokens 与 total_tokens 仍按上游给的原样，
    // 缓存命中数没有加进任何一个。
    expect(usage.prompt_tokens).toBe(2038)
    expect(usage.total_tokens).toBe(2038 + 38)
  })

  /**
   * 端到端的最后一步：**把这一帧真的交给宿主的解析器**，看它读成什么。
   *
   * 前面那条只证明「我们写进了帧里」。可 issue #4 的症状是「宿主显示 0%」，
   * 而写对位置与宿主读对位置是两件事 —— 只断言前者，等于假设宿主一定会读。
   * 所以这里把宿主 `parseChunkUsage` 的原文（从 app.asar 提取，执行体见
   * `tests/host-piai.ts` 的 `hostParseChunkUsage`）拿来跑一遍。
   *
   * 这是本仓库付过一次学费的教训：手抄宿主实现做断言，两份一起漂移，测试
   * 全绿而线上照坏。
   */
  it('the frame it writes is read back by the HOST parser as a non-zero cache read', async () => {
    const upstream = {
      chatStream: async (_c: string, _m: string, _msgs: unknown[], options: { onDelta: (d: Delta) => void }) => {
        options.onDelta({ ...delta('Hello'), inputTokens: 2038, outputTokens: 38, cachedTokens: 2032 })
      },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({ upstream })
    const text = await (await chat(shim, {})).text()
    const chunks = parseSse(text) as Array<{ usage?: Record<string, unknown> }>
    const raw = chunks.at(-1)!.usage!
    const parsed = hostParseChunkUsage(raw)
    expect(parsed.cacheRead).toBe(2032)
    expect(parsed.input).toBe(2038 - 2032)
  })

  it('forwards a reported zero, because "no hits" is a real answer', async () => {
    // 冷启动那一轮上游报的就是 `cached_tokens: 0`（实测）。它必须透传成 0，
    // 而不是被「假值」判断吞掉、变成「上游没报」。
    const upstream = {
      chatStream: async (_c: string, _m: string, _msgs: unknown[], options: { onDelta: (d: Delta) => void }) => {
        options.onDelta({ ...delta('Hello'), cachedTokens: 0 })
      },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({ upstream })
    const text = await (await chat(shim, {})).text()
    const chunks = parseSse(text) as Array<{ usage?: { prompt_tokens_details?: { cached_tokens?: number } } }>
    expect(chunks.at(-1)!.usage?.prompt_tokens_details?.cached_tokens).toBe(0)
  })

  it('answers pre-first-byte failures with a NON-200 JSON error, not an SSE frame', async () => {
    // pi-ai 对 200 流里的 error 字段完全失明（塌缩成 "Provider finish_reason:
    // error"）；只有非 2xx 响应体能把真实 code 送进宿主分类器。
    const shim = await startShim({ upstream: stubUpstream({ 'pt-stub': 'rate-limited' }) })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(429)
    expect(resp.headers.get('content-type')).toContain('application/json')
    const data = (await resp.json()) as { error: { code: string; message: string } }
    // rate-limited 翻成 quota_exceeded：宿主因此原地不重试（冷却是小时级）。
    expect(data.error.code).toBe('quota_exceeded')
    expect(data.error.message).toContain('rate-limited')
    expect(data.error.message).toContain('429 upstream')
  })

  // ==========================================================================
  // 2026-12：排队不能沿用「真限流」的那套 code 翻译
  //
  // 背景：`rate-limited` 这个 kind 被翻译成 **`quota_exceeded`**，因为上游真 429 的
  // 冷却常常以小时计，宿主若原地重试会把整个重试预算烧在一个不可能在退避窗口内
  // 恢复的端点上。这条翻译是对的（既有契约，见上面那条用例）。
  //
  // 但 2026-12 把**排队**也归进了 `rate-limited`（排队 = 上游暂时不接、稍后放行），
  // 于是排队**继承**了那个翻译 —— 而 `quota_exceeded` 恰好撞上宿主 QUOTA 分支的
  // 正则：
  //
  //   /\b(?:quota|usage[\s_-]+limit)[\s_-]+(?:exceeded|exhausted|reached)\b/i
  //
  // ⇒ 宿主判 **QUOTA** ⇒ 渲染层用中立文案 **`当前请求的额度已用尽`** 覆盖掉提供方
  // 的消息 —— 用户看到的是「额度用尽」，而真相是「排队，等 30 秒」。
  //
  // **两者的处置完全相反**：真限流不该原地重试（等不回来），排队**应该**原地重试
  // （上游说了等 30 秒）。所以它们必须用**不同的 code**。
  //
  // 改法：排队单独一档，code 用 `rate_limit_exceeded`（宿主正则 `/\b429\b/` 与
  // `/rate.?limit/i` 都命中它 ⇒ RATE_LIMIT ⇒ 原地重试）；真限流继续用
  // `quota_exceeded`（那条翻译不动 —— 它防的是「烧光重试预算」）。
  // ==========================================================================
  describe('排队与真限流用不同的 code（2026-12）', () => {
    /** 造一个「排队」的上游：isQueued:true + serviceAvailable:false + 30 秒。 */
    function queuedUpstream(): QoderUpstreamClient {
      return {
        chatStream: async () => {
          throw new QoderUpstreamError(
            'rate-limited',
            '上游信封错误: HTTP 403 {"code":"403","message":"{\\"code\\":\\"10605\\",…}"}',
            403, '10605', 30_000,
            { isQueued: true, queueCount: 0, queueType: 'p2', retryAfterSeconds: 30, serviceAvailable: false },
          )
        },
      } as unknown as QoderUpstreamClient
    }

    it('排队的 code 是 rate_limit_exceeded（宿主判 RATE_LIMIT → 原地重试）', async () => {
      const shim = await startShim({ upstream: queuedUpstream(), queueWaitMaxMs: 0 })
      const resp = await chat(shim, {})
      const data = (await resp.json()) as { error: { code: string; message: string } }
      expect(data.error.code).toBe('rate_limit_exceeded')
      // **不能**是 quota_exceeded：那个词会被宿主判成 QUOTA，然后显示
      // 「当前请求的额度已用尽」—— 与「排队」完全不是一回事。
      expect(data.error.code).not.toBe('quota_exceeded')
    })

    // ==========================================================================
    // 2026-12 补测：**宿主是从整条响应体里读到 code 的**，不是只看文案
    //
    // 上面那条断言只钉住了插件返回的 code。但用户看到的「额度已用尽」还差一层：
    //
    //   插件 429 + body {"error":{"message":"…","code":"quota_exceeded"}}
    //     → openai SDK 的 APIError.makeMessage：message = `429 <文案>`
    //     → pi-ai 的 formatProviderError：发现 message 不含 body 全文
    //       ⇒ 返回 **`429: <完整 body JSON>`**（body 里有 code！）
    //     → 宿主的 classifyPiAiError 对**这条**跑 isQuotaExceededError
    //       ⇒ body 里的 "quota_exceeded" 命中 /\bquota[_-]exceeded\b/ ⇒ **QUOTA**
    //       ⇒ 渲染层用中立文案「当前请求的额度已用尽」覆盖掉提供方消息
    //
    // 所以**光改文案不够** —— code 会经由响应体绕回分类器。下面这条把整条链路
    // 复刻一遍（SDK 的 makeMessage + pi-ai 的 formatProviderError + 宿主分类器），
    // 钉住「排队 ⇒ RATE_LIMIT」。
    // ==========================================================================
    it('经由响应体绕一圈，排队仍被判 RATE_LIMIT（不是 QUOTA）', async () => {
      const shim = await startShim({ upstream: queuedUpstream(), queueWaitMaxMs: 0 })
      const resp = await chat(shim, {})
      const body = await resp.json() as { error: { code: string; message: string } }

      // ① openai SDK 的 APIError.makeMessage（core/error.js）
      const status = resp.status
      const msg = body.error?.message ?? JSON.stringify(body)
      const sdkMessage = status && msg ? `${status} ${msg}` : msg

      // ② pi-ai 的 formatProviderError（utils/error-body.js）：message 不含 body 全文
      //    时，返回 `状态: body` —— **body 里带着 code**。
      const bodyText = JSON.stringify(body)
      const errorMessage = sdkMessage.includes(bodyText)
        ? sdkMessage
        : `${status}: ${bodyText}`

      // ③ 宿主对这条跑 classifyPiAiError。
      expect(classifyPiAiError(errorMessage)).toBe('RATE_LIMIT')
      expect(classifyPiAiError(errorMessage)).not.toBe('QUOTA')
    })

    it('真限流（上游 429、无排队证据）仍然用 quota_exceeded（既有契约不动）', async () => {
      const shim = await startShim({ upstream: stubUpstream({ 'pt-stub': 'rate-limited' }) })
      const resp = await chat(shim, {})
      const data = (await resp.json()) as { error: { code: string } }
      // 这一条**不能**跟着改：上游 429 的冷却以小时计，宿主原地重试会烧光预算。
      expect(data.error.code).toBe('quota_exceeded')
    })
  })

  it('keeps mid-stream failures inside the SSE stream', async () => {
    const upstream = {
      chatStream: async (_c: string, _m: string, _msgs: unknown[], options: { onDelta: (d: Delta) => void }) => {
        options.onDelta(delta('partial'))
        throw new QoderUpstreamError('transient', 'boom', 502)
      },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({ upstream })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    const chunks = parseSse(await resp.text()) as Array<{ error?: { code: string }; choices?: Array<{ finish_reason?: string | null }> }>
    const errorChunk = chunks.find(chunk => chunk.error !== undefined)
    expect(errorChunk?.error?.code).toBe('upstream_error')
  })

  it('drops tools when the host forbids them via tool_choice: none', async () => {
    const calls: ChatCall[] = []
    const shim = await startShim({ upstream: stubUpstream({}, calls) })
    const resp = await chat(shim, { tools: [{ type: 'function', function: { name: 'f' } }], tool_choice: 'none' })
    expect(resp.status).toBe(200)
    expect(calls[0]!.tools).toBeUndefined()
  })

  it('forwards tools when no tool_choice forbids them', async () => {
    const calls: ChatCall[] = []
    const shim = await startShim({ upstream: stubUpstream({}, calls) })
    const tools = [{ type: 'function', function: { name: 'f' } }]
    const resp = await chat(shim, { tools })
    expect(resp.status).toBe(200)
    expect(calls[0]!.tools).toEqual(tools)
  })

  it('carries the saved thinking strength into every request', async () => {
    // 整条链路的成败点：设置里存的档位必须真的到达上游调用，否则那个下拉
    // 只是装饰。官方客户端的形态是顶层 reasoningEffort + parameters
    // .reasoning_effort；shim 把存档读出来交给 chatStream。
    const calls: ChatCall[] = []
    const shim = await startShim({
      upstream: stubUpstream({}, calls),
      reasoningEffortOf: (name: string) => (name === 'dmodel' ? 'xhigh' : undefined),
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    expect(calls[0]!.reasoningEffort).toBe('xhigh')
    // 选中档位本身即「开启思考」，所以布尔侧也必须是 true。
    expect(calls[0]!.isReasoning).toBe(true)
  })

  it('把宿主的 session_id 头透传为 chatStream 的 sessionId（issue #42）', async () => {
    // DSH 每会话稳定地在请求上盖 session_id 头；shim 必须读到它并交给上游，
    // 上游才能把它写进 Qoder 请求体的 session_id（prompt cache 分桶键）。
    const calls: ChatCall[] = []
    const shim = await startShim({ upstream: stubUpstream({}, calls) })
    const resp = await chat(shim, {}, { session_id: 'session-stable-header' })
    expect(resp.status).toBe(200)
    expect(calls[0]!.sessionId).toBe('session-stable-header')
  })

  it('session_id 缺席时 chatStream 拿不到 sessionId（由上游退回随机）', async () => {
    const calls: ChatCall[] = []
    const shim = await startShim({ upstream: stubUpstream({}, calls) })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    expect(calls[0]!.sessionId).toBeUndefined()
  })

  it('sends no strength when the model has none saved', async () => {
    const calls: ChatCall[] = []
    const shim = await startShim({
      upstream: stubUpstream({}, calls),
      reasoningEffortOf: () => undefined,
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    // 不下发档位字段 → 上游用它自己的默认档。
    expect(calls[0]!.reasoningEffort).toBeUndefined()
  })

  it('没有保存值时采用**请求里带下来的那一档**（宿主物化的默认档）', async () => {
    // 用户实拍：「这里既然有默认设置选择的思考强度，选择的时候就应该直接进入到
    // 这个对应的默认设置，而不是跳动到 default」。宿主把适配器报上去的
    // `defaultEffort` 物化进每一个请求（`reasoningEffort`）—— shim 若只认自己
    // 那张保存表，这一档就被丢掉了：界面上写着「medium（上游默认）」，请求体里
    // 却没有档位字段。
    const calls: ChatCall[] = []
    const shim = await startShim({
      upstream: stubUpstream({}, calls),
      reasoningEffortOf: () => undefined,
    })
    const resp = await chat(shim, { reasoning_effort: 'medium' })
    expect(resp.status).toBe(200)
    expect(calls[0]!.reasoningEffort).toBe('medium')
    // 有档位即「开启思考」。
    expect(calls[0]!.isReasoning).toBe(true)
  })

  it('保存过的档位仍然胜过请求里带下来的那一档', async () => {
    // 保存表是用户**明确**选过的，胜过宿主的默认档。
    const calls: ChatCall[] = []
    const shim = await startShim({
      upstream: stubUpstream({}, calls),
      reasoningEffortOf: () => 'xhigh',
    })
    const resp = await chat(shim, { reasoning_effort: 'medium' })
    expect(resp.status).toBe(200)
    expect(calls[0]!.reasoningEffort).toBe('xhigh')
  })

  it('honours an explicit host "off" over the saved strength', async () => {
    // 宿主明确要求关闭思考时，保存的档位必须让位：用户此刻的意图优先于设置。
    const calls: ChatCall[] = []
    const shim = await startShim({
      upstream: stubUpstream({}, calls),
      reasoningEffortOf: () => 'xhigh',
    })
    const resp = await chat(shim, { reasoning_effort: 'off' })
    expect(resp.status).toBe(200)
    expect(calls[0]!.reasoningEffort).toBeUndefined()
    expect(calls[0]!.isReasoning).toBe(false)
  })

  it('refuses image requests when the model is not multimodal', async () => {
    const shim = await startShim()
    const resp = await fetch(`${shim.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shim.secret}` },
      body: JSON.stringify({
        model: 'dmodel',
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAA' } }] }],
      }),
    })
    expect(resp.status).toBe(400)
  })

  it('rejects empty message lists', async () => {
    const shim = await startShim()
    const resp = await chat(shim, { messages: [] })
    expect(resp.status).toBe(400)
  })

  it('surfaces missing PAT as an auth error before streaming', async () => {
    const shim = await startShim({ credential: () => undefined })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(401)
    const data = (await resp.json()) as { error: { code: string } }
    expect(data.error.code).toBe('invalid_api_key')
  })
})

describe('Qoder shim pool failover', () => {
  const accountA: QoderServingAccount = { accountId: 'acc-a', accountName: 'A', pat: 'pt-a' }
  const accountB: QoderServingAccount = { accountId: 'acc-b', accountName: 'B', pat: 'pt-b' }

  function poolShim(overrides: Partial<QoderShimOptions>): Promise<QoderShim> {
    return startShim({
      resolveServing: async () => accountA,
      failoverGapMs: 0,
      ...overrides,
    })
  }

  it('fails over to the next account and prefixes a VISIBLE notice into the first content chunk', async () => {
    const calls: ChatCall[] = []
    const failures: Array<[string, UpstreamErrorKind]> = []
    const shim = await poolShim({
      upstream: stubUpstream({ 'pt-a': 'rate-limited' }, calls),
      failoverAccount: async tried => (tried.includes('acc-b') ? undefined : accountB),
      onServingFailure: (id, kind) => { failures.push([id, kind]) },
      failoverNotice: (from, _to, kind) =>
        failoverNoticeText({ accountName: from.accountName, accountId: from.accountId }, kind),
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    expect(calls.map(c => c.credential)).toEqual(['pt-a', 'pt-b'])
    expect(failures).toEqual([['acc-a', 'rate-limited']])
    const chunks = parseSse(await resp.text()) as Array<{ choices?: Array<{ delta?: Record<string, unknown> }> }>
    // 通知必须是 pi-ai 可见的内容帧（choices[0].delta.content），不是空 choices 帧。
    const first = chunks[0]!
    expect(typeof first.choices?.[0]?.delta?.content).toBe('string')
    const text = first.choices?.[0]?.delta?.content as string
    expect(text).toContain('[dsh-connect-qoder-continued]')
    // 说的是**失败的那个**账号（用户选中的 A），不是接管者 B。
    expect(text).toContain('「A」被限流')
    expect(text).not.toContain('「B」')
  })

  it('says nothing when the pool takes over without a swap (single account)', async () => {
    // 没有换号就没有可播报的事：首帧不得出现任何提示。
    const calls: ChatCall[] = []
    const shim = await poolShim({
      upstream: stubUpstream({}, calls),
      failoverAccount: async () => undefined,
      failoverNotice: () => '不该出现',
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    const chunks = parseSse(await resp.text()) as Array<{ choices?: Array<{ delta?: Record<string, unknown> }> }>
    expect(JSON.stringify(chunks)).not.toContain('[dsh-connect-qoder-continued]')
  })

  it('writes exactly one notice even when several accounts fail in a row', async () => {
    // 连换两次只写一条提示（首帧只消费一次），说的是**紧邻的那次**失败。
    const accountC: QoderServingAccount = { accountId: 'acc-c', accountName: 'C', pat: 'pt-c' }
    const shim = await poolShim({
      upstream: stubUpstream({ 'pt-a': 'rate-limited', 'pt-b': 'auth' }),
      failoverAccount: async tried => {
        if (!tried.includes('acc-b')) return accountB
        if (!tried.includes('acc-c')) return accountC
        return undefined
      },
      failoverNotice: (from, _to, kind) =>
        failoverNoticeText({ accountName: from.accountName, accountId: from.accountId }, kind),
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    const text = await resp.text()
    const hits = text.split('[dsh-connect-qoder-continued]').length - 1
    expect(hits).toBe(1)
    // A 被限流 → B 凭证失效 → C 成功：说的是 B（紧邻换号的那次）。
    expect(text).toContain('「B」凭证已失效')
    expect(text).not.toContain('「A」')
  })

  it('says nothing when no failoverNotice is configured (host opted out)', async () => {
    const shim = await poolShim({
      upstream: stubUpstream({ 'pt-a': 'rate-limited' }),
      failoverAccount: async tried => (tried.includes('acc-b') ? undefined : accountB),
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    const chunks = parseSse(await resp.text()) as Array<{ choices?: Array<{ delta?: Record<string, unknown> }> }>
    expect(JSON.stringify(chunks)).not.toContain('[dsh-connect-qoder-continued]')
  })

  it('reports the failure from the LAST attempt before the swap, not a stale first-attempt reason', async () => {
    // A 网络故障 → B 被限流 → C 成功。提示必须说「B 被限流」（紧邻换号的那次
    // 失败），而不是首轮的「网络中断」。
    const accountC: QoderServingAccount = { accountId: 'acc-c', accountName: 'C', pat: 'pt-c' }
    const shim = await poolShim({
      upstream: stubUpstream({ 'pt-a': 'network', 'pt-b': 'rate-limited' }, []),
      failoverAccount: async tried => {
        if (!tried.includes('acc-b')) return accountB
        if (!tried.includes('acc-c')) return accountC
        return undefined
      },
      failoverNotice: (from, _to, kind) =>
        failoverNoticeText({ accountName: from.accountName, accountId: from.accountId }, kind),
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    const chunks = parseSse(await resp.text()) as Array<{ choices?: Array<{ delta?: Record<string, unknown> }> }>
    const text = JSON.stringify(chunks)
    expect(text).toContain('「B」被限流')
    expect(text).not.toContain('网络中断')
  })

  it('hands the upstream status AND business code to the host (issue #6)', async () => {
    // `kind` 只说「像什么」，不说「凭什么」：宿主要写池记录，就得知道这次 auth
    // 是业务码 105 确认的（该永久剔除），还是只是 403 兜底猜的（只该冷却）。
    // 少了这两个字段，宿主只能一律当永久剔除 —— 排队中的账号就此被踢出池。
    const seen: Array<{ kind: UpstreamErrorKind, status?: number | undefined, code?: string | undefined }> = []
    const upstream = {
      chatStream: async () => {
        throw new QoderUpstreamError('auth', '403 upstream', 403, '10605')
      },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({
      upstream,
      onServingFailure: (_id, kind, _message, context) => {
        seen.push({ kind, status: context?.status, code: context?.code })
      },
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(401)
    expect(seen).toEqual([{ kind: 'auth', status: 403, code: '10605' }])
  })

  it('records EVERY failed attempt and answers JSON when the pool is exhausted', async () => {
    const failures: Array<[string, UpstreamErrorKind]> = []
    const shim = await poolShim({
      upstream: stubUpstream({ 'pt-a': 'rate-limited', 'pt-b': 'quota-exhausted' }),
      failoverAccount: async tried => (tried.includes('acc-b') ? undefined : accountB),
      onServingFailure: (id, kind) => { failures.push([id, kind]) },
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(429)
    const data = (await resp.json()) as { error: { code: string; message: string } }
    expect(data.error.code).toBe('quota_exceeded')
    // 两个账号都失败过：消息注明尝试数，最后一次失败也必须记测量。
    expect(data.error.message).toContain('after trying 2 accounts')
    expect(failures).toEqual([['acc-a', 'rate-limited'], ['acc-b', 'quota-exhausted']])
  })

  it('brakes when the policy repeats an already-tried account', async () => {
    const calls: ChatCall[] = []
    const shim = await poolShim({
      upstream: stubUpstream({ 'pt-a': 'rate-limited' }, calls),
      // 策略层出错：不断把同一个账号还回来。shim 侧必须自己刹车。
      failoverAccount: async () => accountA,
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(429)
    expect(calls.length).toBe(1)
  })

  it('says the same thing only once across an agent round (hasAnnouncedFailover)', async () => {
    const seen = new Map<string, number>()
    const shim = await poolShim({
      upstream: stubUpstream({ 'pt-a': 'quota-exhausted' }),
      failoverAccount: async tried => (tried.includes('acc-b') ? undefined : accountB),
      failoverNotice: (from, _to, kind) =>
        failoverNoticeText({ accountName: from.accountName, accountId: from.accountId }, kind),
      // 与 src/index.ts 的 shouldAnnounceFailoverOnce 同一语义：第一次允许，之后同键拒绝。
      hasAnnouncedFailover: (from, to, kind) => {
        const key = `${from.accountId}|${to.accountId}|${kind}`
        if (seen.has(key)) return true
        seen.set(key, 0)
        return false
      },
    })
    const countNotices = async (): Promise<number> => {
      const resp = await chat(shim, {})
      const text = await resp.text()
      return text.split('[dsh-connect-qoder-continued]').length - 1
    }
    // 一次 Agent 回合 = 十几轮调用，每轮都以同样方式换号。
    expect(await countNotices()).toBe(1)
    expect(await countNotices()).toBe(0)
    expect(await countNotices()).toBe(0)
  })

  it('announces a later failover with a different cause, on a later request', async () => {
    const accountC: QoderServingAccount = { accountId: 'acc-c', accountName: 'C', pat: 'pt-c' }
    // 第一轮：A 被限流 → B 接管（提示）。
    // 第二轮：B 用尽 → C 接管，**换了原因也换了接管账号**。
    //
    // 两轮必须是两条独立的 HTTP 请求。换号提示是「首个内容帧」——同一条响应里
    // 第二次换号没有可以写的位置（那一段已经排在成功尝试的正文之后，见
    // `firstAttemptOfRound`），而且 A→B 那条提示已经交给了客户端，不能想撤回。
    let serving: QoderServingAccount = accountA
    const shim = await poolShim({
      resolveServing: async () => serving,
      upstream: {
        chatStream: async (credential: string, _modelKey: string, _messages: Array<Record<string, unknown>>, options: {
          onDelta: (d: Delta) => void
        }) => {
          // ⚠️ 必须抛真正的 `QoderUpstreamError`：shim 用 `instanceof` 判定
          // 「上游错误」，同形状的普通 Error 会被当成组装问题、直接 500，换号
          // 根本不会发生（本用例第一版就踩了这个坑）。
          // 第一个请求只会试 A；重试用的这一次必须是**成功**的那一次，提示才有
          // 落点（第二个号在「另一轮」才用尽——那样两轮是两条独立请求，见注释）。
          if (credential === 'pt-a' && serving === accountA) {
            throw new QoderUpstreamError('rate-limited', 'code 429', 429)
          }
          if (credential === 'pt-b' && serving === accountB) {
            throw new QoderUpstreamError('quota-exhausted', 'code 110', 429)
          }
          options.onDelta(delta('Hello'))
        },
      } as unknown as QoderUpstreamClient,
      // 候选按「本轮已经试过谁」给：A 失败交 B，B 失败交 C。
      //
      // ⚠️ 不要按测试外层的 `serving` 分支：那个变量在**同一请求内不会**随 shim
      // 换号而变（shim 各自保存自己的 serving），第二轮会把 B 再交一次，被
      // shim 的 `tried` 刹车拦下（同一请求体对同一账号重发 = 空烧额度）→ 429。
      failoverAccount: async tried => {
        // 第一轮：只试过 A → 交 B。第二轮：只试过 B → 交 C。
        if (tried.length === 1) return tried[0] === 'acc-a' ? accountB : accountC
        return undefined
      },
      failoverNotice: (from, _to, kind) =>
        failoverNoticeText({ accountName: from.accountName, accountId: from.accountId }, kind),
      // 刻意**不提供** hasAnnouncedFailover：本用例只钉「不同的换号事实仍会播报」，
      // 去重逻辑本身由 src/index.ts 的 shouldAnnounceFailoverOnce 单测覆盖。
    })
    const first = await (await chat(shim, {})).text()
    expect(first).toContain('「A」')
    expect(first.split('[dsh-connect-qoder-continued]').length - 1).toBe(1)

    serving = accountB
    const second = await (await chat(shim, {})).text()
    expect(second).toContain('当日用量已达上限')
    expect(second.split('[dsh-connect-qoder-continued]').length - 1).toBe(1)
  })

  it('skips a failover candidate the host already knows is excluded', async () => {
    const calls: ChatCall[] = []
    const shim = await poolShim({
      upstream: stubUpstream({ 'pt-a': 'quota-exhausted' }, calls),
      failoverAccount: async tried => (tried.includes('acc-b') ? undefined : accountB),
      // 宿主：B 今天也用尽了（探针还在排除冷却里）。
      isAccountExcluded: accountId => accountId === 'acc-b',
    })
    const started = Date.now()
    const resp = await chat(shim, {})
    // 不再空跑一次必然失败的上游，也不先睡 2 秒。
    expect(calls.map(c => c.credential)).toEqual(['pt-a'])
    expect(resp.status).toBe(429)
    expect(Date.now() - started).toBeLessThan(100)
  })

  it('waits the failover gap between attempts', async () => {
    const shim = await poolShim({
      upstream: stubUpstream({ 'pt-a': 'rate-limited' }),
      failoverAccount: async tried => (tried.includes('acc-b') ? undefined : accountB),
      failoverGapMs: 30,
    })
    const started = Date.now()
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    expect(Date.now() - started).toBeGreaterThanOrEqual(25)
  })

  it('does not fail over a client-invalid request (400)', async () => {
    const calls: ChatCall[] = []
    const shim = await poolShim({
      upstream: stubUpstream({ 'pt-a': 'invalid-request' }, calls),
      failoverAccount: async () => accountB,
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(400)
    expect(calls.length).toBe(1)
  })
})

// ==========================================================================
// 国际版「API 密钥无效」假警报（用户实拍）
//
// 现象：对话里报「密钥无效」，而同一条账号在插件卡片里只显示「用量已达上限」。
//
// 根因：宿主对 pi-ai 失败**不按 HTTP 状态分类，而是对文案跑正则**
// （app.asar 内 `classifyPiAiError`）：
//
//     if (/\b(?:401|403)\b/.test(message)) return "AUTH";      // 第一道
//     if (isQuotaExceededError(message))    return QUOTA;
//
// 而本插件为了溯源一直把上游原文（`HTTP 403 {"code":"110",…}`）拼进这条文案。
// `110` 是**配额族**（当日用量用尽，明天自动恢复），HTTP 403 只是上游用它承载
// 这个业务码的习惯。于是第一道正则把配额截走判成 AUTH，宿主再用中立文案
// `message.failure.auth`（「API 密钥无效」）**覆盖掉提供方消息** —— 一个明天
// 就自愈的账号被读成凭据坏了，还被要求去换 PAT。
//
// 下面断言的是**宿主真实代码的行为**：`classifyPiAiError` 从 app.asar 逐字提取
// 后由 `tests/host-piai.ts` 直接执行（不再手抄副本 —— 副本会跟宿主一起漂移，
// 「测试通过」就只证明副本自洽）。来源与哈希见 tests/fixtures/host-piai-classifier.json。
// ==========================================================================
describe('写给宿主的失败文案：宿主正则分类器必须读对', () => {

  it('golden 分类器仍与装机宿主逐字一致（宿主升级即变红，提示重新提取）', () => {
    // 这些用例的执行体是 app.asar 提取出来的原文，而 asar 不在仓库里 —— 所以
    // 自检直接读装机 asar 逐字比对。宿主没装（CI）时返回 undefined，跳过即可。
    const check = verifyFixtureAgainstInstalledHost()
    if (check !== undefined) expect(check).toEqual({ ok: true })
  })

  it('宿主 0.3.0 起把 HTTP 状态一并交给分类器：本 shim 挑的状态不翻转任何一档', async () => {
    // 0.2.2 线上 `classifyPiAiError` 只有 `message` 一个参数，宿主**只从文案**判；
    // 于是 `ERROR_MAP` 里那些状态只是给 pi-ai 看的。0.3.0-rc.1 的 `mapStopReason`
    // 改成 `classifyPiAiError(text, failedResponse(text, response)?.status, rawStopReason)`
    // —— 非传输层的失败会把**本 shim 回给 pi-ai 的那个 HTTP 状态**当成 `status`
    // 传进去，`statusSource` 因此不再来自文案，而 `isQuotaExceededError` 之前那道
    // `/\b(?:401|403)\b/` 现在直接读它。
    //
    // 这条用例钉的是由此产生的**新约束**：将来若有人为了贴合上游，把配额档从
    // 429 改回 403（上游确实就是回 403），旧宿主照样读成 QUOTA，新宿主第一道就
    // 落到 AUTH ——「额度已用尽」又变回「API 密钥无效」。所以两侧都要断言。
    const cases: Array<[UpstreamErrorKind, number, string]> = [
      ['auth', 401, 'AUTH'],
      ['quota-exhausted', 403, 'QUOTA'],
      ['rate-limited', 429, 'RATE_LIMIT'],
      ['invalid-request', 400, 'INVALID_REQUEST'],
      ['content-policy', 406, 'INVALID_REQUEST'],
      ['transient', 503, 'SERVER'],
      ['unknown', 500, 'SERVER'],
    ]
    for (const [kind, upstreamStatus, expected] of cases) {
      const shim = await startShim({
        upstream: {
          chatStream: async () => {
            throw new QoderUpstreamError(kind, `${upstreamStatus} upstream failure`, upstreamStatus)
          },
        } as unknown as QoderUpstreamClient,
      })
      const resp = await chat(shim, {})
      const data = (await resp.json()) as { error: { message: string } }
      // 旧宿主的读法：pi-ai 把状态拼在文本最前，`LEADING_HTTP_STATUS` 取它。
      expect(classifyPiAiError(`${resp.status} ${data.error.message}`)).toBe(expected)
      // 新宿主的读法：文案 + 形参 `status`（净化后正文里已没有裸 401/403）。
      expect(classifyPiAiError(data.error.message, resp.status)).toBe(expected)
    }
  })

  it('配额失败（上游用 403 承载 code 110）必须被读成配额，不是 AUTH', async () => {
    // 现场抓到的原文：上游对当日用量用尽回 HTTP 403 + `{"code":"110",…}`。
    const body = '上游信封错误: HTTP 403 {"code":"110","message":"Billing daily count exceeded"}'
    const shim = await startShim({
      upstream: {
        chatStream: async () => {
          throw new QoderUpstreamError('quota-exhausted', body, 403)
        },
      } as unknown as QoderUpstreamClient,
    })
    const resp = await chat(shim, {})
    const data = (await resp.json()) as { error: { message: string, code: string } }

    // 宿主看到的那串文本 → 必须落到 QUOTA（否则 UI 显示「API 密钥无效」）。
    expect(classifyPiAiError(data.error.message)).toBe('QUOTA')
    // 这才是**用户实拍的那句抱怨**的判据：落到会被中立文案覆盖的 code，用户就
    // 看不到上游的真实解释。配额与 AUTH 都会被覆盖（只是覆盖成不同的话），所以
    // 真正的验收是「不能是 AUTH」——
    expect(hostRendersOwnCopy(classifyPiAiError(data.error.message))).toBe(true)
    expect(classifyPiAiError(data.error.message)).not.toBe('AUTH')
    // 溯源信息不能丢：原文仍在，只是裸状态码被改写成 4xx。
    expect(data.error.message).toContain('110')
    expect(data.error.message).toContain('上游信封错误')
    expect(data.error.message).toContain('4xx')
    expect(data.error.message).not.toMatch(/\b(?:401|403)\b/u)
    expect(data.error.code).toBe('quota_exceeded')
  })

  it('限流失败（上游同样可能用 403 承载）不再被读成 AUTH', async () => {
    const shim = await startShim({
      upstream: {
        chatStream: async () => {
          throw new QoderUpstreamError('rate-limited', '上游信封错误: HTTP 403 {"code":"113"}', 403)
        },
      } as unknown as QoderUpstreamClient,
    })
    const resp = await chat(shim, {})
    const data = (await resp.json()) as { error: { message: string, code: string } }
    // 修复前这里读成 AUTH（「API 密钥无效」）。修复后落到宿主可原地重试的
    // RATE_LIMIT —— 这正是限流应有的分类。
    expect(classifyPiAiError(data.error.message)).not.toBe('AUTH')
    expect(classifyPiAiError(data.error.message)).toBe('RATE_LIMIT')
    // code 字段的既有翻译不动：KIND_HOST_CODE 把 rate-limited 翻成
    // quota_exceeded，避免宿主把重试预算烧在一个以小时计的上游冷却上。
    expect(data.error.code).toBe('quota_exceeded')
  })

  it('真正的凭据失败仍然读成 AUTH（修复不能把另一侧改坏）', async () => {
    const shim = await startShim({
      upstream: {
        chatStream: async () => {
          throw new QoderUpstreamError('auth', '401 TOKEN_EXPIRE', 401)
        },
      } as unknown as QoderUpstreamClient,
    })
    const resp = await chat(shim, {})
    const data = (await resp.json()) as { error: { message: string, code: string } }
    // `auth` 必须原文送达 —— AUTH 正是正确的答案，净化绝不能碰这一档。
    expect(classifyPiAiError(data.error.message)).toBe('AUTH')
    expect(data.error.message).toContain('401')
    expect(data.error.code).toBe('invalid_api_key')
  })

  it('hostMessageText / hostFailureMessage：只净化非 auth 档的裸 401/403', () => {
    expect(hostMessageText('quota-exhausted', 'HTTP 403 {"code":"110"}')).toBe('HTTP 4xx {"code":"110"}')
    // issue #48：code 147（付费资源包余额不足）整帧。归配额族后裸 403 被净化，
    // 宿主 classifyPiAiError 的第一道 401/403 正则不再命中 → 不会显示「API 密钥无效」。
    const frame147 = '{"code":"147","message":"Dedicated resource package balance is low","modelKey":"qfmodel","product":"app","subCode":"MODEL_PAID_CONFIRM_REQUIRED"}'
    expect(classifyFailure(403, frame147)).toBe('quota-exhausted')
    expect(hostMessageText('quota-exhausted', `HTTP 403 ${frame147}`)).toBe(`HTTP 4xx ${frame147}`)
    expect(hostMessageText('quota-exhausted', `HTTP 403 ${frame147}`)).not.toMatch(/\b403\b/u)
    expect(hostMessageText('rate-limited', 'HTTP 403 / 429')).toBe('HTTP 4xx / 429')
    expect(hostMessageText('auth', '401 TOKEN_EXPIRE')).toBe('401 TOKEN_EXPIRE')
    // 5xx 不能被动：宿主按它判 SERVER（可原地重试）。
    expect(hostMessageText('transient', 'HTTP 503 provider error')).toBe('HTTP 503 provider error')
    // 400 保留：宿主按它判 INVALID_REQUEST（不重试）。
    expect(hostMessageText('invalid-request', 'HTTP 400 bad')).toBe('HTTP 400 bad')
    // 404 里含 "40" 不该被半截匹配成 4xx 之外的怪东西。
    expect(hostMessageText('quota-exhausted', 'HTTP 404 nope')).toBe('HTTP 404 nope')
    // 数字边界：`\b` 只认整词，长数字里的 401/403 不能被改坏（那是溯源信息）。
    expect(hostMessageText('quota-exhausted', 'code=1401 ok')).toBe('code=1401 ok')
    expect(hostMessageText('quota-exhausted', 'err 4030x')).toBe('err 4030x')
    // 对抗审核 S1：`\b` 会在 `401.5` 的 `1` 与 `.` 之间成立，把它改写成非法的
    // `4xx.5`。小数（价格、倍率、耗时）不能被篡改。
    expect(hostMessageText('quota-exhausted', 'HTTP 401.5 half')).toBe('HTTP 401.5 half')
    expect(hostMessageText('quota-exhausted', 'ratio 1.403 ok')).toBe('ratio 1.403 ok')
    // 左边界：紧贴字母/下划线的不算独立状态码。
    expect(hostMessageText('quota-exhausted', 'v403 a403b code_403')).toBe('v403 a403b code_403')
    // 但句末句号不是小数，必须仍然净化。
    expect(hostMessageText('quota-exhausted', 'HTTP 403.')).toBe('HTTP 4xx.')
    // 该净化的必须净化：多次出现一次全换。
    expect(hostMessageText('quota-exhausted', '403 then 401')).toBe('4xx then 4xx')
    // 前缀里的状态码也由 formatter 负责净化 —— 这是第一版的漏洞（只净化原文、
    // 漏掉了自己写进 `(http …)` 的那个 403）。
    expect(hostFailureMessage('quota-exhausted', 403, 'boom')).toBe('qoder upstream quota-exhausted (http 4xx): boom')
    expect(hostFailureMessage('quota-exhausted', 403, 'boom')).not.toMatch(/\b403\b/u)
    // 对抗审核 S3：`suffix` 也必须在净化范围之内，否则将来它带上上游信息就绕过。
    expect(hostFailureMessage('quota-exhausted', 403, 'boom', ' HTTP 403 extra')).toBe(
      'qoder upstream quota-exhausted (http 4xx): boom HTTP 4xx extra',
    )
    // auth 档不带任何装饰：它一个字都不许改（连 suffix 也不加）。
    expect(hostFailureMessage('auth', 401, '未配置 Qoder PAT')).toBe('未配置 Qoder PAT')
    expect(hostFailureMessage('auth', 401, '401 TOKEN_EXPIRE', ' HTTP 403')).toBe('401 TOKEN_EXPIRE')
    // 429 保留：宿主按它判 RATE_LIMIT。
    expect(hostFailureMessage('rate-limited', 429, 'slow down')).toBe('qoder upstream rate-limited (http 429): slow down')
  })

  it('流内错误帧（200 已提交后的 SSE error）同样被净化', async () => {
    // 宿主对 pi-ai 的 `case "error"` 分支拿 message 跑同一个 classifyPiAiError，
    // 所以这条路径漏了净化，配额失败一样会被读成 AUTH。
    const upstream = {
      chatStream: async (_c: string, _m: string, _msgs: unknown[], options: { onDelta: (d: Delta) => void }) => {
        options.onDelta(delta('partial'))
        throw new QoderUpstreamError(
          'quota-exhausted',
          '上游信封错误: HTTP 403 {"code":"110","message":"Billing daily count exceeded"}',
          403,
        )
      },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({ upstream })
    const resp = await chat(shim, {})
    // 已提交字节 → 错误进流，HTTP 200 不变。
    expect(resp.status).toBe(200)
    const chunks = parseSse(await resp.text()) as Array<{ error?: { code: string, message: string } }>
    const errorChunk = chunks.find(chunk => chunk.error !== undefined)
    expect(errorChunk?.error?.code).toBe('quota_exceeded')
    const message = errorChunk!.error!.message
    expect(classifyPiAiError(message)).toBe('QUOTA')
    expect(classifyPiAiError(message)).not.toBe('AUTH')
    // 溯源信息不丢：业务码 110 与上游原文仍在。
    expect(message).toContain('110')
    expect(message).toContain('Billing daily count exceeded')
  })

  it('凭据解析阶段的失败（第三条路径）也被净化并带上 kind 线索', async () => {
    const shim = await startShim({
      resolveServing: async () => {
        throw new QoderUpstreamError('quota-exhausted', '上游信封错误: HTTP 403 {"code":"115"}', 403)
      },
    })
    const resp = await chat(shim, {})
    const data = (await resp.json()) as { error: { message: string } }
    // 去掉 kind 前缀会落到 TRANSPORT（宿主的兜底），所以前缀是必须的。
    expect(classifyPiAiError(data.error.message)).toBe('QUOTA')
    expect(data.error.message).toContain('115')
    expect(data.error.message).not.toMatch(/\b403\b/u)
  })

  it('未配置 PAT：原文送达，不被换成宿主的中立「API 密钥无效」', async () => {
    // `resolveFallbackCredential` 抛的 auth。这条中文没有状态码，宿主判不出 AUTH
    // 就会**原样显示**它（TRANSPORT 兜底），对人来说比「API 密钥无效」更有用，
    // 所以 auth 档刻意不加任何装饰。
    const shim = await startShim({ credential: () => undefined as unknown as string })
    const resp = await chat(shim, {})
    const data = (await resp.json()) as { error: { message: string, code: string } }
    expect(resp.status).toBe(401)
    expect(data.error.code).toBe('invalid_api_key')
    expect(data.error.message).toContain('PAT')
    expect(classifyPiAiError(data.error.message)).not.toBe('AUTH')
  })

  it('请求体带来的模型名不能让 400 被读成 AUTH（同一类缺陷的动态版本）', async () => {
    // 对抗审核 §6.2：`模型 ${model} 不支持图像输入` 里的 model 来自**请求体**，
    // 是唯一一条带动态插值的静态校验文案。目录里若存在 `gpt-401` 这类名字，
    // 原文送达会把「不支持图片」读成「API 密钥无效」。
    //
    // 注意分类发生在 **pi-ai 拼上响应状态码之后**：单看 message 是
    // `PI_AI_ERROR`（没有 400 也没有关键词），`400 <msg>` 才是宿主真正看到的
    // 文本 —— 所以断言必须带上状态码前缀，否则测的不是真实管线。
    const shim = await startShim()
    const resp = await chat(shim, {
      model: 'gpt-401',
      messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'data:x' } }] }],
    })
    expect(resp.status).toBe(400)
    const data = (await resp.json()) as { error: { message: string, code: string } }
    expect(classifyPiAiError(`${resp.status} ${data.error.message}`)).toBe('INVALID_REQUEST')
    expect(classifyPiAiError(`${resp.status} ${data.error.message}`)).not.toBe('AUTH')
    // 模型名本身仍可读（改的只是那个裸状态码数字）。
    expect(data.error.message).toContain('gpt-4xx')
    expect(data.error.code).toBe('invalid_request_error')
  })

  it('真正的 TOKEN_EXPIRE（上游原文自带 401）仍判 AUTH', async () => {
    const shim = await startShim({
      upstream: {
        chatStream: async () => {
          throw new QoderUpstreamError('auth', '401 TOKEN_EXPIRE', 401)
        },
      } as unknown as QoderUpstreamClient,
    })
    const resp = await chat(shim, {})
    const data = (await resp.json()) as { error: { message: string, code: string } }
    // auth 档原文照送 → 宿主判 AUTH，这正是该账号真被拒时的正确答案。
    expect(classifyPiAiError(data.error.message)).toBe('AUTH')
    expect(data.error.message).toContain('TOKEN_EXPIRE')
    expect(data.error.code).toBe('invalid_api_key')
  })

  it('整条真实管线：pi-ai 会把响应状态码前缀到文案上，净化后仍判对', async () => {
    // pi-ai 的 `ApiError.makeMessage` 是 `return `${status} ${msg}`` —— 所以宿主
    // 分类器看到的文本 = **shim 的响应状态码 + shim 的 message**。
    //
    // 这带来一个必须钉住的前提：配额族**必须以 429 送达**（`ERROR_MAP` 如此），
    // 否则那个被前缀上去的状态码自己就是 AUTH 的判据，净化文案也救不回来。
    const shim = await startShim({
      upstream: {
        chatStream: async () => {
          throw new QoderUpstreamError(
            'quota-exhausted',
            '上游信封错误: HTTP 403 {"code":"110","message":"Billing daily count exceeded"}',
            403,
          )
        },
      } as unknown as QoderUpstreamClient,
    })
    const resp = await chat(shim, {})
    // 前提一：响应状态不是 401/403（否则 pi-ai 前缀上去就注定被判 AUTH）。
    expect(resp.status).toBe(429)
    const data = (await resp.json()) as { error: { message: string } }
    // 前提二：拼上 pi-ai 的前缀之后，分类仍然是配额。
    expect(classifyPiAiError(`${resp.status} ${data.error.message}`)).toBe('QUOTA')
    expect(classifyPiAiError(`${resp.status} ${data.error.message}`)).not.toBe('AUTH')
  })
})

/**
 * **上游申报的重试间隔要出现在给宿主的失败文案里**（issue #24）。
 *
 * 为什么是文案而不是结构化字段：宿主在 pi-ai 这条路由上只从**文案**分类
 * （`llm-pi-ai/src/stream.ts` 的 `classifyPiAiError(text)`），失败对象上没有
 * `providerRetryAfterMs` 的通道 —— 那条通道只属于 Anthropic / DeepSeek 两个直连
 * 适配器（它们的 `providerError(raw, status, headers)` 读 `retry-after` 头）。
 * 所以「上游说等 5 秒」在本路由上唯一能影响阅读的出口就是文案。
 */
describe('retryAfterNote（issue #24）', () => {
  it('整数秒按整数写，不出现 5.0s', () => {
    expect(retryAfterNote(5000)).toBe(' [upstream retry-after 5s]')
    expect(retryAfterNote(30_000)).toBe(' [upstream retry-after 30s]')
  })

  it('非整数秒保留一位小数', () => {
    expect(retryAfterNote(2500)).toBe(' [upstream retry-after 2.5s]')
  })

  it('没有申报值时不追加任何东西（不写 0s）', () => {
    expect(retryAfterNote(undefined)).toBe('')
    expect(retryAfterNote(0)).toBe('')
    expect(retryAfterNote(-1)).toBe('')
    expect(retryAfterNote(Number.NaN)).toBe('')
  })

  it('hostFailureMessageOf 把它接在文案尾部，且仍走净化', () => {
    const message = hostFailureMessageOf(
      { kind: 'transient', status: 403, message: '上游信封错误: HTTP 403 {"code":"10605"}', retryAfterMs: 5000 },
    )
    expect(message).toContain('[upstream retry-after 5s]')
    // 裸 403 仍被净化（原有契约不许因为多了一个后缀就破）。
    expect(message).not.toMatch(/(?<![\w.])403(?!\d)(?!\.\d)/u)
  })

  it('auth 档仍原文照送 —— 不因为要报重试间隔就装饰凭据被拒', () => {
    // auth 那一档必须一个字符都不改：宿主靠它判「凭据坏了」。
    expect(hostFailureMessageOf({ kind: 'auth', status: 401, message: 'token expired', retryAfterMs: 5000 }))
      .toBe('token expired')
  })

  it('suffix 与 retry-after 同时存在时都在（顺序固定）', () => {
    const message = hostFailureMessageOf(
      { kind: 'transient', status: 502, message: 'boom', retryAfterMs: 5000 },
      ' (after trying 2 accounts)',
    )
    expect(message).toContain('(after trying 2 accounts)')
    expect(message).toContain('[upstream retry-after 5s]')
    expect(message.indexOf('(after trying')).toBeLessThan(message.indexOf('[upstream'))
  })
})

/**
 * **申报值要真的走到宿主面前**（issue #24 的端到端版）。
 *
 * 两条断言分别对着两个出口：
 *  - 非流式失败响应上带 `Retry-After`（给别的消费者）；
 *  - 失败文案里带 `[upstream retry-after 5s]`（**这条才是宿主读得到的**，
 *    因为 pi-ai 路由只从文案分类）。
 */
describe('上游申报的重试间隔到达宿主（issue #24）', () => {
  /** 上游抛一个带 10605 现场形状（含 retryAfterSeconds）的错误。 */
  function resourceLimitUpstream(): QoderUpstreamClient {
    return {
      chatStream: async () => {
        throw new QoderUpstreamError('transient', '上游信封错误: HTTP 4xx {"code":"10605","subCode":"RESOURCE_LIMIT"}', 403, '10605', 5000)
      },
    } as unknown as QoderUpstreamClient
  }

  it('非流式失败响应带 Retry-After 头', async () => {
    const shim = await startShim({ upstream: resourceLimitUpstream() })
    const resp = await chat(shim, {})
    if (resp.status === 200) {
      // 已经建流（说明走的是 SSE 路径）：头层面带不出去，只断言文案。
      const text = await resp.text()
      expect(text).toContain('retry-after 5s')
      return
    }
    expect(resp.headers.get('retry-after')).toBe('5')
    const data = await resp.json() as { error: { message: string } }
    expect(data.error.message).toContain('[upstream retry-after 5s]')
  })

  it('失败文案里写明上游只要求等 5 秒（宿主的唯一读取面）', async () => {
    const shim = await startShim({ upstream: resourceLimitUpstream() })
    const resp = await chat(shim, {})
    const body = await resp.text()
    expect(body).toContain('retry-after 5s')
    // 10605 仍被归到 transient（可重试），没有被这条改动带偏。
    expect(body).toContain('upstream_error')
  })

  it('上游没申报时既不加头也不加文案', async () => {
    const upstream = {
      chatStream: async () => { throw new QoderUpstreamError('transient', 'boom', 502) },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({ upstream })
    const resp = await chat(shim, {})
    if (resp.status !== 200) expect(resp.headers.get('retry-after')).toBeNull()
    expect(await resp.text()).not.toContain('retry-after')
  })
})

// ==========================================================================
// 2026-12：上游的排队/限流信封必须让宿主判成「可重试」，而不是 502 死局
//
// 用户 2026-12-09 实拍（付费账号、所有模型）：
//
//   502: {"message":"qoder upstream transient (http 4xx): 上游信封错误: HTTP 4xx
//   {\"code\":\"4xx\",\"message\":\"{\\\"code\\\":\\"10605\\\",…isQueued…serviceAvailable:
//   false…}\"} [upstream retry-after 30s]","code":"upstream_error","type":"qoder_error"}
//
// 三个事实叠在一起才致命：
//
//  1. **净化把 403 换成了 `4xx`** —— 那是为了骗过宿主的 `/\b(?:401|403)\b/`
//     正则（否则排队会被判成 AUTH「API 密钥无效」）。但 `4xx` **不匹配宿主的
//     任何分支** ⇒ 落到兜底的 `PI_AI_ERROR`。
//  2. **`PI_AI_ERROR` 不在宿主的原地重试集里** ⇒ 一次排队就终结这次请求。
//  3. 而上游明明说了「等 30 秒再来」。
//
// 宿主的分类器（`classifyPiAiError`，抄在 `tests/fixtures/host-piai-classifier.json`）：
//
//   if (/\b(?:401|403)\b/.test(statusSource)) return "AUTH";
//   if (isQuotaExceededError(message)) return QUOTA_EXCEEDED_CODE;
//   if (/\b429\b/.test(statusSource) || /rate.?limit/i.test(message)) return "RATE_LIMIT";
//   if (/\b5\d\d\b/.test(statusSource)) return "SERVER";
//   … return "PI_AI_ERROR";
//
// 所以正确的出路有两条，都得走：
//  - **文案里说「限流/rate limit」** → 命中 `/rate.?limit/i` → `RATE_LIMIT`；
//  - **HTTP 状态用 429** → 命中 `/\b429\b/` → `RATE_LIMIT`。
//
// 同族的 `dsh-connect-workbuddy` 走的就是这条路：它的排队文案是「上游限流，请稍后
// 重试」，码表把「队列本身满了」（`6021`）与「用户被限流」（`6022`）分开 ——
// 前者**不该重试**（重试也没用），后者才该。
//
// 排队**不是**凭据问题，所以它绝不能落到 `auth`（那会把好账号永久踢出池）。
// ==========================================================================
describe('排队/限流必须让宿主判成可重试（2026-12 现场）', () => {
  /**
   * 上游的排队信封：`serviceAvailable:false` = 这条线路没东西可服务。
   *
   * **kind 由真实分类器给出**（`classifyFailure`），不手工写死 —— 手写
   * `'transient'` 会绕开本次要修的那段逻辑，测的就不是同一条路了。
   */
  function upstreamDownstream(): QoderUpstreamClient {
    const innermost = JSON.stringify({
      isQueued: true, modelKey: 'mmodel_latest', queueCount: 0, queueType: 'p2',
      retryAfterSeconds: 30, serviceAvailable: false, subCode: 'RESOURCE_LIMIT', waitTime: 30,
    })
    const inner = JSON.stringify({ code: '10605', message: innermost, subCode: 'RESOURCE_LIMIT' })
    const body = JSON.stringify({ code: '4xx', message: inner })
    return {
      chatStream: async () => {
        throw new QoderUpstreamError(
          classifyFailure(403, body),
          `上游信封错误: HTTP 4xx ${body}`,
          403,
          '10605',
          30_000,
          { isQueued: true, queueCount: 0, queueType: 'p2', serviceAvailable: false },
        )
      },
    } as unknown as QoderUpstreamClient
  }

  it('用户实拍那条文案在宿主那里判成 PI_AI_ERROR（不可原地重试）—— 这就是本次要修的', () => {
    // 先把「改之前是什么样」钉住：这条断言描述的是**缺陷**，修好后它会变红，
    // 所以它写在这里作为对照说明，真正的判据在下面两条。
    const userMessage = 'qoder upstream transient (http 4xx): 上游信封错误: HTTP 4xx {"code":"4xx"} [upstream retry-after 30s]'
    expect(classifyPiAiError(userMessage)).toBe('PI_AI_ERROR')
  })

  it('排队信封的 kind 是 rate-limited（不是 transient —— 后者报 502，宿主不原地重试）', () => {
    const innermost = JSON.stringify({
      isQueued: true, modelKey: 'mmodel_latest', queueCount: 0, queueType: 'p2',
      retryAfterSeconds: 30, serviceAvailable: false, subCode: 'RESOURCE_LIMIT', waitTime: 30,
    })
    const inner = JSON.stringify({ code: '10605', message: innermost, subCode: 'RESOURCE_LIMIT' })
    const body = JSON.stringify({ code: '4xx', message: inner })
    expect(classifyFailure(403, body)).toBe('rate-limited')
  })

  it('排队失败写给宿主的文案要让宿主判成 RATE_LIMIT（可原地重试）', async () => {
    // 这一组只测**文案分类**，所以把排队等待关掉（`queueWaitMaxMs: 0`）——
    // 否则每次都要真等 30 秒，等的是「等上游放行」那条路（下面另有用例测它）。
    const shim = await startShim({ upstream: upstreamDownstream(), queueWaitMaxMs: 0 })
    const resp = await chat(shim, {})
    const body = await resp.text()
    const message = /"message":"([^"]*)"/.exec(body)?.[1] ?? body
    expect(classifyPiAiError(message), `宿主把排队判成了 ${classifyPiAiError(message)}`).toBe('RATE_LIMIT')
  })

  it('上游整体拒服务（serviceAvailable:false）也要判成 RATE_LIMIT', async () => {
    // 这一档与「排队中」不同：队列里一个人都没有，是上游在限流。但**处置相同**
    // —— 都可重试，且都**不是**凭据问题。
    const shim = await startShim({ upstream: upstreamDownstream(), queueWaitMaxMs: 0 })
    const resp = await chat(shim, {})
    const body = await resp.text()
    expect(body).not.toMatch(/(?<![\\w.])401(?!\d)(?!\.\d)/u)
    expect(body).not.toMatch(/(?<![\\w.])403(?!\d)(?!\.\d)/u)
  })

  it('排队失败不得被宿主判成 AUTH（那会把好账号永久踢出池）', async () => {
    const shim = await startShim({ upstream: upstreamDownstream(), queueWaitMaxMs: 0 })
    const resp = await chat(shim, {})
    const body = await resp.text()
    const message = /"message":"([^"]*)"/.exec(body)?.[1] ?? body
    expect(classifyPiAiError(message)).not.toBe('AUTH')
  })

  it('排队失败的 HTTP 状态用 429（宿主认它，且它本就是「稍后重试」）', async () => {
    const shim = await startShim({ upstream: upstreamDownstream(), queueWaitMaxMs: 0 })
    const resp = await chat(shim, {})
    // 非流式路径才有状态码；走 SSE 时是流内错误帧，此时断言文案即可。
    if (resp.status !== 200) expect(resp.status).toBe(429)
  })
})

// ==========================================================================
// issue #26：真实请求撞到排队时，shim 必须把排队证据交给宿主
//
// 用户实拍：池子把账号记成「连不上上游」并踢出池半小时，而上游逐字说的是
// 「排队中，30 秒后再来，服务是好的」。shim 是这条证据的唯一上游。
// ==========================================================================
describe('issue #26：shim 把排队证据递给宿主', () => {
  it('onServingFailure 收到 queue 与 retryAfterMs', async () => {
    const seen: Array<{ queue?: unknown, retryAfterMs?: number | undefined }> = []
    const upstream = {
      chatStream: async () => {
        throw new QoderUpstreamError(
          'transient',
          '上游信封错误: HTTP 403 …',
          403,
          '10605',
          30_000,
          { isQueued: true, queueCount: 1027, queueType: 'p3', retryAfterSeconds: 30 },
        )
      },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({
      upstream,
      // issue #29 之后 shim 会先自己等掉上游申报的时长再重发；这个用例要钉的是
      // 「排队证据有没有递给宿主」，所以把等待关掉，否则一条永不恢复的上游会
      // 让用例等满 30 秒。
      queueWaitMaxMs: 0,
      onServingFailure: (_id, _kind, _message, context) => {
        seen.push({ queue: context?.queue, retryAfterMs: context?.retryAfterMs })
      },
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(502)
    expect(seen).toHaveLength(1)
    expect(seen[0]?.retryAfterMs).toBe(30_000)
    expect(seen[0]?.queue).toMatchObject({ isQueued: true, queueCount: 1027 })
  })

  it('上游没给排队证据时，递给宿主的上下文里没有 queue（不许编）', async () => {
    const seen: Array<{ queue?: unknown }> = []
    const upstream = {
      chatStream: async () => { throw new QoderUpstreamError('transient', 'boom', 502) },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({
      upstream,
      onServingFailure: (_id, _kind, _message, context) => { seen.push({ queue: context?.queue }) },
    })
    await chat(shim, {})
    expect(seen[0]?.queue).toBeUndefined()
  })
})

describe('issue #29：排队时 shim 自己等掉申报的时长，再交给宿主', () => {
  /**
   * 一个「第一次排队、第二次成功」的上游，并记录每次调用的时刻。
   *
   * `queue` 决定那条排队信封长什么样：默认是**真的在排队**（`serviceAvailable:
   * true`、队列里有人）。issue #30 的形态（上游整体拒服务、`serviceAvailable:
   * false`、`queueCount: 0`）必须显式传进来 —— 它曾经被当成「应该等」钉在测试
   * 里，正是因为这里默认写了 `false` 却没人注意。
   */
  /**
   * 2026-12 **真实形状**的排队：`rate-limited` + 429 + 排队证据。
   *
   * 与上面 `queuedThenOk`（旧形状 `transient`/502）并存是刻意的：旧形状代表
   * 「上游还没换信封时的样子」，新形状代表现状。两者都会在解析层被归一成
   * `rate-limited`，但**走到 shim 的错误对象**形状不同，断言不能混用。
   */
  function limitedUpstream(
    calls: number[] = [],
    queue: { queueCount?: number, serviceAvailable?: boolean } = {},
    retryAfterMs = 30_000,
  ): QoderUpstreamClient {
    return {
      chatStream: async () => {
        calls.push(Date.now())
        throw new QoderUpstreamError(
          'rate-limited',
          '上游信封错误: HTTP 4xx {"code":"4xx","message":"{\\"code\\":\\"10605\\",…}"}',
          429,
          '10605',
          retryAfterMs,
          {
            isQueued: true,
            queueCount: queue.queueCount ?? 0,
            queueType: 'p2',
            retryAfterSeconds: retryAfterMs / 1000,
            ...queue.serviceAvailable === undefined ? {} : { serviceAvailable: queue.serviceAvailable },
          },
        )
      },
    } as unknown as QoderUpstreamClient
  }

  function queuedThenOk(
    retryAfterMs: number,
    calls: number[] = [],
    queue: { queueCount?: number, serviceAvailable?: boolean } = {},
  ): QoderUpstreamClient {
    return {
      chatStream: async (_credential: string, _modelKey: string, _messages: unknown, options: { onDelta: (d: Delta) => void }) => {
        calls.push(Date.now())
        if (calls.length === 1) {
          throw new QoderUpstreamError(
            'transient',
            '上游信封错误: HTTP 4xx {"code":"10605"}',
            502,
            '10605',
            retryAfterMs,
            {
              isQueued: true,
              queueCount: queue.queueCount ?? 3,
              queueType: 'p3',
              retryAfterSeconds: retryAfterMs / 1000,
              ...queue.serviceAvailable === undefined ? {} : { serviceAvailable: queue.serviceAvailable },
            },
          )
        }
        options.onDelta(delta('Hello'))
      },
    } as unknown as QoderUpstreamClient
  }

  it('等满上游申报的时长后重发一次，这次不把失败交给宿主', async () => {
    const calls: number[] = []
    const failures: string[] = []
    const shim = await startShim({
      upstream: queuedThenOk(120, calls, { serviceAvailable: true }),
      onServingFailure: (_id, kind) => { failures.push(kind) },
    })
    const resp = await chat(shim, {})
    // 宿主看到的是 200（排队被插件消化掉了），而不是一次 502。
    expect(resp.status).toBe(200)
    expect(calls).toHaveLength(2)
    // 等待是**上游申报的那个时长**，不是宿主的 5 秒阶梯。
    expect(calls[1]! - calls[0]!).toBeGreaterThanOrEqual(110)
    expect(failures).toEqual([])
  })

  it('serviceAvailable 缺席时照旧等：不推断「整体不可用」', async () => {
    const calls: number[] = []
    const shim = await startShim({ upstream: queuedThenOk(120, calls) })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(200)
    expect(calls).toHaveLength(2)
  })

  // issue #30：`isQueued: true` + `serviceAvailable: false` 不是「排队」。
  // 队列里一个人都没有（`queueCount: 0`），那 30 秒只是下次探活的最早时间，
  // 等它不会让请求前进一步；而 `queueWaited` 是请求内局部变量，宿主每次重试
  // 都是新请求 ⇒ 每轮都白等一次。
  //
  // ⚠️ **2026-12 二次修正的记录**：曾经短暂推翻过这道闸门，理由是「同一个 PAT、
  // 同一个模型在几十秒后又能正常作答，所以那 30 秒是上游会放行的最早时刻」。
  // 那个推理**不成立** —— 它只证明「上游会恢复」，没证明「**单次请求**等 30 秒
  // 有效」。实测代价：宿主 5 次重试 × 每次等 30 秒 = 150 秒以上的白等，最后仍然
  // 失败（用户只看到一个 490ms 的倒计时和一条 429）。所以闸门恢复，判据不变。
  it('上游整体拒服务（serviceAvailable: false）时不等，原样交给宿主', async () => {
    const calls: number[] = []
    const failures: string[] = []
    const shim = await startShim({
      upstream: limitedUpstream(calls, { queueCount: 0, serviceAvailable: false }),
      onServingFailure: (_id, kind) => { failures.push(kind) },
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(429)
    // 关键：一次都没有重发，也没有把那 30 秒等掉。
    expect(calls).toHaveLength(1)
    // 失败仍然按「排队证据 + 整体不可用」交给池子（由 liveRequestProbe 记成
    // `unavailable`，而不是 `queued`）。
    expect(failures).toEqual(['rate-limited'])
  })

  it('整体限流时交给宿主的 code 仍是 rate_limit_exceeded（可重试，且不说「额度」）', async () => {
    const shim = await startShim({
      upstream: limitedUpstream([], { queueCount: 0, serviceAvailable: false }),
    })
    const resp = await chat(shim, {})
    const data = (await resp.json()) as { error: { code: string } }
    // 不等 ≠ 不可重试：code 必须让宿主的 429 阶梯接手（它才是「稍后重试」的执行者），
    // 而且**不能**是 quota_exceeded —— 那会被渲染成「额度已用尽」。
    expect(data.error.code).toBe('rate_limit_exceeded')
  })

  it('真排队（serviceAvailable: true）等一次仍失败就交回宿主，不无限等', async () => {
    // 这一档才是**该等**的：上游说「在队里、会放行」。
    const calls: number[] = []
    const upstream = {
      chatStream: async () => {
        calls.push(Date.now())
        throw new QoderUpstreamError(
          'rate-limited', 'still queued', 429, '10605', 60,
          { isQueued: true, queueCount: 5, queueType: 'p3', retryAfterSeconds: 0.06, serviceAvailable: true },
        )
      },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({ upstream, queueWaitMaxMs: 1_000 })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(429)
    // 两次：第一次排队 → 等 → 重发；第二次仍排队 ⇒ 交回宿主，**不再等**。
    expect(calls).toHaveLength(2)
  })

  it('申报值超过上限时不等待，原样交给宿主（不做「只等一半」）', async () => {
    const calls: number[] = []
    const shim = await startShim({
      // 上限压到 50ms，申报 5 秒 —— 远超上限。
      queueWaitMaxMs: 50,
      upstream: queuedThenOk(5_000, calls, { serviceAvailable: true }),
    })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(502)
    expect(calls).toHaveLength(1)
  })

  it('每个请求只等一次：连续排队就把失败交给宿主，不无限等', async () => {
    const calls: number[] = []
    const upstream = {
      chatStream: async () => {
        calls.push(Date.now())
        throw new QoderUpstreamError(
          'transient', 'still queued', 502, '10605', 60,
          { isQueued: true, queueCount: 5, retryAfterSeconds: 0.06, serviceAvailable: true },
        )
      },
    } as unknown as QoderUpstreamClient
    const shim = await startShim({ upstream, queueWaitMaxMs: 1_000 })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(502)
    // 两次：第一次排队 → 等 → 重发；第二次仍排队但额度用完 ⇒ 交回宿主。
    expect(calls).toHaveLength(2)
  })

  it('queueWaitMaxMs: 0 时完全关掉等待（退回旧行为）', async () => {
    const calls: number[] = []
    const shim = await startShim({ queueWaitMaxMs: 0, upstream: queuedThenOk(120, calls) })
    const resp = await chat(shim, {})
    expect(resp.status).toBe(502)
    expect(calls).toHaveLength(1)
  })
})

/**
 * issue #5：1.2.0 在 DSH 0.3.0-rc.2 上，所有 Web 路由答 503 admission-unavailable。
 *
 * 根因是 cordis 的 `createTraceable` 子服务改道规则：
 *   `HostConnectionService.admit()` 里读 `this.authentication` 时，proxy 会把读取
 *   改道为对**调用方 ctx** 的 `'connection.authentication'` 属性访问。插件 fiber
 *   只 inject 了 ['webServer', 'connection']，于是 cordis 抛
 *   `cannot get property "connection.authentication" without inject`。
 *   `admissionStatus()` 的 catch 把它吞成 503，`guarded` 又包住全部 10 条路由。
 *
 * 为什么 1.2.0 的 1547 条测试没拦住：所有注入测试都用 `ctx.provide('connection',
 * { admit: () => ... })` 这种**普通对象**代替真 Service —— 它没有 `symbols.tracker`，
 * `getTraceable` 直接原样返回，永远走不到 proxy 的改道逻辑。
 *
 * 本文件用**真实的 `Service` 子类**模拟两个宿主版本，走真实的 `ctx.plugin` /
 * `ctx.inject`，任何一条都必须在没有修复时变红：
 *   - 0.3.x HostConnectionService：`this.authentication = ctx['connection.authentication']`
 *     （0.2.3-alpha.1 起的真实写法）
 *   - 0.2.x HostConnectionService：没有 `connection.authentication` 服务，
 *     `admit()` 直接返回（0.2.0-rc.1 ~ 0.2.2-rc.5 的真实写法）
 *
 * 同时钉住**门禁不丢**：拒绝（401/403）照原样转达、抛错仍 fail closed 成 503。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Context, Service } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import * as Qoder from '../src/index.ts'

type AuthVerdict = { peer: { id: string } } | { rejection: 401 | 403 } | 'throw'
let authVerdict: AuthVerdict = { peer: { id: 'peer-real' } }

/** 0.3.0-rc.2 宿主（cordis 4.2.0）：真实的 `connection.authentication` 子服务 + HostConnectionService。 */
class ConnectionAuthentication extends Service {
  constructor(ctx: Context) {
    super(ctx, 'connection.authentication')
  }
  authenticate(): { peer: { id: string } } | { rejection: 401 | 403 } {
    if (authVerdict === 'throw') throw new Error('auth provider exploded')
    return authVerdict
  }
}

/** 0.3.x 的 HostConnectionService：`admit()` 读 `this.authentication`（真实写法）。 */
class HostConnectionService extends Service {
  readonly authentication: ConnectionAuthentication
  constructor(ctx: Context) {
    super(ctx, 'connection')
    this.authentication = ctx['connection.authentication' as keyof Context] as unknown as ConnectionAuthentication
  }
  admit(_request: unknown): { peer: { id: string } } | { rejection: 401 | 403 } {
    return this.authentication.authenticate()
  }
}

/** 0.2.x 的 HostConnectionService：没有 `this.authentication`，直接返回。 */
class OldHostConnectionService extends Service {
  constructor(ctx: Context) {
    super(ctx, 'connection')
  }
  admit(_request: unknown): { peer: { id: string } } | { rejection: 401 | 403 } {
    if (authVerdict === 'throw') throw new Error('old auth exploded')
    return authVerdict
  }
}

/** 最少实现的 settings service（插件 inject ['llm','settings']）。 */
class MemorySettings extends Service {
  readonly writable = true
  constructor(ctx: Context) {
    super(ctx, 'settings')
  }
  describe(): unknown[] {
    return []
  }
}

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!()
  authVerdict = { peer: { id: 'peer-real' } }
})

async function mountHost(shape: '0.3.x' | '0.2.x'): Promise<{ routes: Array<{ path: string, handler: (req: unknown, res: unknown) => unknown }> }> {
  const routes: Array<{ path: string, handler: (req: unknown, res: unknown) => unknown }> = []
  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })

  // 宿主 llm 运行时与设置（插件 apply 需要）
  await ctx.plugin(LlmRuntime)
  await ctx.plugin(MemorySettings)

  // 模拟宿主 dsh-client-connection 的 apply：先在其上建立 connection 服务。
  ctx.plugin({
    name: 'host-client-connection',
    inject: [],
    apply(root: Context) {
      if (shape === '0.3.x') {
        new ConnectionAuthentication(root)
        root.inject(['connection.authentication'], (c) => {
          new HostConnectionService(c)
        })
      } else {
        new OldHostConnectionService(root)
      }
    },
  })

  // 假的 webServer：只记录注册的路由
  ctx.provide('webServer', {
    register: (entry: { path: string, handler: (req: unknown, res: unknown) => unknown }) => {
      routes.push(entry)
      return () => {}
    },
  } as never)

  // 直接调插件 apply（与现有 index.spec.ts 同款；真实加载时是 ctx.plugin）。
  Qoder.apply(ctx, { regions: {} } as unknown as Qoder.Config)

  // 等路由注册落地（apply 内部有 await 链）
  const deadline = Date.now() + 10_000
  while (routes.length === 0 && Date.now() < deadline) await new Promise(r => setTimeout(r, 25))
  return { routes }
}

function fakeRes(): { node: Record<string, unknown>, status: () => number, body: () => string } {
  let code = 0
  let payload = ''
  const node: Record<string, unknown> = {
    statusCode: 0,
    setHeader: () => {},
    end(chunk?: unknown) { if (chunk !== undefined) payload = String(chunk); node.writableEnded = true },
    writeHead(c: number) { code = c; node.statusCode = c },
    writableEnded: false,
    destroyed: false,
  }
  return { node, status: () => code, body: () => payload }
}

async function callUsage(routes: Array<{ path: string, handler: (req: unknown, res: unknown) => unknown }>): Promise<{ status: number, body: string }> {
  const usage = routes.find(r => r.path.endsWith('/usage'))!
  const res = fakeRes()
  await usage.handler({ method: 'GET', url: `${usage.path}?region=cn&detail=fast`, headers: {} }, res.node)
  return { status: res.status(), body: res.body() }
}

describe('issue #5：路由准入必须在真实 cordis 服务代理下工作', () => {
  it('0.3.x（HostConnectionService 读 this.authentication）：/usage 不返回 503', async () => {
    const { routes } = await mountHost('0.3.x')
    expect(routes.length, '路由一条都没注册').toBeGreaterThan(0)
    const { status } = await callUsage(routes)
    expect(status, 'issue #5：0.3.x 上路由被 admission 的 catch 吞成 503').not.toBe(503)
  })

  it('0.2.x（没有 connection.authentication 服务）：路由照常注册且 /usage 不返回 503', async () => {
    const { routes } = await mountHost('0.2.x')
    expect(routes.length, '0.2.x 上路由一条都没注册（条件注入没兜住）').toBeGreaterThan(0)
    const { status } = await callUsage(routes)
    expect(status).not.toBe(503)
  })
})

describe('门禁仍然生效（修 issue #5 不能把门弄丢）', () => {
  it('0.3.x：宿主拒绝（401）照原样转达，不落到 handler', async () => {
    authVerdict = { rejection: 401 }
    const { routes } = await mountHost('0.3.x')
    const all = routes
    expect(all.length).toBeGreaterThan(0)
    for (const entry of all) {
      const res = fakeRes()
      await entry.handler({ method: 'GET', url: `${entry.path}?region=cn&detail=fast`, headers: {} }, res.node)
      expect(res.status(), `路径 ${entry.path} 没被门禁拦住`).toBe(401)
    }
  })

  it('0.3.x：宿主拒绝（403）照原样转达', async () => {
    authVerdict = { rejection: 403 }
    const { routes } = await mountHost('0.3.x')
    const { status } = await callUsage(routes)
    expect(status).toBe(403)
  })

  it('0.3.x：admit 抛错时 fail closed 成 503，不放行', async () => {
    authVerdict = 'throw'
    const { routes } = await mountHost('0.3.x')
    const { status } = await callUsage(routes)
    expect(status).toBe(503)
  })

  it('0.2.x：宿主的 admit 拒绝同样照原样转达', async () => {
    authVerdict = { rejection: 403 }
    const { routes } = await mountHost('0.2.x')
    const { status } = await callUsage(routes)
    expect(status).toBe(403)
  })
})

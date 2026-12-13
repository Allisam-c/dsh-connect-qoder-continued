import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'

/**
 * 真 `SlotCore`：从宿主**注入给浏览器的那份 bundle** 里取出来。
 *
 * 0.3.0-rc.1 把 `@deepseek-ai/dsh-client-ui-slots` 的根入口换成了 host 侧的空
 * `apply()` stub —— 它自己的注释写着「The package's exports are its `/client`
 * subpath」。核心类从此只活在 `lib/client.js` 那段
 * `window.__ModuleLoader__.load({ id, factory })` 里，而 `package.json` 的 `types`
 * 仍指向 client 的 `.d.ts`。于是 `import { SlotCore } from
 * '@deepseek-ai/dsh-client-ui-slots'` 在 Node 里**类型过、运行炸**
 * （`SlotCore is not a constructor`）：0.2.2 线根入口就是核心类本体，那行 import
 * 一直有效，升级到 0.3.0 才断。
 *
 * 这里不绕过宿主协议，而是照着浏览器那次执行喂回去：假一个 `__ModuleLoader__`，
 * 接住 `factory` 的返回值。那份 bundle 零 `require`、零浏览器 API（只有顶上那一次
 * `window.__ModuleLoader__` 访问），所以在 node 环境跑的就是线上同一份代码。
 *
 * 「用真 core」这条不能让步：这两份用例要钉的是**宿主的槽基数**（`single` 会静默
 * 吃掉第二条注册，`keyed` 会拒绝无 key 的第一条），换成手写替身就只是在自己骗自己。
 */
const bundle = readFileSync(
  createRequire(import.meta.url).resolve('@deepseek-ai/dsh-client-ui-slots/client'),
  'utf8',
)

/** bundle 的 `module.exports`，即宿主在浏览器里拿到的那份命名空间。 */
type SlotsBundle = typeof import('@deepseek-ai/dsh-client-ui-slots')

function loadHostBundle(): SlotsBundle {
  let loaded: SlotsBundle | undefined
  new Function('window', bundle)({
    __ModuleLoader__: {
      load: ({ factory }: {
        id: string
        factory: (require: (id: string) => never) => unknown
      }) => {
        loaded = factory((id: string) => {
          throw new Error(`slots bundle unexpectedly requires "${id}"`)
        }) as SlotsBundle
      },
    },
  })
  if (loaded === undefined) {
    throw new Error('slots bundle did not register with __ModuleLoader__')
  }
  return loaded
}

export const SlotCore = loadHostBundle().SlotCore

# 市场收录目录（Awesome DSH Plugin Submission）

本目录存放本项目提交到 [Awesome DSH Plugin](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin) 注册表的**草稿**。正式提交以 PR 形式存在于该仓库，本目录是本地镜像与操作说明。

> ⚠️ **本分支的收录状态与上游不同**：上游 `dingminhua/dsh-connect-qoder` **已被收录**
> （条目 `dingminhua__dsh-connect-qoder.yml`，PR #7229，2026-10-17 合并）。本分支是
> **另一个条目** —— 注册表按 `owner__repo` 建条目，而本分支的仓库地址不同。
> 两条条目描述的是**同一份代码的不同发布线**，描述里已互相说明。

## 当前状态

- **正式提交**：⏳ **未提交**。本分支的仓库刚建立，需要先满足注册表的前置条件
  （创建满 1 天、已发布到 npm、带 `dsh-plugin` topic、活跃维护）。上游那条已收录的
  条目**不受影响** —— 它指向的是上游仓库与上游 npm 包，仍可正常安装。
- **条目 yml**：`Allisam-c__dsh-connect-qoder-continued.yml`。描述里说明了这是
  `dingminhua/dsh-connect-qoder`（MIT）的**社区续维护分支** —— 注册表的评审会逐条
  对照代码核对，**说清来源比含糊其辞更重要**。
- **npm 包名**：`dsh-connect-qoder-continued`（**无作用域**）。上游是
  `@dmh2002/dsh-connect-qoder`。两个包名都未被占用，可并存安装。
- **与上游的标识关系**：本分支的 Loader entry id / 设置命名空间 / `/plugins/…` 路由
  前缀**都是** `dsh-connect-qoder-continued`，与上游的 `dsh-connect-qoder` **不同** ——
  所以两版可以并存，互不干扰（详见仓库根目录 README 的「从原版迁移」一节）。
- **上游的版本沿革**（本分支继承自它）：首发 `0.3.0`（2026-10-12）→ `0.4.x` / `0.5.x`
  （全部是修错与对齐同族）→ **`1.0.0`**（2026-10-17，标记稳定期）→ `1.1.x`（适配
  DSH 0.2.1 线 + 账号池三项修复）→ **`1.2.0` / `1.2.1`**（换号可见性、账号选择框搬进
  设置区、后台积分读走合流）→ … → **`1.27.1`**（2026-11-20，最后一版）。**本分支从
  `1.0.0` 重新起算**，是一条独立于上游的发布线。
- **前置要求**（依据 [contributing.md](https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/blob/main/contributing.md)）：
  - [x] 仓库 `package.json` 声明 `dsh.bundle` manifest（`dsh.bundle.patch: ./cordis.patch.yml`）
  - [x] 已发布到 npm（`dsh-connect-qoder-continued@1.0.1`，2026-12-09，OIDC 直发；条目里**不要手写 `npm:` 键**，会被校验拒绝 —— 映射由 registry 从包的 `repository` 字段自动采集）
  - [x] 仓库打了 `dsh-plugin` topic（已同时带 `dsh-plugin-market` / `dsh-plugins` / `deepseek-harness` / `qoder` / `model`）
  - [ ] 仓库创建满 1 天（2026-12-09 00:53 UTC 创建，**2026-12-10 08:53 北京时间**后提交才过 CI）
- **截图**：声明在**本项目自己仓库**根目录的 [`screenshots.json`](../screenshots.json)（六张实机图：设置卡片 / 积分卡 / 模型管理 / 活动徽章 / composer 积分 / 模型选择器）

## 与上游条目的区别（提 PR 时要写进 body）

注册表里已有两条相关条目：

| 条目 | 状态 | 说明 |
| --- | --- | --- |
| `dingminhua__dsh-connect-qoder.yml` | ✅ 已收录 | 上游停更版，npm `@dmh2002/dsh-connect-qoder` |
| `eghrhegpe__dsh-connect-qoder.yml` | ✅ 已收录 | 另一条技术路线：读**本机 Qoder 桌面端登录态**、零配置，npm `@eghrhegpe/dsh-connect-qoder` |

本分支（第三条）：

- 是**上游那条的续维护分支**，不是另一条实现 —— 凭据仍走**官方 PAT**
  （`pt-…` → jobToken → cosy 签名会话），**不读不写**桌面端本地登录文件；
- 保留上游的全部能力：多账号池（PAT vault）+ 一键签到 + 一键测试 + 自动换号、
  逐模型的上游思考档位与上下文档位选择、活动瓦片、composer 积分读数、命令行诊断；
- **与上游的不同**：标识全部独立（两版可并存），且在原版停更后继续跟进上游协议变动。

评审对重复条目的规则是「谁更好」而非先来后后；描述不同、来源关系已写清即可。

## 收录目录规范

- 每个插件一个 YAML：`data/plugins/<owner>__<repo>.yml`
- 字段：
  - `url`：与仓库地址**完全一致**
  - `name`：`owner/repo`
  - `category`：有效值之一（本项目为 `model`）
  - `description.en`：必填，一行，以句号结尾；含 `: ` 必须加引号
  - `description.zh`：可选，维护者会补
- **描述必须属实**：它会被当作对插件的声明，与代码逐条核对（写「46 个工具」就得真有 46 个）。只说功能，不带最高级形容词与营销词——夸大是让好插件被打回的头号原因。
- 硬性要求：`dsh.bundle` manifest（**只声明 `dsh.client` 会被直接打回**）、仓库有真实可用的代码、创建满 1 天、活跃维护、带 `dsh-plugin` topic。
- 红线：纯聚合包不收（收插件不收 bundle）；依赖必须解析到原作者仓库或其 npm 包；PR 不得动别人的条目。
- README（`README.md` / `README.zh.md`）由脚本生成，**不要手工编辑**；改 YAML 后执行：
  ```sh
  npm ci
  node scripts/generate-readme.mjs
  ```
- 一个 PR 最多收录 3 条；只改自己的条目。

## 更新步骤（改条目内容时）

1. 修改本目录的 `Allisam-c__dsh-connect-qoder-continued.yml` 草稿
2. 在 fork 分支上同步修改 `data/plugins/Allisam-c__dsh-connect-qoder-continued.yml`
3. 重新生成 README（见上）
4. 推送，PR 自动重跑 CI

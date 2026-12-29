<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/latent-wordmark-dark.svg">
    <img src="docs/images/latent-wordmark.svg" alt="Latent — 显影" width="420">
  </picture>
</p>

<p align="center">
  <b>把碎片，补全成完整的想法。</b><br>
  记下那句没说完的话。显影帮你复原它，标出它猜了什么，验证它能验证的，再编译成你可以动手的东西。
</p>

<p align="center">
  <a href="https://github.com/HugoXK/latent/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/HugoXK/latent/actions/workflows/ci.yml/badge.svg?branch=main"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-Apache_2.0-green"></a>
  <img alt="Node" src="https://img.shields.io/badge/node-%E2%89%A522.9-339933?logo=node.js&logoColor=white">
  <img alt="Schemas" src="https://img.shields.io/badge/schemas-JSON%20Schema%202020--12-6e7781">
  <a href="https://github.com/HugoXK/latent/releases"><img alt="Release" src="https://img.shields.io/github/v/release/HugoXK/latent?label=release"></a>
  <img alt="Status" src="https://img.shields.io/badge/status-alpha-orange">
</p>

<p align="center"><a href="README.md">English</a> | 中文 · <a href="docs/vision.md">愿景</a> · <a href="docs/architecture.md">架构</a> · <a href="docs/prior-art.md">已有工作</a></p>

---

> **状态：** alpha，并且把「alpha」具体说清楚。最新已发布版本是 [`v0.3.0`](https://github.com/HugoXK/latent/releases)，`main` 上是接下来要发的内容。现在存在的是一个可运行的垂直切片：核心状态机、陈述台账、闸门引擎、简报编译器、信息增益访谈器、SQLite 存储、CLI、Fastify API、无需构建的控制台，以及四个垂直 pack（iGEM、科研开题、创业、基金）。复原器默认是确定性模板，**不是模型**；模型适配器随包提供、按需开启（`LATENT_RECONSTRUCTOR=model` 加 `LATENT_MODEL_BASE_URL`、`LATENT_MODEL_API_KEY`、`LATENT_MODEL_NAME`，`LATENT_MODEL_REPLAY=1` 为离线回放）。非 iGEM pack 结构完整，但尚未经过领域专家评审；`v0.3` 的评估退出条件**尚未达成**，见[评估](#评估)。这里不宣称生产级 agent；Schema 与决策记录仍是运行时必须遵守的契约。

**显影（Latent）是一个证据驱动的想法开发平台，不是想法生成器。** 大多数工具优化“产出更多文本”；显影优化的是一个人在半成品想法出现之后真正需要的东西：**一个看得见、问得动、测得了、能动手的版本。**

你醒来只记得三个关键词。显影给你三个候选复原，列出它不得不做的假设，给出每个版本的置信度，告诉你哪个问题最能快速消除不确定性，最后编译成一页纸的简报，交给一个人或一个 agent。

## 目录

- [为什么是显影](#为什么是显影)
- [它是什么](#它是什么)
- [它不是什么](#它不是什么)
- [核心闭环](#核心闭环)
- [五个原语](#五个原语)
- [它如何工作](#它如何工作)
- [快速开始](#快速开始)
- [想法工作台](#想法工作台)
- [部署](#部署)
- [设计原则](#设计原则)
- [垂直场景](#垂直场景)
- [已有工作与证据](#已有工作与证据)
- [评估](#评估)
- [仓库结构](#仓库结构)
- [路线图](#路线图)
- [安全与隐私](#安全与隐私)
- [FAQ](#faq)
- [贡献](#贡献)
- [许可证](#许可证)
- [构建于](#构建于)

## 为什么是显影

实现正在变便宜。现在稀缺的是四件事：**把想法说清、判断值不值得、验证真假、以及把它做完。**

- 脑子里的碎片还不是想法：没有边界，没有假设，没有测试。
- 通用模型会很乐意替你编出缺失的部分，并且不告诉你它编了。
- 笔记软件会把碎片永远存着，但从不替你发展它。
- 自主 agent 会带着一个你从未批准的猜测一路狂奔。

显影就是为了补上这段差距。名字来自胶片的**潜影**：按下快门之后，影像已经在底片上，只是肉眼看不见，直到显影液让它浮现。想法也是这样。我们要做的不是另造一张图，而是把已经存在的那张显出来，并且诚实地保留颗粒感。

- 中文主张：**不替你造，只帮你显。**
- 英文主张：**Don't generate. Develop.**

命名决策、候选名和备选方案见 [docs/decisions/0001-name.md](docs/decisions/0001-name.md)。

## 它是什么

- 一个**捕获优先**的工作区：文字、语音、图片、链接、草图。
- 一个**复原引擎**：把不完整的想法变成少量显式假设，每个假设都带假设台账和置信度。
- 一个**访谈器**：按期望信息增益提问；未回答的 blocking 约束会阻止进入验证。
- 一个**证据台账**：每条陈述要么有来源，要么标为推断，要么标为未知。没有陈述会悄悄变成事实。
- 一组**闸门**：证伪条件、对照、go/no-go 规则，人可以逐条检查并决定。
- 一个**编译器**：输出一页纸简报，或一份可执行规格，交给一个人、一个 coding agent 或一个研究团队。
- 一份**纵向记忆**：记录你相信过什么、做成了什么、结果如何，让下一个想法从你的品味出发，而不是从模型的平均值出发。

## 它不是什么

- **不是想法工厂。** 目标不是更多想法，而是被更好地发展的想法。
- **不是套了模板的聊天机器人。** 台账、闸门和溯源才是产品；文字只是输出。
- **不是自主决策者。** 显影只提议；任何改变范围、花费、安全或发布的闸门都由人批准。
- **不是代码执行器。** 它为运行时编译规格，不执行你的仓库。
- **不是领域专家的替代品。** 在高风险垂直场景里，它是研究与结构化工具，人始终是署名评审者。

## 核心闭环

```mermaid
flowchart LR
  C[捕获] --> D[复原]
  D --> I[孵化]
  I --> V[验证]
  V --> P[编译]
  P --> L[学习]
  L -. 反馈品味与校准 .-> D
  V -. 闸门不过：缩范围 / 换方案 / 搁置 .-> D
```

1. **捕获** —— 一次按键、一段语音。结构可选。
2. **复原** —— 复原成 1–3 个假设；列出每一个假设；问那个期望信息增益最高的问题。
3. **孵化** —— 后台 agent 把碎片与新证据、旧碎片、彼此连接起来。想法允许等待。
4. **验证** —— 检索来源、做便宜实验、红队攻击机制，用证伪条件和备用方案给每个闸门打分。
5. **编译** —— 输出简报或规格，带数字、单位、条件、风险和明确的“还没搞清”。
6. **学习** —— 记录什么被批准、什么失败、为什么；用结果校准下一次复原。

## 五个原语

每个垂直场景都是同一组对象的配置。它们以 JSON Schema 版本化，放在 [`data/schemas/`](data/schemas/)。

| 原语 | 承载什么 | 为什么存在 |
|---|---|---|
| **Fragment（碎片）** | 原始捕获：文字、语音、图片、链接、草图，带来源。 | 想法先于结构到达；捕获不能要求结构。 |
| **Idea（想法）** | 假设、假设台账、开放问题、状态、版本。 | 可以被发展、搁置、杀掉或提升的基本单位。 |
| **Claim（陈述）** | 带数值、单位、条件、来源、状态、置信度的陈述。 | 把“已知”和“模型猜的”分开。 |
| **Gate（闸门）** | 证伪条件、对照、证据、go/no-go 决策。 | 让“值不值得做”可检查，而不是靠修辞。 |
| **Brief（简报）** | 编译后的一页纸或一份规格，带风险和未知。 | 交给一个人、一个 coding agent 或一个研究团队。 |

置信度遵循垂直场景的证据刻度。在 iGEM 里是 `A`（同行评议表征数据）、`B`（只有 Registry 或队伍 wiki 数据）、`C`（只有序列，无功能数据）。`C` 类组件按“必须自己重做表征”预算，绝不按“直接可用”预算。详见 [docs/vertical-igem.md](docs/vertical-igem.md)。

## 它如何工作

```mermaid
flowchart TB
  subgraph 客户端
    UI[Web / CLI / bot]
  end
  subgraph 核心
    ORCH[编排器<br/>状态机]
    INT[访谈器<br/>约束抽取]
    DEV[复原器<br/>多假设重建]
    INC[孵化器<br/>后台 agent]
    LED[陈述台账<br/>+ 校验器]
    NOV[新颖性图谱<br/>+ 撞车检查]
    GATE[闸门引擎]
    COMP[简报 / 规格编译器]
    MEM[记忆<br/>想法图谱 + 品味]
  end
  subgraph 适配器
    MODEL[模型提供方]
    SEARCH[检索 / 搜索]
    RUNTIME[运行时<br/>FlyBot]
    EVOLVE[演化器<br/>AgentDescent]
    CAL[校准器<br/>Janus 式台账]
    RESEARCH[研究工具<br/>ScienceDiscovery]
  end
  UI --> ORCH
  ORCH --> INT & DEV & INC & GATE & COMP
  INT & DEV & GATE --> LED
  DEV --> NOV
  LED --> COMP
  ORCH --> MEM
  ORCH -. 端口 .-> MODEL & SEARCH & RUNTIME & EVOLVE & CAL & RESEARCH
```

核心是**状态机**，不是提示词链。每次状态转移都有退出条件，每个产物都有版本，每条陈述都能追溯到来源，或者被明确标为 `unknown`。完整设计、信任边界和失败模式见 [docs/architecture.md](docs/architecture.md)。

## 快速开始

依赖：**Node 22.9+** 与 **pnpm 11+**。存储使用 `node:sqlite`，因此必须 Node 22.9+。运行显影本身**不需要** Python；仓库的 CI 会用它跑 `.github/scripts/` 下的闸门脚本，以及 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 里 `spec` job 的内联检查——schema metaschema 校验、本地链接与必需文件。

```sh
git clone https://github.com/HugoXK/latent.git
cd latent
pnpm install

# 检查每个 schema 文件能被解析。这只是 JSON 语法检查，不是 schema 校验，标准库
# 也只能做到这一步。CI 做得更多：`spec` job 会断言每个文件声明的是 2020-12 方言，
# 并用 `jsonschema` 对照 metaschema 校验。
python3 - <<'PY'
import glob, json
for path in glob.glob("data/schemas/*.schema.json"):
    with open(path, encoding="utf-8") as fh:
        json.load(fh)
    print("ok", path)
PY

# 本地闸门：类型检查、全部测试，以及文档 anchor 自检。
# CI 会在此之上再加 `spec` job 的 schema 与本地链接检查。
pnpm check

# 离线垂直切片：碎片 -> 复原 -> 确认 -> 闸门 -> 简报
export LATENT_DB_PATH=/tmp/latent-demo.sqlite
pnpm latent capture "用土壤菌群做重金属现场检测，但读出还不清楚"
pnpm latent develop <fragment-id>
pnpm latent ask <idea-id>                    # 下一个期望信息增益最高的问题
pnpm latent interview <idea-id>              # 逐题问完剩余约束，每条答案立即保存
pnpm latent answer <idea-id> lab.bsl 1       # 回答一个 blocking 约束
pnpm latent constraints <idea-id>            # 还有哪些未知或 blocking
pnpm latent confirm <idea-id> --all          # 人的决定，写入审计
pnpm latent decide <idea-id> --all pass --reason "设计伙伴试点"
pnpm latent brief <idea-id>                  # 约束/闸门/假设未过时拒绝编译

# 证据。在你真正读过的来源支持之前，claim 一直是 `inferred`：这是通往
# `verified` 的唯一路径，无论判定结果如何，校验器都会给出原因。
pnpm latent ledger export <idea-id>          # 每条 claim 以及它依据什么
pnpm latent claim add-source <idea-id> <claim-id> --kind paper \
  --url https://example.org/study --span "你读到的那句原文"
pnpm latent claim verify <idea-id> <claim-id>  # 重新判定已附加的来源

pnpm latent memory search "biosensor"        # 搜索碎片与想法
pnpm latent memory connect <fragment-id> <idea-id>  # 解释连接路径
pnpm latent memory export                    # 开放 JSON 图谱；删除在仍被引用时拒绝
pnpm latent memory import memory.json        # 从导出恢复边；节点只校验、不创建
pnpm latent novelty check <candidate.json>   # 碰撞报告；需要你自己写的 candidate 文件
```

CLI 契约见 [docs/api.md](docs/api.md)。本地 job 队列可用
`latent job list [--status <status>] [--limit N] [--json]` 读取，最新的在前。
默认复原器是确定性模板，目的是让管道在没有模型提供方时也能测试。未注入 existence provider 时，brief 的 `existence` 校验保持 `skipped`；CLI 的 `--existence-fixture` 仅用于测试。

`latent export <idea-id> --out <dir>` 把便携包（`manifest.json`、`idea.json`、`claims.json`、
`gates.json`，以及编译成功时的 `brief.md`/`spec.json`）写入一个已存在的空目录。

### 使用模型

`ModelReconstructor` 实现同一端口，兼容 OpenAI 的 chat-completions：

```sh
export LATENT_RECONSTRUCTOR=model
export LATENT_MODEL_BASE_URL=https://api.openai.com/v1
export LATENT_MODEL_API_KEY=...
export LATENT_MODEL_NAME=...
# 私人碎片默认拒绝发送，需要显式开启：
export LATENT_MODEL_SEND_PRIVATE=true
pnpm latent develop <fragment-id>
```

适配器强制严格契约：三个 variant、假设与 claim 非空、claim 只能是 `inferred`/`unknown`、`confidence_basis` 只能是 `"C"`。模型给出 `verified` 会被拒绝并要求修复一次；第二次失败就停止任务，不会静默回退到模板。模型不是来源；只有真实来源支持时，台账才会升级 claim。

### 花费上限

模型调用要花钱，所以适配器在发送前先估价，并记录实际花费：

| 变量 | 含义 | 默认 |
|---|---|---|
| `LATENT_MAX_TOKENS` | 每次调用作为 `max_tokens` 发送的输出上限 | `2048` |
| `LATENT_JOB_BUDGET_CNY` | 单个 job 的硬上限（默认为一个 fragment id；调用方可传 `jobId`），需要两个单价才能生效 | 未设置：不设上限 |
| `LATENT_DAILY_BUDGET_CNY` | 每个 UTC 自然日的硬上限，需要两个单价才能生效 | 未设置：不设上限 |
| `LATENT_PRICE_INPUT_CNY_PER_1K` | 每 1000 输入 token 的单价 | 未设置：记为 `usage.unpriced` |
| `LATENT_PRICE_OUTPUT_CNY_PER_1K` | 每 1000 输出 token 的单价 | 未设置：记为 `usage.unpriced` |

估价 = `max_tokens` 按输出单价 + prompt 与 system message 的全部字符按每字符 1
token 计（BPE 下偏保守：一个 CJK 字符约等于一个 token）。检查与预留放在同一把锁
里，在途调用计入已预留花费，因此两个并发调用不会同时挤进同一个上限；请求在发出
**之前**定价，超限会记 `budget.exceeded` 事件并抛 `MODEL_BUDGET_EXCEEDED`。每一个有价的响应——无论被接受、被拒绝还是被截断，解析失败同样要花钱——都追加一行
`model_usage`（token 数、CNY 花费与 `outcome`），CLI 与 API 可按 job、按日查询；
因此上限约束的是花费，而不是被接受的花费。
只设置一个单价属于配置错误；只设上限却没有两个单价同样属于配置错误——无法执行的
上限在启动时就被拒绝，而不是静默地一分钱都不拦。两个单价都不设置时仍然记录 token，
但 `cost_cny: 0` 并记 `usage.unpriced` 事件；已配置单价而 provider 没有返回
`usage` 时，按调用前估价计入并记 `usage.missing` 事件——空账本不会被伪装成免费。
`finish_reason: "length"` 视为 `MODEL_OUTPUT_TRUNCATED`：不解析、不落库半截 JSON，
并记 `model.truncated` 事件。要批准一次超预算的运行，调高上限后重跑；没有让模型
自己决定花钱的 flag。

建议按这个顺序读规格：

1. [docs/vision.md](docs/vision.md) —— 问题与论点。
2. [docs/architecture.md](docs/architecture.md) —— 组件、状态机、端口。
3. [docs/prior-art.md](docs/prior-art.md) —— 已有工作，以及为什么不一样。
4. [docs/vertical-igem.md](docs/vertical-igem.md) —— 第一个端到端垂直场景。
5. [docs/roadmap.md](docs/roadmap.md) —— 接下来做什么，怎么判定。

## 想法工作台

按[登录与部署说明](docs/decisions/0108-github-workspaces.md)设置环境变量
`LATENT_GITHUB_CLIENT_ID` 和 `LATENT_GITHUB_CLIENT_SECRET`，运行 `pnpm dev`，
打开 http://127.0.0.1:4310/ui 。本机 GitHub OAuth 回调地址为
`http://127.0.0.1:4310/auth/callback`。未设置 GitHub 配置时，可用
`LATENT_AUTH=off LATENT_DB_PATH=:memory: pnpm dev` 在本机临时体验，退出后数据清空。

写下一句话，或选择示例再修改。选好项目类型后比较方向，回答关键问题，补充证据，
核对审核条件后生成简报。在右上角工作区菜单里创建团队，填写已登录本站的成员的
GitHub 数字 ID 发出邀请。对方在同一菜单里接受邀请后，可查看和编辑团队全部内容。
GitHub 工作区默认使用模板。配置模型服务后，设置 `LATENT_RECONSTRUCTOR=model`，
在 `LATENT_MODEL_WORKSPACES` 中用逗号列出获准使用模型的工作区 ID（如
`personal_123`，团队 ID 见工作区菜单）。个人空间还需设置
`LATENT_MODEL_SEND_PRIVATE=true`。发送想法前会请用户确认。预算按工作区分别计算。

页面会向服务器询问这次解读由什么产生（`GET /v1/runtime`）。确定性模板启用时，
曝光区会明确说明这一点，每个置信度都标为占位值，不再绘制置信度条：模板解读是
脚手架，不是模型分析。如果模型引擎通过 `LATENT_MODEL_REPLAY=1` 回放已记录的回答，
`engine.mode` 仍然是 `"model"`，另外置 `engine.replay: true`；页面同样显示脚手架
提示，并标为**模型回放**，而不是普通的模型标签。台账里的每条主张都可以附加一个人真正读过的来源（类型、链接、标题和原句），
走 CLI 使用的同一条附加路由；页面会显示这条主张是被提升、被反驳、仍未支持还是未
改变，并给出校验器的原因和结果对应的那条主张。**重新检查来源** 会重新判定已经
附加的来源。

捕获表单先选场景：**iGEM 赛季**、**科研开题**、**创业验证** 或 **基金申请**。pack
记录在 idea 上，因此同一个 store 可以同时容纳四种场景，每个 idea 保留自己的访谈、
闸门和简报模板。iGEM 的计划页还提供元件规划器（复用 / 重新表征 / 构建）和一条
明确标注为 *illustrative* 的赛季时间线——它由任务模板模拟，不是真实赛季的预测。

在 Compile 之前，页面会列出编译器将拒绝的原因——未回答的 blocking 问题、高风险的
未确认假设、unsupported 或 contradicted 的 claim、仍未通过的硬 gate，以及坍缩成
一个答案的三种读法——并让每一条跳到能清除它的位置。已编译的简报如果被之后的
idea 版本、gate 决定或 claim 复核变得过时，会显示警告。

所有请求都走文档里的 `/v1` 路由——`fragments`、`ideas`、包含 `brief` 和
`next_question` 的 idea bundle、`/v1/verticals`，以及只读的
`/v1/ideas/{id}/plan` 投影。页面发送 `default-src 'self'`，不从别处加载字体
或脚本，键盘可完整操作，在 375 px 下依然可用，并尊重
`prefers-reduced-motion`。当前选中的 frame 写在 URL hash 里，刷新不会丢。

界面是双语的：**中 / EN** 控件会重写界面文案，并把 `<html lang>` 设为
`zh-Hans` 或 `en`；假设、前提和简报正文仍保持碎片本身的语言。主题控件提供
**跟随系统**、**浅色** 和 **深色**；两个选择都会持久化，`/assets/boot.js`
在首次绘制前应用它们，刷新时不会先闪出错误的配色。

浏览器已移除令牌输入。原有 API 仍可单独运行，旧数据保留在原数据库中。

## 部署

以下说明适用于未配置 GitHub 的原有 API。

`pnpm dev` 是回环工具。共享实例见 [`deploy/`](deploy/README.md)：compose 文件、
Caddy TLS 反向代理和持久化 SQLite 卷。非回环绑定需要三个变量——`LATENT_HOST`、
`LATENT_AUTH_TOKEN` 和 `LATENT_ALLOWED_HOSTS`；缺少后两个时进程会在启动阶段退出。
token 必须**至少 43 个字符、且估计熵至少 128 bit**，否则以 `AUTH_TOKEN_WEAK` 拒绝；
`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`
生成的就是能通过的一个。

当前部署刻意保持**单租户**：一个共享 token、一个 store、没有账号体系，也没有按调用者
隔离（#580）。设置 `LATENT_STORE_KEK` 时存储载荷与采集的媒体 blob 才静态加密（#168、#454、#582），否则 SQLite 文件和媒体目录都是明文；模型提供方密钥只从环境读取、不落库。

## 设计原则

1. **无源不写。** 没有来源的陈述只能是 `inferred` 或 `unknown`；绝不用通顺的句子盖住空白。
2. **假设是一等公民。** 每次复原都列出它不得不编的东西；用户可以确认、纠正或删除每一条。
3. **置信度要被校准，而不是被宣称。** 记录预测置信度与真实结果，宁可 `defer`，也不要一个没有证据的自信答案。
4. **人做决定。** 模型提议；任何改变范围、花费、安全或发布的事情都由人批准。
5. **反同质化。** 强制多 persona、跨域和对抗性通道。LLM 想法在集合层面可测量地更不多样。
6. **本地优先、隐私优先。** 想法是最敏感的数据。导出是核心功能；设置 `LATENT_STORE_KEK` 时存储载荷与采集的媒体 blob 才静态加密（#168、#582），服务端日志会脱敏凭证与内容字段（#205）。未设置密钥时数据库与媒体目录都是明文，本页如实说明。
7. **端口，而非依赖。** 运行时、模型、搜索、演化、校准都是适配器；核心不绑定任何一家。

每条原则的理由见 [docs/vision.md](docs/vision.md) 与 [docs/decisions/](docs/decisions/) 下的 ADR。

## 垂直场景

核心与领域无关；一个垂直场景提供访谈变量、证据刻度、闸门和编译模板。

| 垂直场景 | 状态 | 它增加什么 |
|---|---|---|
| **iGEM 选题** | 已实现（`v0.2`） | 硬件约束（BSL、设备、预算、学期）、Registry/parts 审查、A/B/C 证据、DBTL 可行性、奖牌策略、元件规划器、赛季时间线 |
| 科研开题 | pack 已实现；待领域专家评审 | 可证伪问题、领域、既有工作、方法、数据、伦理、验证与报告闸门 |
| 创业想法 | pack 已实现；待领域专家评审 | 需求证据、竞品扫描、单位经济、MVP 范围、分发与留存闸门 |
| 基金 / fellowship | pack 已实现；待领域专家评审 | 资助方匹配、新颖性、方法、预算、时间线、评估与合规闸门 |

每个 pack 都是运行时数据：带先验和 blocking 标记的问题表、证据刻度、闸门定义和
简报模板。idea 会记录它是在哪个 pack 下开发的，所以一个 store 可以同时容纳四种
场景，而不会把一个领域的问题泄漏到另一个。iGEM 是参考实现，因为它有清晰的目标
函数、半结构化语料和年度评估周期；其余 pack 复用同一套机制，但尚未经过从业者
小组校准。见 [docs/vertical-igem.md](docs/vertical-igem.md) 与
[docs/architecture.md](docs/architecture.md)。

## 已有工作与证据

显影建立在几条证据之上：

- LLM 想法常被判定为**更新颖但更不可行**（[Si et al., 2024](https://arxiv.org/abs/2409.04109)）。
- LLM 产品想法平均质量可能更高，但在**集合层面更新颖度低、多样性低**（[2026 研究](https://arxiv.org/abs/2607.27553)）。
- 只给发表前的参考文献，让前沿模型复原真正的研究想法，匹配率大约只有 **3–15%**（[Reconstruction, 2026](https://arxiv.org/abs/2608.16645)）。
- 一个新颖的想法仍然可能**不足以被实现**；这个缺口已经有专门的 benchmark（[IdeaAMBIG, 2026](https://arxiv.org/abs/2609.10539)）。
- 多智能体批评能提升多样性与可行性（[2025](https://arxiv.org/abs/2507.08350)）。

完整图景——兄弟项目（Fledge、Janus、AgentDescent、ScienceDiscovery、FlyBot）、外部产品和学术记录——见 [docs/prior-art.md](docs/prior-art.md)。

## 评估

一个无法评估的开发平台只是 demo。显影按四层判定：

| 层级 | 指标 | 目标 |
|---|---|---|
| 陈述完整性 | 编译简报中无来源陈述的数量 | `0` |
| 复原质量 | 用户不修改就接受的假设比例 | `> 60%` |
| 验证质量 | 闸门判定与专家小组的一致率 | `> 75%` |
| 结果 | 进入已决状态（上线、验证、搁置、放弃）的想法 | 追踪，不看虚荣指标 |

第一个 benchmark 是对历史 iGEM 项目的盲测回放：只给赛季前信息，显影能否恢复出可行选题，并给出正确的撞车报告？样例格式与 fixture 在 [`data/replay/`](data/replay/)，用 `pnpm latent eval validate <file>` 校验单个样例，计划见 [docs/replay-plan.md](docs/replay-plan.md)。

### 今天实际测到了什么

`data/replay/fixtures/valid/` 里有 **20 个样例**：4 个 illustrative（构造出来的示例，不算证据）和 16 个基于公开 iGEM Registry 元件记录构建的样例。

| 命令 | 在 `main` 上的结果 |
|---|---|
| `pnpm latent eval replay --cases data/replay/fixtures/valid` | 18 通过，2 失败；gate 均值 95.0%（56 次比较）；collision 20 个中 20 个可用（JSON/Markdown） |
| `pnpm latent eval report --suite data/replay/fixtures/valid` | agreement 90.0%（95% CI 69.9%–97.2%），20 个中 4 个为 illustrative；gate 均值 95.0%（56 次比较）；collision 20 个中 20 个可用（4 个 illustrative，16 个 registry），平均 precision 100.0%，平均 recall 0.0% |
| `pnpm latent eval collisions --labels data/eval/collision-labels.json --cases data/replay/fixtures/valid` | recall 1.000（95% CI 0.722–1.000），误报率 0.000，36 对已标注 |

读这三个数字要带上三条限制，因为每一个都很容易被高估：

- **`agreement` 是样例通过率，不是专家小组一致率。** `summarizeReplaySuite` 把「没有具名 miss」记为一致，判定规则是：种子候选被复原、没有 claim 阻塞简报、闸门一致率达到阈值。suite runner 现在使用确定性的 pre-cutoff gate predictor，闸门这一维已经被测量：20 个可用样例、20 个参与比较的样例、56 个参与比较的判定，逐样例一致率均值为 95.0%。suite 共有 120 个带标签判定，但只有 56 个参与比较；另外 64 个（`sequence`、`documentation`、`usage`、`chassis`，各 16 个）指向 `vertical.gates` 中没有的 key，永远不参与比较。完整标签分布是 72 个 `pass`、48 个 `unknown`、0 个 `fail`；每个样例至少有一个 `unknown`，16 个 registry 样例没有经过专家小组评分。`unknown` 不是测得的否定结果，均值是逐样例一致率的未加权均值。这些数字不是 `v0.3` 的 panel 测量证据。
- **collision 可用性已测量，但 precision 和 recall 要谨慎读。** 检测器在全部 20 个样例上运行（4 个 illustrative、16 个 registry）：可用 20/20，平均 precision 100.0%，平均 recall 0.0%。precision 为 1 来自空预测约定——目前没有 hypothesis 命中 prior-art mechanism，因此分母为空。recall 0.0% 是对 24 个预期 collision 标签的真实漏检（4 个 illustrative 样例各 2 个，16 个 registry 样例各 1 个）。`data/eval/collision-labels.json` 中单独的 36 对标注基线仍只覆盖 illustrative，用不同分母测得 recall 1.000（10/10）；#760 修正了四条 prior mechanism 不同的标签，不要把两者当成同一个数字。
- **没有任何专家小组评过一次运行。** `latent eval panel export` 能导出脱敏卡片，`latent eval panel score` 能把回收的评分表归约成带区间的一致率，但本仓库里没有任何一次 panel 运行记录。协议、工具包，以及 illustrative 样例为什么被排除在 panel 之外，见 [docs/eval/expert-panel.md](docs/eval/expert-panel.md)。

`latent eval resurfacing` 是每周重现退出条件的验收报告：它按 owner 回放
`resurface.shown` / `accepted` / `ignored` 事件日志，披露样本量，并把一个没有接受项的
周如实报成零。每周 digest 现在会为返回的每一项记录一条对应 ISO 周的
`resurface.shown` 事件；写入侧是 `latent resurface <accept|ignore> <idea-id> [--window YYYY-Www] [--json]`
（#764），它通过现有 writer 记录一次人工决定。这仍是一个有 fixture 覆盖的
harness，在真实每周使用同时产生曝光与决策之前，不是 `v0.4` 条件已经达成的证据。见
[docs/eval/resurfacing.md](docs/eval/resurfacing.md)。

### `v0.3` 的退出条件尚未达成

[docs/roadmap.md](docs/roadmap.md) 给 `v0.3` 设的退出条件是「在 20 个回放的 iGEM 项目上，闸门判定与专家小组一致；碰撞 recall 已测量」。现在确实有 20 个样例，但其中 4 个是 illustrative；16 个 registry 样例的 `license` 为 `null`，没有同意、脱敏或评审人记录，`village` 是 `unstated`，闸门标签是从 registry 记录里读出来的而不是专家判的；也没有任何一次 panel 评分。因此它们还不满足 [`data/replay/README.md`](data/replay/README.md) 对「真实样例」的定义。harness、panel 导出和评分路径都在；缺的是证据。

## 仓库结构

| 路径 | 是什么 |
|---|---|
| `README.md`, `README.zh.md` | 公开契约与快速导览 |
| `docs/vision.md` | 问题、论点、原则、非目标 |
| `docs/architecture.md` | 组件、状态机、端口、失败模式 |
| `docs/prior-art.md` | 兄弟项目、外部产品、学术证据 |
| `docs/vertical-igem.md` | 第一个垂直场景，端到端 |
| `docs/api.md` | REST 与 CLI 契约 |
| `docs/security.md` | 威胁模型与数据处理 |
| `docs/replay-plan.md` | 回放计划：样例、种子与评分 |
| `docs/eval/` | 每条评估命令测的是什么、不是什么 |
| `docs/decisions/` | 架构决策记录 |
| `data/schemas/` | 五个原语的 JSON Schema 2020-12 |
| `packages/core/` | 状态机、台账、闸门、编译器、端口，以及 CLI 与 API 共用的应用服务 |
| `packages/store/` | SQLite 存储（`node:sqlite`）、事件、计数 |
| `packages/adapters/` | 确定性复原器、模型适配器与离线 fake |
| `packages/novelty/` | 碰撞检查、候选归一化与新颖性图谱 |
| `packages/retrieval/` | 本地 store 上的 BM25 索引、embedding 与重排 |
| `packages/vertical-igem/` | 作为运行时数据的 iGEM pack |
| `packages/vertical-research/`、`packages/vertical-startup/`、`packages/vertical-grant/` | 其余三个垂直 pack |
| `packages/client/` | HTTP API 的类型化客户端 |
| `data/replay/` | 回放样例：4 个 illustrative 与 16 个 iGEM Registry 来源 |
| `data/eval/` | `latent eval collisions` 使用的人工标注碰撞对 |
| `openapi/` | HTTP API 的 OpenAPI 3.1 描述 |
| `apps/cli/` | `latent` CLI |
| `apps/server/` | Fastify API 与控制台 |
| `deploy/` | 容器、Caddy 反向代理、备份与公网检查清单 |
| `verticals/` | 四个垂直场景的说明与一页纸简报模板 |
| `changelog.d/` | 发布片段；`pending/` 存放尚未合入工作的片段 |
| `scripts/` | 文档 anchor 与发布工具 |
| `.github/` | CI、review gate 与两阶段发布 workflow |
| `pnpm-workspace.yaml`、`pnpm-lock.yaml` | 工作区与锁定的依赖图 |
| `AGENTS.md` | 在本仓库工作的 AI agent 必须遵守的规则 |
| `LESSONS.md` | 带日期的开放约束 |

运行时布局在 [docs/architecture.md](docs/architecture.md) 中定义。

## 路线图

| 版本 | 重点 | 退出条件 |
|---|---|---|
| `v0.1` | 规格：Schema、架构、iGEM 垂直场景、评估计划 | Schema 通过校验；文档评审；访谈 3 个设计伙伴 |
| `v0.2` | **已发布**为 [`v0.2.0`](https://github.com/HugoXK/latent/releases)（2026-12-04）：捕获 + 访谈 + 复原 + 闸门 + 简报、SQLite、CLI、API、控制台、四个 pack、模型适配器 | 从碎片走到简报，且零无来源陈述。「前十个真实碎片」这一条在本仓库没有任何记录证据 |
| `v0.3` | **进行中**：检索适配器、新颖性图谱、闸门引擎、红队、校准报告 | 在 20 个回放项目上闸门判定与专家小组一致。**尚未达成**，见[评估](#评估) |
| `v0.4` | 孵化：后台 agent、重现、记忆、品味模型 | 每周重现至少产生一条被活跃用户接受的联系 |
| `v0.5` | 生态：FlyBot 运行时、AgentDescent 演化、Janus 校准、ScienceDiscovery 工具 | 一个垂直场景在共享栈上端到端跑通 |
| `v1.0` | 团队工作区、Postgres、公开 API、垂直场景 SDK | D30 留存与真实团队的付费试点 |

完整工作流、开放问题和退出条件见 [docs/roadmap.md](docs/roadmap.md)。

## 安全与隐私

想法是一个人最敏感的数据之一。显影默认**本地优先**：存储和 CLI 都在你自己的机器上运行，并且不会在没有明确的、按提供方的设置下把私人碎片发给第三方模型。设置 `LATENT_STORE_KEK` 时存储载荷与保留的媒体 blob 才静态加密（#168、#582），服务端日志会脱敏凭证与内容字段（#205）；未设置密钥时数据库与媒体目录都是明文，本页不作已加密声明。

- 不把密钥提交进 git；`.env` 被忽略；录制的回放 fixture 已脱敏。
- 检索到的内容视为**不可信**；它不能改写台账或闸门。
- 科学类垂直场景带生物安全与双重用途分类器；不安全方向直接拒绝，不做软化。
- 编译出的简报始终标出哪些是推断、哪些有来源、哪些未知。

私下报告漏洞：见 [SECURITY.md](SECURITY.md)。完整模型见 [docs/security.md](docs/security.md)。

## FAQ

**这不就是 ChatGPT 加个模板吗？**
不是。价值在台账、闸门、溯源和记忆。聊天模型能写文字；它不能告诉你哪些句子是它编的、哪些假设是承重的、你的想法会死在哪个闸门。

**它会替我生成想法吗？**
它可以提议，但产品是为了**发展**你带来的东西。如果你想要数量，任何模型都能给你数量。显影优化的是一个你能够为之辩护的版本。

**为什么先做 iGEM？**
它有硬目标（拿牌、一轮 DBTL）、半结构化语料（Registry、队伍 wiki、论文）和年度评估节奏。它是一个逼迫诚实的小世界。

**它适用于创业或科研开题吗？**
核心与领域无关。一个垂直场景就是变量、证据刻度、闸门和编译模板的配置。iGEM 先做，是因为它是我们能找到的最严格的小世界。

**开源吗？**
Apache-2.0。见 [LICENSE](LICENSE)。

**能本地跑吗？**
目标是本地优先：单写 SQLite 存储和你自己的模型密钥。托管版本是可选项，不是必需。

## 贡献

欢迎贡献，但请遵守 [CONTRIBUTING.md](CONTRIBUTING.md)、[AGENTS.md](AGENTS.md) 和 [docs/code-standards.md](docs/code-standards.md)。

- 一个 issue、一个分支、一个 PR。
- `main` 受保护：PR 需要 `ci-ok`、`pr-lint`，以及 `HugoXK-bot` 在 tip 上的 `review-gate` PASS。见 [docs/review.md](docs/review.md)。
- Schema 是事实来源；改 Schema 需要 ADR 和迁移说明。
- 双语 README 与用户可见文案保持同步。
- 绝不提交密钥；绝不在公开 issue 里放漏洞细节。

## 许可证

[Apache-2.0](LICENSE)。贡献即表示你同意你的贡献以相同条款授权（许可证第 5 条）。

## 构建于

TypeScript 与 Node 22.9+；SQLite（`node:sqlite`）；JSON Schema 2020-12；以及它设计要接入的兄弟项目——[FlyBot](https://github.com/ThinkFlowLab/FlyBot)（运行时）、[AgentDescent](https://github.com/ThinkFlowLab/agentdescent)（离线演化器）、[Janus](https://github.com/HugoXK/janus)（校准参考）、[ScienceDiscovery](https://github.com/HugoXK/sciencediscovery)（研究工具适配器）。

---

<p align="center"><sub>Latent / 显影 · 把碎片补全成完整的想法 · 不替你造，只帮你显。</sub></p>

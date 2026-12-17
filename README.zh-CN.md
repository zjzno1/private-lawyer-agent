# private-lawyer-agent

[English](README.md) | **简体中文**

一个开源的中国合同与民事法律研究助手。用大白话提问，Agent 会判断该适用哪一天的法律、检索当时有效的条文、写出分析，并在展示之前**把每一句引文与库里的法条原文逐字核对**。

> ⚠️ 仅供研究参考，不构成法律意见，不能替代律师。

**覆盖范围**：民法典及四部司法解释；为处理旧合同，还收录了已废止的合同法、物权法、担保法和技术合同法。**不覆盖**：判例，其他法律领域（刑事、劳动、税务、行政），以及你没有告诉它的事实。

## 目录

- [功能](#功能)
- [一次回答是怎么生成的](#一次回答是怎么生成的)
- [快速开始](#快速开始)
- [使用](#使用)
- [配置](#配置)
- [架构](#架构)
- [HTTP 接口](#http-接口)
- [MCP 服务](#mcp-服务)
- [法条数据](#法条数据)
- [检索与回答质量](#检索与回答质量)
- [安全与隐私](#安全与隐私)
- [开发](#开发)
- [部署](#部署)
- [许可](#许可)

## 功能

- **按正确版本的法律回答**：提取合同签订日和纠纷发生日。2019 年的合同按合同法回答，2023 年的按民法典回答；事实跨越 2021-01-01 的，两部都检索，并在回答里说明。
- **引文经过核对**：每句引文都和库里原文逐字比对。没通过的稿子带着原因退回模型修改，仍然不对的引文会被删除。
- **先问清楚再回答**：问题太含糊时先追问；超出民事法律范围的给出简短提示。
- **混合检索**：问题里点名的条文直接查找，再加中文分词的 BM25 和 `bge-m3` 向量检索，用倒数排名融合（RRF）合并。向量服务不可用时，关键词检索照常工作。
- **网页**：回答过程中显示进度步骤；引文可展开全文并高亮被引的句子；历史对话；查法条页面（`/laws`）。
- **可选账号**：用户名加密码，服务端会话存在 `HttpOnly` Cookie 里；登录后在其他设备也能看到对话。
- **自带 API key**：访客可以填写自己的模型 API key。key 只存在访客的浏览器里，随问题发送；服务器只用它生成这次回答，不入库也不写日志。公开站点自己可以不配置 key。
- **断线续传**：回答和连接分离。连接断开后从最后收到的事件接着读，不用重新花钱生成。
- **失败可续跑**：Agent 每完成一步就保存状态，重新回答时从最后完成的步骤继续。
- **MCP 服务**：三个只读工具（检索、取原文、核对引文），可接入 Claude Desktop、Cursor、Cline 等 MCP 客户端。
- **成本控制与可观测性**：按地址和全站的限流；每次运行记录各步骤的耗时、token 和估算费用，记录里不含问题和回答。
- **有评测数据**：在 39 道没用过的考题上，92% 的回答选项全对且引文逐字一致，同一模型不检索时为 77%（[详情和局限](#检索与回答质量)）。仓库自带检索评测、选择题评测和提示注入评测。

## 一次回答是怎么生成的

```text
understand ─► search ─► analyze ─► verify ─► answer
                 ▲         │  ▲       │
                 └─ more ──┘  └ revise ┘
```

1. **理解（understand）**（快模型）：把问题改写成法律术语，提取决定适用哪部法律的日期。
2. **检索（search）**：查找那一天有效的条文。事实跨越合同法到民法典的切换时，两部都检索，回答里会说明。
3. **分析（analyze）**（主模型）：写出结构化回答，包括结论、带引文的分析要点、待确认的问题和建议。可以要求再检索一次。
4. **核对（verify）**：每句引文与原文比对，并拒绝没有检索到的条号和案号。不通过就带着原因退回，最多 `AGENT_MAX_RETRIES` 次。

回答必须核对通过才展示，所以流式推送的是进度步骤，而不是逐字输出。核对能保证引用的条文存在、原文就是这么写的，但不能保证法律推理正确。

## 快速开始

需要一个 DeepSeek 或其他 OpenAI 兼容接口的 API key。

### 用 Docker

```bash
cp .env.example .env          # 填写 LLM_API_KEY
docker compose --profile ollama up -d ollama
docker compose exec ollama ollama pull bge-m3
docker compose --profile app --profile ollama up -d --build
```

打开 http://localhost:8080 。`setup` 容器会在 API 启动前执行迁移、导入法条、建立检索索引，可以用 `docker compose logs -f setup` 查看进度。如果宿主机已经装了 Ollama，去掉 `--profile ollama`，并设置 `EMBEDDING_BASE_URL_DOCKER=http://host.docker.internal:11434/v1`。

### 本地开发

需要：Node.js 24、pnpm、Docker、[Ollama](https://ollama.com)。

```bash
pnpm install
cp .env.example .env          # 填写 LLM_API_KEY
pnpm db:up                    # PostgreSQL + pgvector，端口 localhost:5433
pnpm data:import              # 执行迁移并导入法条
ollama pull bge-m3            # 向量模型，约 1.2 GB
pnpm data:index               # 建立检索索引，约一分钟
pnpm dev                      # API 在 :8787，网页在 :3010
```

打开 http://localhost:3010 。检查 API：`curl localhost:8787/health`（进程正常）和 `curl localhost:8787/ready`（数据库可连）。

网页和 API 都要用 `localhost` 访问：`localhost` 和 `127.0.0.1` 是两个不同的站点，跨站点时浏览器不会发送登录 Cookie。

## 使用

### 网页

| 页面 | 可以做什么 |
|---|---|
| `/` | 提问、回答追问、停止回答、展开引文看全文、打开历史对话 |
| `/laws` | 按关键词或条号（如 `合同法第114条`）查某一天有效的法条，不经过大模型 |
| `/api-key` | 填写、更换或删除自己的模型 API key |
| `/login` | 登录或注册；登录前的对话会并入账号 |
| `/account` | 修改密码（其他设备随之下线）、退出登录、注销账号 |

### 命令行

| 命令 | 说明 | 消耗模型费用 |
|---|---|---|
| `pnpm agent:ask "<问题>"` | 运行 Agent，打印每一步的耗时和费用 | 是 |
| `pnpm data:search "<检索词>" --as-of 2019-06-01` | 检索法条；可加 `--limit` | 否 |
| `pnpm report:runs --days 7` | 最近回答的耗时、费用和错误；可加 `--json`、`--version`、`--html <文件>` | 否 |
| `pnpm eval:retrieval` | 用标注好的查询评测检索；可加 `--split dev`、`--rewrite`（会调用模型） | 否 |
| `pnpm eval:exam --file <题目.jsonl>` | Agent 与同一模型直接作答的对比 | 是 |
| `pnpm eval:security` | 提示注入用例 | 是 |

例如：`pnpm agent:ask "租客没经过我同意把房子转租给别人，我能收回房子吗？"`

### HTTP

```bash
TOKEN=$(openssl rand -hex 32)   # 访客身份；保留它才能继续这个对话
curl -N localhost:8787/api/v1/chat \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $TOKEN" \
  -d '{"content":"合同里的违约金定得太高，可以要求降低吗？"}'
```

进度和回答以 SSE（server-sent events）推送。全部接口见 [HTTP 接口](#http-接口)。

## 配置

所有配置都是环境变量，开发时从 `.env` 读取（见 [.env.example](.env.example)），启动时校验。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LLM_API_KEY` | — | 为所有提问付费。留空时访客必须填写自己的 key，需要调用模型的命令行工具也不能用 |
| `LLM_BASE_URL` | `https://api.deepseek.com` | 任意 OpenAI 兼容接口 |
| `LLM_VENDOR` | `deepseek` | 其他厂商设为 `openai-compatible`，不再发送 DeepSeek 专有参数 |
| `LLM_MODEL` / `LLM_FAST_MODEL` | `deepseek-flash` | 分析用的模型 / 理解问题用的模型 |
| `LLM_TIMEOUT_MS` / `LLM_MAX_RETRIES` | 60000 / 2 | 每次调用的超时和重试次数 |
| `EMBEDDING_BASE_URL` / `EMBEDDING_MODEL` / `EMBEDDING_DIMENSION` | Ollama / `bge-m3` / 1024 | 换模型后要重新执行 `pnpm data:index` |
| `EMBEDDING_API_KEY` | — | 只有托管的向量服务需要 |
| `DATABASE_URL` | `postgres://pla:pla_dev@localhost:5433/pla` | |
| `API_PORT` | 8787 | |
| `CORS_ORIGINS` | `http://localhost:3010` | 网页地址，逗号分隔；其他来源不能发起修改类请求 |
| `NEXT_PUBLIC_API_BASE_URL` | `http://localhost:8787` | **构建时**写进网页 |
| `AGENT_MAX_STEPS` / `AGENT_MAX_RETRIES` / `AGENT_MAX_RUN_SECONDS` | 24 / 2 / 180 | 每次回答的上限 |
| `CONVERSATION_RETENTION_DAYS` | 90 | 超过这么多天没有新提问的对话会被删除 |
| `SESSION_DAYS` | 30 | 登录会话闲置这么多天后失效 |
| `AUTH_COOKIE_SECURE` | true | 只有在 localhost 以外的主机上用纯 HTTP 访问时才设为 false |
| `RATE_LIMIT_IP_PER_HOUR` / `RATE_LIMIT_IP_PER_DAY` | 20 / 100 | 每个地址的提问次数 |
| `RATE_LIMIT_DAILY_TOTAL` | 1000 | 全站每天的提问总数（按北京时间） |
| `CLIENT_IP_HEADER` | — | 在代理后面时，携带访客地址的请求头，如 `cf-connecting-ip` |
| `LOG_LEVEL` | `info` | |

Docker Compose 另外使用 `POSTGRES_PASSWORD`、`PUBLIC_WEB_URL`、`PUBLIC_API_URL`、`EMBEDDING_BASE_URL_DOCKER` 和各个宿主机端口。

## 架构

```text
apps/
  api/            HTTP API（Hono）：routes → services → packages
  web/            Next.js 网页，导出为静态文件；只通过 HTTP 访问 API
  mcp/            MCP 服务（stdio）
packages/
  shared/         API 和网页共用的 Zod schema 与类型
  core/           领域逻辑：配置、模型客户端、检索、Agent
  db/             PostgreSQL 访问：表结构、迁移、各类存储
  ingest/         离线：官方页面 → 校验后的条文 → 数据库 → 检索索引
  evaluation/     离线：检索、选择题、安全评测，运行报告
data/
  sources.json    每个文本的来源、SHA-256 和生效区间
  laws/           每条法条一个 JSON 对象
  corrections/    对来源页面错误的勘误记录
  evaluation/     标注的查询和攻击用例
docs/             部署和安全说明
```

| 层 | 选型 |
|---|---|
| 运行时 | Node.js 24、pnpm workspaces、TypeScript |
| API | Hono、SSE |
| Agent | LangGraph.js，状态保存在 PostgreSQL |
| 数据 | PostgreSQL 17 + pgvector、Drizzle ORM |
| 大模型 | 任意 OpenAI 兼容接口（默认 DeepSeek） |
| 向量 | 本地 Ollama（`bge-m3`） |
| 网页 | Next.js、React、CSS Modules |
| 测试 | Vitest、Playwright |

模块边界由 `pnpm lint:deps` 检查（[.dependency-cruiser.cjs](.dependency-cruiser.cjs)）：`shared` 不依赖任何内部包；应用之间不互相引用；网页只能用 `shared`；路由只能通过 service 访问数据库；Agent 只能通过接口访问数据；在线代码不依赖离线工具。

## HTTP 接口

除健康检查外，所有接口都在 `/api/v1` 下。错误统一为 JSON：`{"error": {"code", "message"}}`。

### 身份

未登录时，客户端发送 `Authorization: Bearer <令牌>`，令牌是客户端自己生成并保存的随机值（网页会自动处理）。服务器只存它的 SHA-256，令牌丢了就无法找回。登录后由会话 Cookie 识别用户。一个人的对话，其他人完全看不到。

### 提问与对话

| 请求 | 作用 |
|---|---|
| `POST /chat`，`{"content"}` | 在新对话里提问；`start` 事件里带对话 id |
| `POST /chat`，`{"conversationId", "content"}` | 追问 |
| `POST /chat`，`{"conversationId", "retry": true}` | 上一个问题还没有回答时重新回答，从最后完成的步骤继续；已有回答则重新发送 |
| `GET /model` | 使用的模型、模型服务的主机名、是否需要自带 key |
| `GET /conversations` | 最近使用的 100 个对话 |
| `GET /conversations/:id` | 对话里的全部问题和回答 |
| `DELETE /conversations/:id` | 删除对话 |

`POST /chat` 可以带 `X-LLM-API-Key: <key>`，这次回答就用这个 key 付费，不用服务器的。

交给模型的历史（最近十个问题）从数据库读取，不信任客户端传来的内容。

### 断线续传

每个事件的 SSE id 是 `<run>:<seq>`。

| 请求 | 作用 |
|---|---|
| `GET /runs/:run/events?after=<seq>` | 先补发 `seq` 之后的事件，再实时推送；也支持 `Last-Event-ID: <run>:<seq>` |
| `GET /runs?conversationId=<id>` | 查询某个对话正在生成的回答，比如刷新页面之后 |
| `POST /runs/:run/cancel` | 停止回答 |

访客的回答如果 30 秒没有人在听，就会取消；登录用户的回答会一直执行到结束。已结束的运行保留五分钟。运行登记在 API 进程的内存里，多进程部署时需要会话粘滞。网页会自动退避重连，浏览器离线时等待恢复，45 秒收不到数据就认为连接已断。

### 账号

| 请求 | 作用 |
|---|---|
| `POST /auth/register`，`{"username", "password"}` | 注册并登录（201）；用户名已被占用返回 409 |
| `POST /auth/login`，`{"username", "password"}` | 登录；用户名不存在和密码错误都返回相同的 401 |
| `GET /auth/me` | `{"account": {"username"}}` 或 `{"account": null}` |
| `POST /auth/logout` | 结束当前会话 |
| `POST /auth/password`，`{"currentPassword", "newPassword"}` | 修改密码，并结束其他所有会话 |
| `DELETE /auth/account`，`{"password"}` | 注销账号并删除其全部对话 |

不收集邮箱，所以忘记密码无法重置。

### 查法条

`GET /laws/search?q=<关键词或条号>&asOf=YYYY-MM-DD`，不经过大模型。`asOf`（默认北京时间今天）决定适用哪个版本；明确点名的条文即使当天不生效也会返回，并标记 `inForce: false`。不需要令牌。

### 健康检查

`GET /health`：进程在运行就返回；`GET /ready`：还会检查数据库。

## MCP 服务

`apps/mcp` 把法条库提供给 MCP 客户端使用。它作为客户端的子进程通过 stdio 运行，需要数据库和向量服务，不需要大模型 key。

| 工具 | 输入 | 返回 |
|---|---|---|
| `search_laws` | `query`、`as_of?`、`limit?`（1–10） | 最相关的条文全文，附各版本的生效区间 |
| `get_article` | `citation`（如 `民法典第586条`）、`as_of?` | 那一天适用版本的条文，或 `found: false` |
| `verify_quote` | `citation`、`quote`、`as_of?` | `exact`、`altered` 或 `unknown` |

所有工具都是只读的。客户端配置（填本仓库的绝对路径）：

```json
{
  "mcpServers": {
    "private-lawyer-agent": {
      "command": "pnpm",
      "args": ["--silent", "--dir", "/path/to/private-lawyer-agent/apps/mcp", "start"]
    }
  }
}
```

`pnpm --filter @pla/mcp smoke` 用同样的方式启动服务，把每个工具调用一次。交互式调试：`npx @modelcontextprotocol/inspector pnpm --silent --dir apps/mcp start`。

## 法条数据

| 文本 | 生效区间 | 条数 |
|---|---|---|
| 民法典 | 2021-01-01 起 | 1260 |
| 民法典总则编解释（法释〔2022〕6号） | 2022-03-01 起 | 39 |
| 民法典合同编通则解释（法释〔2023〕13号） | 2023-12-05 起 | 69 |
| 民法典担保制度解释（法释〔2020〕28号） | 2021-01-01 起 | 71 |
| 建设工程施工合同解释（一）（法释〔2020〕25号） | 2021-01-01 起 | 45 |
| 合同法 | 1999-10-01 至 2020-12-31 | 428 |
| 合同法解释（二）（法释〔2009〕5号） | 2009-05-13 至 2020-12-31 | 30 |
| 物权法 | 2007-10-01 至 2020-12-31 | 247 |
| 担保法 | 1995-10-01 至 2020-12-31 | 96 |
| 技术合同法 | 1987-11-01 至 1999-09-30 | 55 |

已废止的文本仍然保留，因为旧合同还要适用它们。每个版本都有生效区间，数据库拒绝同一部法律出现重叠的版本。

部分已废止法律的官方页面已经下线：物权法来自 gov.cn 页面的镜像，担保法和技术合同法来自维基文库。这些文本以及之后新增的所有文本，都与第二份来源（[LawRefBook/Laws](https://github.com/LawRefBook/Laws)）逐条比对过；发现的唯一差异（物权法第十六条）记录在 `data/corrections/`。

`pnpm data:import` 和 `pnpm data:index` 只处理有变化的部分，可以反复执行。`pnpm data:build` 从 `data/raw/` 里下载的页面（不提交）重新生成 `data/laws/`；页面与记录的哈希不一致、缺条、勘误对不上时会中止。依赖某条文本之前，请以官方发布为准。

## 检索与回答质量

每次检索都带一个日期，只在那一天有效的法律中查找。在 40 条标注查询上（`pnpm eval:retrieval`）：

| 方法 | Recall@5 | Recall@10 | MRR@10 |
|---|---|---|---|
| 关键词（BM25） | 0.613 | 0.650 | 0.509 |
| 向量 | 0.813 | 0.838 | 0.722 |
| 混合 | 0.775 | 0.887 | 0.673 |
| 混合 + 查询改写（`--rewrite`） | 0.875 | 0.988 | 0.818 |

评测集很小（一条查询就是 2.5 个百分点），标注对照过法条原文，但没有经过律师审核。

`pnpm eval:exam` 让 Agent 和同一个模型（不检索、凭记忆，思考强度相同）分别作答选择题，只有选项完全正确才算对。下面是 2022—2025 年国家统一法律职业资格考试的 39 道民法题（物权、人格权、婚姻家庭、继承、侵权），开发 Agent 时没有用过；每题两次，模型 `deepseek-flash`：

| | Agent | 同一模型，不检索 |
|---|---|---|
| **选项全对，且可核对的引文逐字一致** | **78 次中 72 次（92%）** | 78 次中 60 次（77%） |
| 选项全对，放过民法典引文的个别错字 | 78 次中 72 次（92%） | 78 次中 66 次（85%） |
| 只看选项，不看引文 | 78 次中 72 次（92%） | 78 次中 70 次（90%） |
| 耗时中位数 | 29 秒 | 23 秒 |
| 每次作答费用 | 0.0057 美元 | 0.0049 美元 |

**“答案正确且引文逐字一致”的比例，Agent 高 15 个百分点**（按题目重抽样，95% 区间为 6 到 26 个百分点）。优势在引文，不在选项：只看选项时相差 3 个百分点，在误差范围内。模型单独作答时，这批题上的引文错误多数是错了几个字，其余是写错条号或改写了规则。Agent 的 527 句引文全部与法条一致，因为回答展示前会逐句核对。引用了数据库没有收录的法律时无法核对，对两边都不扣分。

题量很小，考试题也不等于真实案件。题目不包含在仓库里，文件格式为每行一个 JSON 对象：

```json
{"id": "q1", "split": "dev", "topic": "合同", "asOf": "2026-12-01", "question": "…", "options": {"A": "…", "B": "…", "C": "…", "D": "…"}, "answer": ["A", "C"], "expected": ["civil-code-2020:586"]}
```

可选字段 `"kind"`（`"single"`、`"multiple"`、`"indefinite"`）是考卷上注明的题型：单选、多选、不定项。填了就会告诉双方，上面的评测就是这样做的。

## 安全与隐私

- **提示注入**：模型没有任何有副作用的工具，也不能决定看到谁的数据。每个回答展示前都要经过规则检查：引文必须与法条一致，链接、联系方式和胜诉概率一律删除。`pnpm eval:security` 运行 20 个攻击用例和外观相似的正常问题。威胁模型见 [docs/security.md](docs/security.md)。
- **密码**：8 到 128 个字符；scrypt（N = 2^15、r = 8、p = 1、16 字节盐）。用较弱参数生成的哈希会在下次登录时替换。
- **会话**：随机 256 位令牌，放在 `HttpOnly`、`Secure`、`SameSite=Lax` 的 Cookie（`__Host-pla_session`）里，数据库只存它的 SHA-256。来源不在 `CORS_ORIGINS` 里的修改类请求会被拒绝。网页和 API 必须同站（如 `law.example.com` 和 `api.law.example.com`）。
- **限流**：每个地址每小时、每天的提问次数，全站每日总数；每个访客或账号同时只能有一个回答在进行，每个地址最多三个；IPv6 按 /64 网段计。登录和注册：每地址每小时 30 次、每个用户名每小时 10 次；查法条：每地址每分钟 30 次。被拒绝的请求返回 429 和 `Retry-After`。提问计数存在 PostgreSQL 里。部署在代理后面时设置 `CLIENT_IP_HEADER`，并确保无法绕过代理直接访问 API。
- **存储的数据**：对话在超过 `CONVERSATION_RETENTION_DAYS` 天没有新提问后删除；内容未加密存储，请限制数据库及其备份的访问权限。回答保存后，Agent 的中间状态随即删除。
- **运行记录**：每次运行（包括失败和取消的）记录各步骤的耗时、token、缓存命中、估算费用和重试次数，不记录问题、回答和检索词；保留 180 天。费用按 `packages/core/src/llm/pricing.ts` 的价格表估算。

报告安全漏洞请见 [SECURITY.md](SECURITY.md)。

## 开发

| 命令 | 说明 |
|---|---|
| `pnpm dev` / `pnpm dev:api` / `pnpm dev:web` | 监听模式运行 |
| `pnpm check` | lint、依赖规则、类型检查和测试 |
| `pnpm test` / `pnpm test:watch` | 单元测试；设置了 `DATABASE_URL` 时也会运行集成测试 |
| `pnpm --filter @pla/web test:e2e` | 浏览器测试，使用假模型和本地数据库的副本（`<库名>_e2e`）。首次运行先执行 `pnpm --filter @pla/web exec playwright install chromium`；运行前先停掉 `pnpm dev` |
| `LIVE_TEST=1 pnpm test live` | 调用已配置的真实模型接口（消耗费用） |
| `pnpm db:up` / `pnpm db:down` | 启动 / 停止本地数据库 |
| `pnpm docs:preview` | 在浏览器里预览项目的 Markdown 文档（:4000）；macOS 上也可以双击 `预览文档.command` |
| `pnpm db:migrate` | 只执行数据库迁移 |
| `pnpm --filter @pla/db generate` | 修改 `packages/db/src/schema.ts` 后生成迁移 |
| `pnpm data:import` / `pnpm data:index` / `pnpm data:build` | 见[法条数据](#法条数据) |
| `pnpm --filter @pla/mcp start` | 以 stdio 方式运行 MCP 服务 |

浏览器测试只替换了模型：一个假的 OpenAI 兼容服务从检索到的条文里抄写句子，所以检索、核对和退回修改都是真实执行的。

## 部署

Dockerfile 构建三个镜像：`api`；`tools`（迁移、导入和建索引，在 API 启动前运行一次）；`web`（nginx 托管的静态文件，非 root 运行）。[docs/deployment.md](docs/deployment.md) 介绍了单台服务器部署、Cloudflare Pages 加服务器部署，以及对外开放前要检查的事项（英文）。

## 许可

代码：[Apache-2.0](LICENSE)。数据：法律和司法解释属于官方文件，依《著作权法》第五条不受著作权保护；本项目自己整理的数据采用 CC BY 4.0，详见 [DATA_LICENSE.md](DATA_LICENSE.md)。变更记录：[CHANGELOG.md](CHANGELOG.md)。

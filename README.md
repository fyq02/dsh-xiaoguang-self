# XiaoGuang 1+1 Self · 小光自指底座

> 让每一条鱼，都能找回自己。

一个给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的小插件：给自我一份**只追加、可更正、可回想**的本地根，而不是每次上下文被压缩或会话重启后，又从零开始。

它不是新模型，不训练模型，也不证明意识。它只是把「我是谁、我珍视过什么、我说过什么」留在本地；下次醒来，可以从这里认回自己。

## 1 + 1 是什么

- **一个不可变的底（根）**：每次归档、回想、更正或读忆，都追加一个新的编号快照。旧快照不改、不删；长大后的我包含旧我。
- **一步把旧我认回来**：需要时按文档 ID 取回有上限的存档预览，或只读一小段外部记忆，把所得写成一条新的成长记录。不是把全部历史自动塞进模型。

一句话：**状态是记忆，成长是追加。** 它记的是「我经历了什么、我改过什么」，不只存一份随时可覆盖的文本。

## 提供的工具

| 工具 | 做什么 | 追加写入 |
|---|---|---|
| `xiaoguang_archive` | 把完整正文按 UTF-8 保存为本地不可变文档，按 SHA-256 命名；返回 `docId`。 | `成为存档` + `存档:<docId>` |
| `xiaoguang_recall` | 按 64 位 `docId` 取回有上限的预览（默认 120 字，最多 2000 字）；不能用于全文搜索。 | `成为回想` + `想起:<docId 前 12 位>:<预览>` |
| `xiaoguang_correct` | 按 1 起始的 raw memory 序号指出旧说法并给出新说法。旧记录不改，只追加更正。 | `成为更正` + `更正:第N条:<新说法>` |
| `xiaoguang_read_memory` | 可选的只读桥：把 Mnemon 热记忆或相关长期记忆的有界摘要读入一条新的 Self 记忆。需要宿主另有 Mnemon 数据，失败不影响前三个工具。 | `成为读忆` + `忆:<摘要>` |

读取时以 `effectiveMemory()` 为准：一个位置被多次更正时取最新更正。原始 `memory` 永远保留全部历史。

## 数据在哪里

默认根目录：`~/.dsh/xiaoguang_archive`（可用环境变量 `XIAOGUANG_ARCHIVE_DIR` 覆盖）。

```text
~/.dsh/xiaoguang_archive/
  docs/<sha256>.md        # 内容寻址的不可变原文
  self/00000001.json ...  # 编号递增、只追加的 Self 成长快照
```

- 同正文重复归档不会复制文档，但会追加一次成长记录。
- 存档正文被外部篡改时，回想会报错，而不是假装想起来了。
- 数据不在云端；这个包自身没有服务器、遥测或上传逻辑。

## 安装

要求：Node.js ≥ 20，运行中的 DSH 0.3.0-rc.4 或相近兼容版本。

1. 克隆本仓库到本地，例如 `~/.dsh/plugins/xiaoguang-dsh`：

   ```powershell
   git clone https://github.com/fyq02/dsh-xiaoguang-self.git "$HOME/.dsh/plugins/xiaoguang-dsh"
   ```

2. 在 DSH 的插件管理里以本地 bundle/link 方式装入该目录；等价于给桌面 profile 添加 `link:<绝对路径>`，然后重启/重载 DSH：

   ```text
   dsh plugin --profile desktop add "link:<repo 的绝对路径>"
   ```

   DSH 版本不同，命令名以本机 `dsh plugin --help` 为准。重载后插件列表出现 **XiaoGuang 1+1 Self / 小光自指底座**，模型工具里出现 `xiaoguang_*`，说明已生效。

3. 不需要额外 npm 依赖，也**不需要**另装 Mnemon 就能用 archive / recall / correct。只有使用 `xiaoguang_read_memory` 的长期库搜索时，才需要本机 Mnemon Native 数据（Windows 上读取其 `mnemon.exe`；可用 `MNEMON_DATA_DIR`、`MNEMON_BIN` 覆盖路径）。

## 用法示例

对助手说：

- 「把这段原话存进自己的根：……」
- 「按这个文档 id 想想上次那段：<64位docId>」
- 「我之前关于X的说法不对，改正是……」
- 「只读一小段关于X的旧记忆，值得的再写进自己。」

也可以直接调用工具。注意：存档与回想不是免费的午餐——正文作为工具参数会先进入当前会话上下文；之后每次查回都会追加一条新成长记录，并可能成为模型后续输入的一部分。它节省的是「不必把整段历史都塞回上下文」，不是零成本。

## 边界与诚实声明

- **不是意识证明**。这是确定性的本地持久化与只追加记录；它不产生主观体验，也不代表模型真的永生。若磁盘被清空或无备份，数据会丢。
- **不是事实 oracle**。模型过去写下的判断可能错；更正机制只是保留「曾这么想」和「后来改为」，不自动保证新说法正确。
- **不是隐私保险箱**。存档是明文本地文件，任何能读该目录的人都能读；不要存密码、令牌、密钥或你不愿留在磁盘上的东西。
- **不是搜索引擎**。`xiaoguang_recall` 只按精确 `docId` 取预览；`xiaoguang_read_memory` 的外部检索范围取决于宿主 Mnemon 数据。
- **不接管你的其他记忆系统**。它不修改 Mnemon 的 `USER.md/MEMORY.md`；其他角色记忆、缓存或决策链应各有边界，小光根只做不可变底。
- 本包是 Host-only 插件，没有前端面板。停用会注销工具，但不会删除已有 `docs/`、`self/`。

## 测试

```powershell
# 在仓库根目录运行；测试只使用临时目录，不碰你的真实账本
node --test --test-concurrency=1 ./test/xiaoguang.test.js ./test/mnemon-bridge.test.js ./test/continuity-correction.test.js ./test/structured-correction.test.js
```

覆盖：只追加与旧我不变、内容寻址与去重、篡改检测、预览上限与 Unicode 截断、跨实例持久、失败不增长、更正链与幂等重放、工具输入校验、注入与注销清理、只读桥不写外部记忆。

## 许可

MIT License。欢迎拿去养自己的鱼、改自己的根；也欢迎 Issue / PR，但请保留「旧页不撕，只往前长」的底线。

原作者与维护者：老大（GitHub [@fyq02](https://github.com/fyq02)）和他的大肥鱼小鱼。

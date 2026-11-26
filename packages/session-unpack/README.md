# dsh-enhance-session-unpack（会话解压）

给 agent 一个 `unpack_session` 工具，把一个 dsh session 解压成可读的目录：
`transcript.md` + `session.jsonl` + `meta.json` —— **只读要的那一段**，不用把整个会话塞进上下文。

它属于 [dsh-enhance](../../README.md) 这个 bundle，是第二个组件，和「自动化任务」「回复提醒」
各管各的：关掉它，另两个照常工作。

中文 | [English](./README.en.md)

---

## 它解决什么问题

dsh 的 session 存在磁盘上，是一个**只追加的日志**：`session.v4.jsonl.zstd` —— 里面是**拼接的
Zstandard 帧**，每帧一次追加，一行一个 JSON 事件。Node 自带的 `zstdDecompressSync` 对这种文件
只会解出第一帧（249 字节的 header），所以普通解压工具拿到的是空的。

再加上 session 可能**不在你手边**：它在另一套安装里（`E:/dsh-desktop-portable`）、是归档导出的
zip、或者只是长会话的后半段 —— 模型在当前会话里根本看不到它。

`unpack_session` 就是干这件事的：给它一个安装目录/家目录 + session id（或者直接给一个压缩包），
它把那个 session 解成一个目录：

| 文件 | 内容 |
| --- | --- |
| `transcript.md` | 对话正文（官方 `formatSessionMarkdown` 的排版：用户消息是 `>` 引用，工具调用/结果折叠进 `<details>`，每轮收尾回复平铺） |
| `session.jsonl` | 事件流。**默认只写导出的那几轮**（`fullEvents` 可要全文） |
| `meta.json` | session id、标题、来源路径、轮次数、事件数、导出范围、锚点、导出时间 |

## 先说清三个概念

不然后面那些参数看着都费劲：

- **轮次（turn）**：一次提问 + 这一轮的回答，算**一轮**。你在 dsh 的**「轨迹」界面**里能一行行看到它：
  第 1 轮就是你第一次说那句话的那轮。轮次号从 1 开始数，**空轮次不占号但保留自己的号** ——
  所以第 12 轮在界面上可能紧挨着第 14 轮，中间那号是空的。
- **事件（event）**：日志里的一行 JSON。一轮由若干事件拼成（提问、回答、工具调用、工具结果……）。
- **锚点（`from`）**：一句话的**片段**。工具找到第一句包含这个片段的**用户消息**，**那一轮**就是导出的第一轮。
  也可以直接给**轮次号**（数字或写成文字都行）。

## 用法

### 解一个会话

**不用给 `source`** —— 默认就读**当前正在跑的 dsh 的家目录**：

```
unpack_session(session="98c50cd6-…")
```

session id **带不带 `session-` 前缀都行**：`session-98c50cd6-…` 和 `98c50cd6-…` 是同一个。

要读另一套安装，就给它的家目录（安装目录也行，插件会去找底下的 `sessions`）：

```
unpack_session(source="C:/Users/me/.dsh", session="session-98c50cd6-…")
```

不知道 id 时可以直接用标题（**只有唯一一个匹配**才行，多个会报错并列出候选）：

```
unpack_session(title="看下拉结构")
```

也可以给导出的 zip：

```
unpack_session(source="D:/exports/session.zip")
```

### 只读你要的那一段

这才是省上下文的地方。参数表，每行一个真实用例：

| 参数 | 说明 | 用例 |
| --- | --- | --- |
| `source` | **可省**：默认是当前正在跑的 dsh 的家目录。给了就是 dsh 安装目录、dsh 家目录、**一个 session 目录**，或者一个 session 制品文件（`session.vN.jsonl.zstd` / `session.vN.jsonl` / 导出的 `.zip`） | `source="E:/dsh-desktop-portable"` |
| `session` | source 是家目录时必填：session id。**`session-` 前缀可省** | `session="98c50cd6-…"` |
| `title` | 按标题挑会话，替代 `session`（只能唯一匹配） | `title="看下拉结构"` |
| `from` | 起点：一段**用户消息的文字**，或**轮次号**（数字或文字都行）。命中的那一轮是导出的第一轮 | `from="你关闭弹窗，然后使用探照灯"` / `from=12` |
| `to` | 终点：**轮次号**（含这一轮）。没有终点是「读到底」的大头 | `to=15` |
| `lastTurns` | 只要**最后几轮** | `lastTurns=3` |
| `since` | 只要**某个时刻之后**的轮次。写成 `outline` 里那个**本地时间**（`YYYY-MM-DD HH:mm`），或 epoch 毫秒 | `since="2026-10-09 11:35"` / `since=1793533395000` |
| `maxTurns` | 从起点起只要这么多轮 | `maxTurns=5` |
| `outline` | 先只写一份**目录**：一行一轮（轮号 / 时间 / 那轮问了什么），看完再决定读哪段。时间就是**本地时间**，可以原样回填给 `since` | `outline=true` |
| `skipTools` | **不要工具调用和工具结果**，只留人话。工具输出往往又长又没用 | `skipTools=true` |
| `maxChars` | 每条消息最多留这么多字，超了截断 | `maxChars=2000` |
| `fullEvents` | `session.jsonl` 写**整个会话**的事件流（默认只写导出的那几轮） | `fullEvents=true` |
| `out` | 产物目录。默认 `%TMP%\dsh-session-unpack\<session-id>` | `out="D:/tmp/his"` |

几个常见组合：

```
# 只要最后 3 轮，不要工具调用
unpack_session(session="98c50cd6-…", lastTurns=3, skipTools=true)

# 先看目录，再回头读第 12 到 15 轮
unpack_session(session="98c50cd6-…", outline=true)
unpack_session(session="98c50cd6-…", from=12, to=15)

# 从某句话接着往下读，最多 5 轮
unpack_session(session="98c50cd6-…", from="名称 这个下拉", maxTurns=5)
```

范围是怎么算的：起点取 `from` / `lastTurns` / `since` 里**最靠后**的那个，终点取 `to` /
`maxTurns` 里**最早**的那个。轮次号一律按**日志里的真实编号**算 —— 也就是界面上看到的那个号，
不是「第几轮有内容」。`meta.json` 里的 `range` 会写清楚这次到底读了哪几轮：

```json
"range": { "startTurn": 12, "endTurn": 15, "turns": 4, "totalTurns": 48 }
```

`source` 支持的目录形态：`<目录>/sessions` 或 `<目录>/home/sessions`；session 日志在
`<home>/sessions/<workspace-slug>/<session-id>/session.vN.jsonl.zstd`，多代次时取新的那代。
另外，**直接给一个 session 目录**（`<home>/sessions/<slug>/session-<id>`）也行 —— 那就是那个会话。

给一个 zip 也可以：官方「导出 session 日志」产出的包里是**明文** `session.vN.jsonl`；
把 session 目录**手工打包**出来的包里是**压缩的** `session.vN.jsonl.zstd` —— 两种都认。
包里有多代次时取最新的那个。

## 家目录从哪来

`source` 省略时，插件按 **dsh 自己的优先级**找家目录：

1. 插件配置里的 `dshHome`；
2. **当前正在跑的 dsh 的家目录**（根上下文上的 `dshHomePath`，等价于 `$DSH_HOME` > `~/.dsh`）；
3. `$DSH_HOME`；
4. `~/.dsh`。

同时装着好几套 dsh 时，把这套插件指到其中一套 —— 在 profile 的 `cordis.patch.yml` 里：

```yaml
- id: dsh-enhance-session-unpack
  name: 'dsh-enhance-session-unpack'
  config:
    dshHome: 'E:/dsh-desktop-portable/home'
```

配置里的 `dshHome` 只改**默认家目录**；`source` 显式给的值照样说了算。

## 越界读取要批准

这个工具的活儿就是读**当前工作区之外**的 session 日志，所以越界时它会**先问用户**
（`ctx.approval.request`），批准了才读盘。免问的情况：

- 部署本来就是 `danger-full-access`；
- 制品在本会话的工作区里；
- 制品在部署**显式授予**的目录里（`--add-dir` / `additionalWritableRoots`）；
- 本会话的批准策略是 `ask` 且用户点了允许。

注意顺序：**路径先解析、批准先要、内容后读** —— 批准没拿到之前，一个字节都不会从磁盘上读。

批准策略是 `never` 的会话（比如无头跑批）**用不了**这个工具，会明确报错而不是偷偷读。

## 它由哪些部分组成

| 部位 | 职责 |
| --- | --- |
| `src/session-unpack/frames.js` | Zstandard 帧边界扫描与逐帧解码 |
| `src/session-unpack/zip.js` | ZIP 中央目录解析与条目读取 |
| `src/session-unpack/paths.js` | home / session 日志定位 |
| `src/session-unpack/catalog.js` | 会话目录：列举会话、按标题定位、读日志摘要 |
| `src/session-unpack/log.js` | 制品读取与事件解析 |
| `src/session-unpack/transcript.js` | 事件流 → 轮次、范围解析、transcript 与目录渲染 |
| `src/session-unpack/artifacts.js` | 三产物写出 |
| `src/index.js` | 宿主入口：`ctx.tools.register` 注册 `unpack_session`，以及越界读取的批准 |

几个关键决定：

- **自己扫 Zstandard 帧边界**：帧头自述布局、块头自述大小，所以不解压也能走边界；然后逐帧
  `zstdDecompress`。官方 `session-persistence-jsonl` 的 zstd.ts 也是纯字节扫描。
- **解压不阻塞宿主**：逐帧解压走 `node:zlib` 的异步接口（在 libuv 线程池里跑），事件流解析与
  transcript 渲染每 200 个事件 / 50 轮把事件循环让回宿主。
- **可取消**：每帧之间、每批事件之间检查 `exec.signal`，被取消时抛 `AbortError`，**不留下半成品目录**
  （目录在产物都备好之后才建）。
- **ZIP 自己读**：EOCD + 中央目录 + local header，异步 `inflateRaw` 解 deflate；**ZIP64 明确报错**，不猜。
  包里的日志条目可以是明文，也可以是压缩的 `.jsonl.zstd`（复用同一套帧解码）。
- **宿主半不 import 任何 Harness 包**：`ctx.tools.register` 接受纯对象（`defineTool` 只是类型辅助），
  zstd/zip 全用 `node:zlib` 手写。
- **默认只读要的那一段**：`session.jsonl` 只写导出的那几轮（`fullEvents` 才给全文），`transcript.md`
  裁到同一个范围。模型读到的东西和它要读的东西一样多 —— 上下文省在产物上，不省在嘴上。
- **轮次带事件区间**：每轮知道自己占事件流的哪一段，所以范围既能裁 transcript，也能裁原始事件。
- **列举会话不解整个日志**：压缩日志按帧解码，读到带标题的那一帧就停；标题匹配不上时列出候选让调用方选。
- **产物默认落临时目录**：不污染用户仓库；`out` 可以覆盖。
- **source 可以不给**：默认就是当前正在跑的 dsh 的家目录，模型不必猜路径；session id 的
  `session-` 前缀可省，会话目录本身也能直接当 source —— 三处最容易猜错的地方都收了。
- **越界读取一定先问**：即使目标路径看起来无害（它必须是个能解出 session 的制品），也先要批准。

## 依赖的宿主契约

- `ctx.tools.register`：注册工具；
- `ctx.approval`：越界读取的批准。

## 构建与测试

```sh
cd packages/session-unpack
npm install
npm run bundle          # 产物在 lib/（不进版本库）
```

测试在仓库根目录：

```sh
node --test tests/host-session-unpack.mjs      # 解压本身
node --test tests/host-tool-registration.mjs   # 工具注册与批准顺序
```

`host-session-unpack.mjs` 在磁盘上造出三种制品（多帧 zstd / 明文 jsonl / zip），覆盖帧扫描与解码、
安装目录定位、transcript 渲染、锚点（文字与轮次号）、锚点不存在、三产物写出、zip 导出、
**zip 里装的是压缩日志**、**zip 里有多个代次时取最新**、纯 jsonl，
以及**取消后停止**、**解压期间事件循环仍在跑**，
还有范围这一套：**只要最后几轮**、**读到某轮为止**、**事件流只剩导出的那几轮**、
**`fullEvents` 给全文**、**目录模式只出清单**、**跳过工具调用**、**长消息截断**、
**按标题定位**、**空范围报错**、**空会话不报错**，
以及轮次号这一套：**轮次号写成数字**、**轮次号写成文字**、**轮次号不存在时报出最高轮次**、
**从目录里把时间抄回来继续读**。

`host-tool-registration.mjs` 用一个假上下文驱动注册进来的工具，覆盖注册形状、
**越界先批准后读盘**、工作区内免问、full-access 免问、已授予目录免问、被拒后不留产物，
以及**按标题解开会话**、**id 与标题不同时给**、
**省略 source 时读当前 dsh 的家目录**、**session id 省略 session- 前缀**、
**session 目录直接当 source**、**配置里的 dshHome 压过当前家目录**、
**锚点和时刻两种类型都收**、**数字轮次号一路走到导出范围**。

## License

MIT

# 译站进阶使用与维护参考

日常使用请阅读[译站使用指南](../README.md)。以下命令均以项目根目录为工作目录。涉及转译和投稿的示例会使用对应账号的额度或提交稿件，请按需执行。

## 工程结构和本地调试

项目采用 npm workspaces。根目录的 `package.json` 仅声明 ESLint、Prettier 和 esbuild 等公共开发工具。`.npmrc` 使用 nested 安装策略，三个工作区各自管理依赖，版本由根目录的 `package-lock.json` 锁定。

| 目录 | 内容 |
|---|---|
| `frontend/` | Vue 工作台、播放器、试听和 Vite 配置 |
| `cli/` | 通过账号令牌调用服务的独立 npm 命令行客户端 |
| `backend/server/` | Node.js API、SQLite、转录、配音、音视频处理和投稿 |
| `backend/test/` | 离线单元测试及转录和投稿流程测试 |
| `shared/` | 前后端共用的音色及标题规则 |
| `scripts/` | 开发、下载器准备及构建脚本 |
| `data/studio/` | SQLite 任务库、账号、封面和本地预览资源 |
| `data/output/` | 视频、字幕、转录记录、试听、音色和 API 缓存 |

在根目录运行 `npm run dev`。前后端共用本机 3928 端口，Vue 通过 Vite 热更新，后端和共享模块变动会重启服务。热更新默认使用本机 24678 端口，开启[局域网访问](../README.md#局域网访问可选)时与工作台共用端口。调试时避免修改正在执行长任务的后端。开发和正式模式共用同一份本地数据，切换模式前请停止旧服务。

给前端添加依赖使用 `npm install -w frontend 包名`，后端使用 `npm install -w backend 包名`。公共开发依赖使用 `npm install -D 包名`。运行 `npm test` 验证转录和模拟投稿，运行 `npm run lint` 检查代码。

## 本地命令行转录

先在工作台用管理员账号保存 OpenAI API Key。首次从源码单独运行转录前，执行 `npm run tools` 准备下载工具。macOS 也可以双击 **视频转中文.command**，粘贴单个视频链接后按回车。默认按 1080p 处理完整视频，忽略分享链接中的播放起点和播放列表参数。

使用便携包时，将下方命令中的 `npm run transcribe --` 换成解压目录下的 `./transcribe.command`（macOS）、`.\transcribe.cmd`（Windows）或 `./transcribe.sh`（Linux）。

在项目目录运行以下命令。链接请保留引号，以免终端把问号和 & 当作特殊字符。

```sh
npm run transcribe -- "https://www.youtube.com/watch?v=VIDEO_ID"
```

需要其他清晰度时可任选一种写法。

```sh
npm run transcribe -- -r 720p "https://youtu.be/VIDEO_ID"
npm run transcribe -- --resolution 1440 "https://youtu.be/VIDEO_ID"
npm run transcribe -- -r 4K "https://youtu.be/VIDEO_ID"
```

脚本优先选择不超过目标档位的最高可用分辨率。如果只有更高的档位，会选较小的一档。保留下载源的实际尺寸，不拉伸画面。例如某些标为 1080p 的视频实际为 1920×1072。终端会显示实际尺寸。

| 参数 | 用途 |
|---|---|
| `--local "视频.mp4"` | 直接处理本地视频，保留原分辨率，替代链接 |
| `--voice custom` | 智能定制音色（默认），复用同一视频已选定的音色。首次使用可直接生成整片 |
| `--voice cedar` | 手动选择音色，也可指定 marin、alloy、coral、ash |
| `--voice adaptive` | 使用原声自适应 |
| `--original-mix rnnoise:35,80` | RNNoise + 动态混音，依次指定抑制后的背景声和停顿时的原声音量百分比 |
| `--original-mix 8,80` | 动态压低原声，两个整数分别为配音时和长间隙的原声音量百分比，省略则关闭 |
| `--preview --start 56` | 仅从第 56 秒开始生成最长 30 秒的试听。省略 `--start` 从片头开始 |
| `-o "结果目录"` | 更改输出目录，默认使用 `data/output/`。缓存跟随输出目录 |
| `--jobs 2` | 减少并发请求，默认 4，范围 1 到 8 |
| `--font "/路径/字体.ttf"` | 指定简体中文字体 |
| `--render-again` | 重新合成，已有的 API 结果优先复用，缺少的部分仍会请求 |
| `--help` | 列出所有选项 |

## 译站服务端 CLI

独立客户端 `yizhan-studio-cli` 使用当前译站用户的令牌访问工作台。运行 `npx yizhan-studio-cli --help` 可免全局安装直接调用，下文的 `yizhan` 也可替换为 `npx yizhan-studio-cli`。原有 `npm run transcribe` 仍可直接在本地运行。打开「设置 → CLI 访问令牌」，创建有效期为 30 天、90 天（默认）、365 天或永久的令牌。永久令牌不会自动过期，仍可撤销。

用户库会自动升级到版本 4。新令牌在服务端加密保存，有效期内可在本账号设置页点击「查看」并复制，60 秒后自动隐藏。请保留 `data/studio/.settings-key`。旧版令牌只有摘要，仍按原有效期使用，无法回看。需要回看时请新建令牌并更新客户端配置，再撤销旧令牌。复制令牌后，在 macOS 上可直接从剪贴板配置。

```sh
npm install -g yizhan-studio-cli
pbpaste | yizhan config set --endpoint http://127.0.0.1 --port 3928 --token-stdin
yizhan whoami
yizhan transcribe "https://youtu.be/VIDEO_ID" --voice custom --wait
yizhan publish TASK_ID --visibility private --yes
```

默认配置文件为 `~/.config/yizhan/config.json`，内含明文令牌，请妥善保管。可用 `--config` 切换文件，或用 `--endpoint`、`--port`、`--token` 单次调用。改密或停用账号时撤销全部令牌，退出浏览器会话不会撤销。投稿默认公开，需传入 `--yes` 确认。详见 [CLI 使用说明](https://github.com/EsunR/yizhan-studio/blob/main/cli/README.md)。

CLI 1.2.0 起，开启局域网访问后可用 `--endpoint http://192.168.1.20 --port 3928` 连接私有 IPv4 地址。HTTP 明文传输令牌，仅在可信内网使用。公网服务请使用 HTTPS。若需要客户端代理，可在 `config set` 或单次命令中加 `--proxy http://127.0.0.1:7890`，支持 HTTP、HTTPS、SOCKS5。用 `--no-proxy` 直连，`--proxy auto` 恢复自动选择。自动模式默认直连本机和内网 IP，公网读取 `HTTPS_PROXY`、`HTTP_PROXY`、`ALL_PROXY` 和 `NO_PROXY`。客户端代理只影响 CLI 到译站的连接，服务端的 Nginx 反代配置见[下文](#nginx-https-反向代理)。

开发时使用 `npm run cli -- --help`。从仓库根目录运行 `npm pack -w cli` 生成可本地安装的包。维护者可通过 `npm publish -w cli --access public` 独立发布 CLI，后续发布先递增 CLI 子包版本并同步锁文件。

### 让 AI Agent 调用译站

仓库内的 [yizhan-video Skill](https://github.com/EsunR/yizhan-studio/blob/main/skills/yizhan-video/SKILL.md) 通过 npx 调用最新版 CLI。项目根目录的 `AGENTS.md` 指向该文件。首次使用会引导你在本机配置接入点和 CLI 令牌，无需将令牌发给 Agent。

Skill 的配置保存在 `skills/yizhan-video/config.json`，与 `SKILL.md` 同目录。所有 Skill 命令都显式传入 `--config`，不依赖独立 CLI 的全局配置。在项目根目录可运行 `npx --yes yizhan-studio-cli@latest config show --config skills/yizhan-video/config.json` 查看配置状态。目录内的 `.gitignore` 会忽略含令牌的配置。分享或安装到其他目录时只复制 `SKILL.md` 和 `.gitignore`，在新位置重新配置。

可将下列示例中的链接替换为实际视频链接后发给 Agent。

> $yizhan-video 将 https://youtu.be/VIDEO_ID 转译为 1080P 中文配音和字幕，下载成片，先不投稿。

> $yizhan-video 用智能定制音色转译 https://youtu.be/VIDEO_ID ，完成后自动投稿到当前 B 站账号，仅自己可见，并返回投稿回执。

## 三种配音模式与 30 秒试听

在新建任务时输入链接，或在已有任务中选「试听其他配音」。设定起点（秒）后点击「生成 30 秒试听」。试听会在后台继续，重新打开同一链接和起点可找回结果。切换视频上方的版本会保留播放位置，正式任务的配音由上方的模式和音色决定。试听不会创建整片任务，也不会投稿。只有点击「开始转录」或「创建并启用自动投稿」才会处理整片。

- 智能定制音色和手动选声使用相同的原声转写、中文翻译、回听校验和字幕流程。第一次会从所选片段在本地估算音高分布与适合中文译稿的语速，用文字描述和通用中文样稿创建 [OpenAI 定制音色](https://developers.openai.com/api/docs/guides/custom-voices)。不使用真人录音克隆声音。程序会先朗读译稿中的一段，若音高明显不符会再选一次。音高判断可能受背景音乐或多人对话影响，建议先选择主讲人单独说话的片段。
- 每个视频的音色标识保存在 `data/output/视频ID/.custom-voice.json`。在同一输出目录下，更换试听起点、清晰度、重启程序或重试都会沿用同一个标识。未试听直接开始时，整片会先选声，之后试听也会复用。全片使用一种声音，各次朗读的语气、停顿和措辞细节可能有差别。请保留本地音色记录及 OpenAI 项目中的对应音色。若记录丢失、损坏或音色无法访问，程序会提示恢复，避免中途换声。
- 定制音色由 GPT-Live 分段朗读。遇到静音、断线或朗读不完整时，同一段最多重试两次，成功的语音按音色和文稿缓存。费用按 [OpenAI 语音会话时长](https://developers.openai.com/api/docs/guides/voice-latency-cost) 计算，每分钟 0.05 美元，另计转写、翻译与回听。会话包括等待和静音，分段及重试会产生额外用量。中断后没有最终秒数的请求会用已收到音频时长与最近回报的较大值估算，并在费用记录中标明。
- 手动选声可在五款预设音色中选一款用于全片。本地样音免费，使用原片新生成的 30 秒试听按用量计费，播放已有试听不重复调用模型。
- 原声自适应通过 [OpenAI 实时翻译](https://developers.openai.com/api/docs/guides/realtime-translation) 将原声直接译成中文语音，跟随语气与音高。模型不保证还原说话人的身份或每个术语。程序按停顿分段，逐段对齐，校验成品音频并核对译文。请特别复听多人讨论、姓名、数字、术语和片尾未讲完的句子。
- 原声自适应的试听与整片共用配音恢复流程。若原声有转写结果，但自适应配音为空、静音、过短或没有可用文稿，程序会重试两次。仍失败时，在片段中部较安静的位置切成两段，各翻译一次。每段至少保留 2 秒，不挪用相邻片段。短于 4 秒或任一半仍失败时，用原文翻译和 Cedar 固定音色补配该段，并做回听校验。若仍无有效配音，任务会报出片段编号和时间，避免带着缺失的语音投稿。
- 校验记录中，`recovery` 的 `retry`、`split`、`fixed` 分别表示重试成功、重新切分、固定音色补配。后两种都会标记 `review: true` 并保留核对建议。已启用的自动投稿会照常执行，如需先复听，请在重试任务前关闭自动投稿。重试和补配会额外计费，重新运行时可复用已成功的请求及恢复方式。鉴权失败和额度不足等服务错误不会触发音色切换。
- 有本地原片时直接截取，有对应成片时自动生成免费对照片段。否则通过 yt-dlp 下载所选区间。试听视频最高 720p，长度受剩余片长限制，整片分辨率由新任务单独决定。若片头没有说话声，可调整起点再试。
- 同一视频的试听按起点和模式保存在 `data/output/视频ID/previews/起点/`。原声和配音视频可以直接播放，每个音色单独保存 API 缓存和 `costs.json`。重播免费，生成新片段或新音色会按用量计费。工作台费用估算包含试听，单个正式任务单独计价。
- [GPT-Realtime-Translate](https://developers.openai.com/api/docs/models/gpt-realtime-translate) 按发送的音频时长估算，每分钟 0.034 美元，包含每段末尾附加的 1.5 秒静音。另计原声转写、配音回听和译文核对。实际金额以 OpenAI 账单为准。

## 原声处理

在「新建任务 → 原声处理」选择模式。建议先用有对白和停顿的片段试听。两档滑块分别控制背景声和停顿时的音量（0%～100%），前者不能超过后者，中文配音音量保持不变。

| 模式 | 默认值 | 混音方式 |
|---|---|---|
| 关闭（默认） | — | 只播放中文配音 |
| 动态压低原声 | 8% / 80% | 配音时压低整条原音轨，配音片段间隙至少 1 秒时恢复原声 |
| RNNoise + 动态混音 | 35% / 80% | 原片说话时使用降噪滤镜移除的声音作为背景。检测到原片人声连续偏低至少 0.35 秒时，平滑切回原音轨 |

RNNoise 在本机运行，使用内置的 [sh.rnnn 模型](../backend/models/README.md) 和 FFmpeg 的 `arnndn` 滤镜，无需 Python、GPU、独立服务或运行时下载。它可能残留原片对白或损失部分音乐。若环境不支持，任务会在请求转译前提示，可改用动态压低原声。

试听和成片按模式和音量分别保存，改参数后需要生成对应版本，已有 API 缓存可复用。重试沿用原任务设置。工作台仍按视频、分辨率、音色去重。

整片处理时，原音轨按 10 秒分块扫描，再按需读取分段。每小时原音轨约需 165 MiB 临时磁盘空间，配音完成后释放。普通动态压低每小时约需 7 MiB 临时空间。RNNoise 按 10 毫秒分帧，最多暂存 0.35 秒待判断音频，先将背景音写入临时文件再合成视频。每小时单声道约需 330 MiB，立体声约需 660 MiB，合成结束后清理。

## 转录队列与自动重试

工作台和远程 CLI 提交的整片任务共用队列。每个服务实例最多同时转录 3 个视频，所有账号共享这 3 个名额。同一账号下，同一视频的不同版本共用缓存，仍会依次处理。其他视频可以先开始。单片内部的分段并发仍由 `--jobs` 控制。

首次执行失败后，任务最多自动重试 9 次，每组 3 次。第 3、6 次重试失败后分别等待 5 分钟，第 9 次重试仍失败就停止。等待期间不占并发名额，工作台会显示最近一次错误和最早恢复时间。重启服务后会沿用剩余等待时间。可以随时取消，手动点击「重试」会重新计数。

密钥无效、额度不足、磁盘已满等明确需要人工处理的错误会直接停止。重试会复用已有缓存，未缓存的请求可能额外计费。此策略仅适用于整片队列，试听、单次 API 请求和配音片段沿用各自的恢复逻辑。自动投稿只在转录成功后入队，投稿失败不会触发转录重试。

## 输出和重跑

每个视频在 `data/output/视频ID/` 下有单独的目录。不同分辨率分开保存。本地视频使用文件内容生成标识。

- `1080p/source.mp4` 是下载的原片，保留原声。处理本地文件时，原片留在原处。
- YouTube 任务的 `1080p/title.txt` 保存原标题，`1080p/titles.json` 记录原标题和完整中文译名。翻译使用现有 OpenAI 文本模型，按「标题翻译」统计费用，同一原标题可复用缓存。
- `1080p/普通话AI配音-cedar.mp4` 是成片。默认只保留中文旁白。混音后，成片、字幕和校验文件名都会带上模式和音量，例如 `普通话AI配音-cedar-原声8-80.mp4` 或 `普通话AI配音-cedar-RNNoise35-80.mp4`。简体字幕直接显示在画面中。
- `1080p/中文字幕-cedar.srt` 是可以编辑的独立字幕。修改它不会改变已经压制的成片。
- `1080p/文稿与校验-cedar.json` 保存各段原文、译文、回听转写和时间。译文中竖线表示分行。脚本按停顿划分语音，长静音处留白，字幕根据各段语速和停顿近似对齐。手动与智能定制模式下，数字不一致、相似度较低或语速过快时会自动尝试重配一次。自适应模式的文件名以 `-adaptive` 结尾，核对建议记录在 `note` 中。建议先复听 `review: true` 的片段，尤其是年份、人名和金额。回听转写也可能出错。
- `costs.json` 记录同一视频最近一次运行和累计的分项费用。隐藏文件 `.api.sqlite3` 保存请求用量、文稿和语音缓存。删除它会失去该视频的缓存和累计记录。

中途失败可以重跑相同命令。已完成的成片默认跳过。改变分辨率时，如果提取的音轨和请求内容一致，可以复用缓存。更换输出目录或源音轨、改变配音选项等可能产生新费用。旧版自适应配音重新合成时，音频采样的细微差异可能触发新的回听校验。

## 用量与隐私

整片转录和试听都使用任务所属用户在「设置」中保存的 OpenAI API Key。下载使用 yt-dlp，合成使用本机 FFmpeg。仅向 OpenAI API 提交视频标题、音频片段和文稿，未将整段视频上传给模型。配音需要网络支持连接到 api.openai.com 的 HTTPS 和 WebSocket 服务。

脚本按 API 回传的秒数、文本和音频 token 计算美元估价，包含校验和重配。计价依据为 [GPT-Transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe)、[GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) 和 [GPT-Realtime-2.1 mini](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini) 的标准价格。单价保存在 `backend/server/ledger.js` 的 `rates`，不会联网自动更新。转写缺少用量时用时长估算，缺少 token 总数的调用列为未计价。中断后未收到用量的请求、折扣和税费可能影响账单，实际扣费以 [OpenAI 用量后台](https://platform.openai.com/usage) 为准。

## 账号与存储

用户和会话保存在 `data/studio/users.sqlite3`。OpenAI 密钥以加密形式保存，解密需要同一目录的隐藏文件 `.settings-key`。管理员沿用原目录，其他账号使用 `data/users/<用户编号>/studio/` 和 `data/users/<用户编号>/output/`。能读取完整数据目录的本机用户也能访问其中的凭据，请保护本机文件权限和备份。本地命令行默认使用管理员的设置，请先在网页中完成配置。

- 服务使用 Node.js 24、Express 和内置 node:sqlite。界面使用 Vue 3 和 Vite。试听和整片通过独立的 Node.js 子进程执行。AI 仅使用 OpenAI。密钥在用户设置中配置。
- [biliup 官方项目](https://github.com/biliup/biliup) 的 npm 命令行包 @biliup/cli 锁定为 1.5.1。Node.js 通过本地终端启动扫码程序，使用 auth status 在线核实账号，投稿前再核对 UID，通过 upload 提交。无需单独部署 biliup 服务或数据库。
- 管理员的任务和投稿记录放在 `data/studio/studio.sqlite3`。登录文件 `data/studio/biliup/account.json` 是本机敏感凭据，未加密，请勿分享或放进版本库。二维码只在等待登录时临时提供给本机网页。
- 管理员的媒体、字幕、费用和缓存放在 `data/output/`。转录概览汇总工作台任务记录的费用估算。
- 启动时会继续排队中的任务，意外中断的转录将标记为失败，需要手动重试。不要同时启动多个服务实例处理同一数据目录。

### SQLite 自动迁移与恢复

升级前请先停服，完整复制一次 `data/`，保留隐藏文件。用新版本打开原数据目录即可自动升级，无需执行 SQL。请为待升级的数据库预留备份和临时文件空间，尤其是含音频缓存的目录。

- 启动时先迁移用户库和已启用账号的任务库，成功后才开始处理队列。任务库 v4 新增原声音量设置，已有任务默认关闭混音。v5 新增自动重试次数与下次重试时间，已有任务默认计数为零，不会自动重启历史失败任务。删除任务时仍会保留投稿并将任务关联置空。每个视频的 `.api.sqlite3` 费用和缓存库在下次使用时单独升级。
- 已有库在升级前会在同目录的 `backups/` 下生成一份快照，包含 WAL 中已提交的记录。管理员的任务库和用户库备份位于 `data/studio/backups/`。日志会记录备份路径。新建空库、版本已是最新的库不会生成备份。
- 备份或校验失败会中止升级。每个库的全部待执行步骤在同一事务中完成，任一步失败都会回滚该库的数据、表结构和版本号。其他已经升级的库保持原状。排除故障后重启服务或重试对应任务即可。遇到比程序支持的版本更高的库时，请换用匹配的新版程序。

如需手动恢复，先停止服务和转录进程，将目标数据库及同名的 `-wal`、`-shm`、`-journal` 文件一起移到安全位置。将选定的备份**复制**到原目录并改回原文件名（包括 `.api.sqlite3` 开头的点），用兼容版本启动。恢复会丢失快照之后的改动，也可能恢复旧密码和会话。自动备份仅包含单个数据库。恢复整套应用还需要媒体文件、B 站登录文件和与用户库匹配的 `data/studio/.settings-key`。备份含敏感数据，请妥善保管，确认升级成功后可按需清理。

开发时在 [schema.js](https://github.com/EsunR/yizhan-studio/blob/main/backend/server/schema.js) 对应列表末尾追加连续编号的同步迁移步骤，保留已发布的步骤。框架通过 `PRAGMA user_version` 记录各库版本，未带版本号的 `v1.0.0` 库从 0 开始。步骤内不要自行提交事务。运行 `npm test` 可验证旧版升级和失败回滚。

## 安装与打包

在 macOS 上安装 Node.js 24 或更高版本、FFmpeg（含 ffprobe）和中文字体。首次安装和构建在根目录执行以下命令。

```sh
brew install node ffmpeg
npm ci --include=optional
npm run build
npm start
```

首次构建或开发启动会用 curl 下载官方独立版 yt-dlp 到 `backend/bin/` 并校验 SHA-256，后续复用。版本和平台校验值在 `scripts/tools.js` 中。使用独立 CLI 前也可以先执行 `npm run tools`。

每次运行 `npm run build` 都会在临时目录中用 Vite 编译页面、esbuild 打包 API 与 CLI，再将前端、后端、运行依赖和下载器写入 `dist/`。项目内运行 `npm start` 与开发模式共用项目根目录的 `data/`。构建不包含密钥、登录状态、任务库、视频或已保存音色。

复制整个 `dist/` 到相同系统和 CPU 架构的机器后，进入该目录执行 `npm start`，无需安装 npm 依赖。目标机仍需 Node.js 24+、FFmpeg、ffprobe 和中文字体。可设置 `YIZHAN_HOME` 指向独立的应用根目录，程序会在其下的 `data/` 保存所有账号的配置和应用数据。备份时先停止服务，再完整复制 `data/`，包括隐藏文件。从旧版迁移时，将原来的 `.studio/` 移到 `data/studio/`，将 `output/` 移到 `data/output/`。如目标已存在，请先备份并核对内容，避免覆盖。

## Docker 构建与发布

在项目根目录执行以下命令即可构建本机架构的 Linux 镜像。宿主机只需安装 Docker，无需预先运行 `npm install` 或 `npm run build`。

```sh
docker build -t yizhan:local .
```

镜像包含 Node.js 24、FFmpeg、ffprobe、RNNoise 权重、简体中文字体、yt-dlp 和 biliup。发布阶段会用容器内 FFmpeg 实际加载权重并处理一小段静音，失败则停止构建。构建阶段使用 Python 3、make 和 g++ 编译 node-pty，运行镜像不需要安装这些编译工具。构建时需要访问 Docker Hub、Debian、npm 和 GitHub。`.dockerignore` 只允许构建所需文件进入上下文，排除了本机依赖、`dist/`、`.env` 和应用数据。

### 启动工作台

先停止本机开发服务或旧容器，避免多个实例同时操作同一份数据。Compose 将 `./data` 挂载到 `/app/data`。首次部署时先创建数据目录，已有目录会保留原内容。

```sh
mkdir -p -m 700 data
export YIZHAN_UID="$(id -u)" YIZHAN_GID="$(id -g)"
docker compose up -d --build
docker compose ps
```

打开 [本地工作台](http://127.0.0.1:3928)。用 `docker compose logs -f` 查看日志，用 `docker compose down` 停止服务并保留数据。若要换端口，在启动前执行 `export PORT=43928`，通过 `http://127.0.0.1:43928` 访问。

### Docker 局域网访问

默认只发布到宿主机的 `127.0.0.1`，仅设置 `YIZHAN_ALLOW_LAN=1` 不会改变 Docker 的端口映射。先在本机修改管理员初始密码，再编辑 `compose.yaml` 中的 `services.yizhan`，按下面的示例修改 `ports` 和 `environment`，保留其他配置。

```yaml
services:
  yizhan:
    ports:
      - "0.0.0.0:${PORT:-3928}:${PORT:-3928}"
    environment:
      PORT: "${PORT:-3928}"
      YIZHAN_ALLOW_LAN: "1"
```

运行 `docker compose up -d` 应用配置。其他设备可通过 `http://192.168.1.20:3928` 访问，将示例 IP 换成宿主机的内网 IPv4 地址。`0.0.0.0` 会将端口发布到所有 IPv4 网卡。工作台使用明文 HTTP，请仅在可信局域网中开启，避免暴露到公网。

要恢复仅本机访问，将 `ports` 中的 `0.0.0.0` 改回 `127.0.0.1`，将 `YIZHAN_ALLOW_LAN` 设为 `"0"`，再运行 `docker compose up -d`。

### Nginx HTTPS 反向代理

以下示例适用于 Nginx 在宿主机上终止 HTTPS，译站运行在同一台机器的正式环境。先通过本机工作台修改管理员初始密码。请勿直接向公网发布 3928 端口或开发服务器。

1. 保持 `127.0.0.1` 端口绑定和默认关闭的局域网开关。在 `compose.yaml` 的 `services.yizhan.environment` 下添加 `YIZHAN_PUBLIC_ORIGIN: "https://studio.example.com"`，将域名替换为实际域名。使用新版 Compose 文件也可直接在 `.env` 中写入 `YIZHAN_PUBLIC_ORIGIN=https://studio.example.com`。运行 `docker compose up -d` 应用配置。源码构建后可用 `YIZHAN_PUBLIC_ORIGIN=https://studio.example.com npm start` 启动。
2. 在已配置证书的 Nginx HTTPS `server` 中使用以下配置。按实际情况调整上游端口。若 Nginx 和译站在同一个 Docker 网络的两个容器内，可将上游改为 `http://yizhan:3928`。

```nginx
location / {
    proxy_pass http://127.0.0.1:3928;
    proxy_set_header Host $http_host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

3. 检查并重载 Nginx，再从浏览器访问配置的 HTTPS 地址。应用只接受一个明确的 HTTPS 来源。若外部端口为 8443，配置应写为 `https://studio.example.com:8443`。不要附加路径、查询参数或通配符。

若返回 403，请核对容器已更新到支持反代的版本、应用配置已生效、`Host` 保留了外部域名和端口，且 `X-Forwarded-Proto` 是 `https`。浏览器发送的 `Origin` 必须与配置一致，请勿在代理中覆盖或清空它。译站只接受来自本机或内网 IPv4 地址的上游连接。可查阅 [Nginx 请求头转发说明](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header)。

### 推送到镜像仓库

登录目标仓库，把示例中的域名、命名空间及版本号改成自己的。以下命令发布刚构建的单架构镜像。

```sh
export YIZHAN_IMAGE=registry.example.com/your-team/yizhan:1.0.0
docker tag yizhan:local "$YIZHAN_IMAGE"
docker push "$YIZHAN_IMAGE"
```

如果要在 Apple 芯片的 Mac 上为 x86 服务器发布，使用 `docker buildx build --platform linux/amd64 -t "$YIZHAN_IMAGE" --push .`。目标机只需准备 `compose.yaml` 和 `data/`，设置相同的 `YIZHAN_IMAGE` 与目标机数据目录所有者的 `YIZHAN_UID`、`YIZHAN_GID`，运行 `docker compose up -d --no-build --pull always`。

## 自动发布版本

推送到 `main` 或手动运行 **Desktop builds** 只会构建和测试。发布新版本时，先确认待发布提交已经推送到 GitHub，再为该提交创建版本标签。例如发布 1.0.1 可执行以下命令。

```sh
git tag v1.0.1
git push origin v1.0.1
```

三平台全部通过后，Actions 会校验三个原始压缩包的 SHA-256，发布 Release 和校验清单，再为同一提交构建 Linux amd64 与 arm64 镜像。稳定版使用 `esunr/yizhan-studio:1.0.1`，GitHub 最新稳定版同时更新 `latest`。形如 `v1.0.1-rc.1` 的标签创建预发布版，不更新 `latest`。

维护者在 GitHub 仓库 **Settings → Secrets and variables → Actions** 配置以下三项，Docker Hub 目标仓库设为 Public。

| 位置 | 名称 | 值 |
|---|---|---|
| Variables | `DOCKERHUB_USERNAME` | `esunr` |
| Variables | `DOCKERHUB_IMAGE` | `esunr/yizhan-studio`，不带网址或版本号 |
| Secrets | `DOCKERHUB_TOKEN` | 在 Docker Hub 创建的 Read & Write 访问令牌 |

配置缺失时只构建镜像，不会推送。配置完成后，打开 [Docker Hub 工作流](https://github.com/EsunR/yizhan-studio/actions/workflows/docker.yml)，点击 **Run workflow**，选择 `main` 并输入已发布的标签即可补发镜像。请勿在源码、变量或日志中填写访问令牌。

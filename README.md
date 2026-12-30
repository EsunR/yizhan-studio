# 译站 · YouTube 中文转录与 B 站投稿

## 下载并启动

打开 [GitHub Releases](https://github.com/EsunR/yizhan-studio/releases/latest)，在 Assets 中下载与当前电脑匹配的压缩包和 `SHA256SUMS` 校验清单。请解压到当前用户有写入权限的目录。压缩包内含 Node.js 24、FFmpeg、ffprobe、yt-dlp、biliup 和应用依赖。

| 平台 | 压缩包 | 启动工作台 |
|---|---|---|
| macOS · Apple 芯片 | `yizhan-studio-macos-arm64.tar.gz` | 双击 `start.command` |
| Windows 10/11 · x64 | `yizhan-studio-windows-x64.zip` | 双击 `start.cmd` |
| Linux · x64，建议 Ubuntu 24.04 | `yizhan-studio-linux-x64.tar.gz` | 在解压目录运行 `./start.sh` |

在启动文件旁复制 `.env.example` 为 `.env`，填写 `OPENAI_API_KEY`。启动后打开 [本地工作台](http://127.0.0.1:3928)。首次使用请确认系统有简体中文字体，Ubuntu 可安装 `fonts-noto-cjk`。命令行转录使用同目录下的 `transcribe.command`、`transcribe.cmd` 或 `transcribe.sh`，参数见下文。升级时先停服，在新目录解压后将原有 `data/` 和 `.env` 迁入。

[GitHub Actions](https://github.com/EsunR/yizhan-studio/actions/workflows/build.yml) 的开发构建保留 30 天，已发布的 Release 附件独立保存。每个平台独立安装原生模块、校验下载器和音视频工具、运行离线测试、启动打包后的服务并检查页面和 SQLite。CI 无需 OpenAI 或 B 站凭据。便携包未经 Apple 公证或 Windows 代码签名。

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

## 从源码启动

在 macOS 上完成文末的依赖安装后，可双击 **启动译站.command**，或在项目目录运行以下命令，再打开 [本地工作台](http://127.0.0.1:3928)。

```sh
npm run build
npm start
```

启动后保持终端运行。关闭浏览器不会停止后台队列。终端中按 Ctrl+C 可以停止服务。仅本机可访问，不要代理到公网。其他本机用户或进程可能访问工作台，请在可信的个人电脑上使用。

## 使用流程

1. 在「转录工作台」点击「新建任务」，填写单个 YouTube 链接。默认 1080p、原声自适应。选择「智能定制音色」可先用原片试听 30 秒，正式配音时沿用这款音色。也可以选「手动选择音色」，点击五种音色下方的「试听」免费播放本地样音，点名称选用。只做转录不需要登录 B 站。
2. 在任务列表查看进度。每次只处理一个转录或投稿，已就绪的投稿优先。可以取消转录、重试失败任务，已完成的 API 请求尽量复用缓存。进度百分比按阶段估算。
3. 译站会记录 YouTube 原标题和中文译名，两者都可搜索。没有填写任务名称时，默认显示中文译名。进入任务可以切换原视频与中文成片，在同一位置比较。点击字幕跳转，或下载视频和 SRT。需要复听的段落可以下载校验记录核对。若原片编码不受浏览器支持，可将原片下载到本地播放。
4. 点右上角「登录 B 站」，使用哔哩哔哩客户端扫码并在手机确认。当前版本一次管理一个账号。退出本机登录会移除本应用的凭据。
5. 默认手动投稿。点击「投稿到 B 站」，检查账号，填写标题、分区、标签和简介。手动和自动投稿均默认「仅自己可见」，需要公开时请明确选择「公开」。程序在提交前预演并校验可见范围，按转载方式附加原链接及 AI 配音说明。请只投稿有权翻译和转载的视频。
6. 手动投稿预填中文译名，自动投稿可留空等待翻译，也可以单独编辑投稿标题。译站会在标题前加一次「【中配】」，例如「【中配】大模型如何在手机上运行」。默认标题超过 80 字时仅缩短投稿用的标题，保留完整译名。
   在新建任务时开启「完成后自动投稿」，登录并填写投稿信息。**该任务成功转录后会立即进入投稿队列，即使存在建议复核的段落。** 处理中可以关闭自动投稿。取消转录会清除自动投稿设置，失败重试会保留尚未取消的设置。
7. 在「投稿记录」检查结果。已投稿表示 biliup 确认了提交。审核和上线结果以 [B 站创作中心](https://member.bilibili.com/platform/upload-manager/article) 为准。若网络中断且回执不明确，系统将标记为「待核实」，不会自动重发。先确认创作中心的记录，再填写稿件 ID 或确认未提交。

### B 站要求短信验证时

私密投稿预上传遇到 601 时，译站保留原稿件并暂停，在工作台弹出安全验证。点「获取验证码」，在本机弹窗里输入 B 站发来的 6 位短信验证码，再点「验证并继续投稿」。关闭弹窗后可以在「投稿记录」中重新打开。验证码仅从本机转交 B 站，验证会话在内存里保留 5 分钟。过期后请刷新验证。其他验证类型和公开稿件不会通过这个流程自动续投。

验证通过后，译站使用 B 站为该账号分配的上传地址传输中文成片，调用 biliup 预演并提交。译站会核对标题、账号、来源、视频和私密标记。投稿回执与可见范围分开显示，只有创作中心回查确认后才标记「B 站已确认仅自己可见」。

## 存储、运行环境与测试

- 服务使用 Node.js 24、Express 和内置 node:sqlite。界面使用 Vue 3 和 Vite。试听和整片通过独立的 Node.js 子进程执行。AI 仅使用 OpenAI。FFmpeg 和 .env 的配置见下文。
- [biliup 官方项目](https://github.com/biliup/biliup) 的 npm 命令行包 @biliup/cli 锁定为 1.5.1。Node.js 通过本地终端启动扫码程序，使用 auth status 在线核实账号，投稿前再核对 UID，通过 upload 提交。无需单独部署 biliup 服务或数据库。
- 任务和投稿记录放在 `data/studio/studio.sqlite3`。登录文件 `data/studio/biliup/account.json` 是本机敏感凭据，未加密，请勿分享或放进版本库。二维码只在等待登录时临时提供给本机网页。
- 媒体、字幕、费用和缓存放在 `data/output/`。转录概览汇总工作台任务记录的费用估算。早期导入的 DeepSeek 原片、配音视频和字幕已归入 `data/output/rvPxbwVfRdk/720p/`，保留原任务与费用记录。
- 启动时会继续排队中的任务，意外中断的转录将标记为失败，需要手动重试。不要同时启动多个服务实例处理同一数据目录。

## Docker 构建与发布

在项目根目录执行以下命令即可构建本机架构的 Linux 镜像。宿主机只需安装 Docker，无需预先运行 `npm install` 或 `npm run build`。

```sh
docker build -t yizhan:local .
```

镜像包含 Node.js 24、FFmpeg、ffprobe、简体中文字体、yt-dlp 和 biliup。构建阶段使用 Python 3、make 和 g++ 编译 node-pty，运行镜像不需要安装这些编译工具。构建时需要访问 Docker Hub、Debian、npm 和 GitHub。`.dockerignore` 只允许构建所需文件进入上下文，排除了本机依赖、`dist/`、`.env` 和应用数据。

### 启动工作台

先停止本机开发服务或旧容器，避免多个实例同时操作同一份数据。保留根目录的 `.env`（内含 `OPENAI_API_KEY`）。Compose 将它只读挂载到 `/app/.env`，将 `./data` 挂载到 `/app/data`。首次部署时先创建数据目录，已有目录会保留原内容。

```sh
mkdir -p -m 700 data
export YIZHAN_UID="$(id -u)" YIZHAN_GID="$(id -g)"
docker compose up -d --build
docker compose ps
```

打开 [本地工作台](http://127.0.0.1:3928)。用 `docker compose logs -f` 查看日志，用 `docker compose down` 停止服务并保留数据。若要换端口，在启动前执行 `export PORT=43928`，通过 `http://127.0.0.1:43928` 访问。由于工作台可访问账号和投稿，保持端口仅绑定到宿主机的 `127.0.0.1`，不要使用主机网络模式或发布到公网。

### 推送到镜像仓库

登录目标仓库，把示例中的域名、命名空间及版本号改成自己的。以下命令发布刚构建的单架构镜像。

```sh
export YIZHAN_IMAGE=registry.example.com/your-team/yizhan:1.0.0
docker tag yizhan:local "$YIZHAN_IMAGE"
docker push "$YIZHAN_IMAGE"
```

如果要在 Apple 芯片的 Mac 上为 x86 服务器发布，使用 `docker buildx build --platform linux/amd64 -t "$YIZHAN_IMAGE" --push .`。目标机只需准备 `compose.yaml`、`.env` 和 `data/`，设置相同的 `YIZHAN_IMAGE` 与目标机数据目录所有者的 `YIZHAN_UID`、`YIZHAN_GID`，运行 `docker compose up -d --no-build --pull always`。

## 工程结构和本地调试

项目采用 npm workspaces。根目录的 `package.json` 仅声明 ESLint、Prettier 和 esbuild 等公共开发工具。`.npmrc` 使用 nested 安装策略，两个工作区各自管理依赖，版本由根目录的 `package-lock.json` 锁定。

| 目录 | 内容 |
|---|---|
| `frontend/` | Vue 工作台、播放器、试听和 Vite 配置 |
| `backend/server/` | Node.js API、SQLite、转录、配音、音视频处理和投稿 |
| `backend/test/` | 离线单元测试及转录和投稿流程测试 |
| `shared/` | 前后端共用的音色及标题规则 |
| `scripts/` | 开发、下载器准备及构建脚本 |
| `data/studio/` | SQLite 任务库、账号、封面和本地预览资源 |
| `data/output/` | 视频、字幕、转录记录、试听、音色和 API 缓存 |

在根目录运行 `npm run dev`。前后端共用本机 3928 端口，Vue 通过 Vite 热更新，后端和共享模块变动会重启服务。热更新端口为 24678。调试时避免修改正在执行长任务的后端。开发和正式模式共用同一份本地数据，切换模式前请停止旧服务。

给前端添加依赖使用 `npm install -w frontend 包名`，后端使用 `npm install -w backend 包名`。公共开发依赖使用 `npm install -D 包名`。运行 `npm test` 验证转录和模拟投稿，运行 `npm run lint` 检查代码。

---

# 单独使用命令行转录

在这台 Mac 上双击 **视频转中文.command**，粘贴单个视频链接后按回车。默认选择 1080p，处理完整视频。分享链接中的播放起点和播放列表参数会被忽略。

## 终端用法

在项目目录运行以下命令。链接请保留引号，以免终端把问号和 & 当作特殊字符。

```sh
npm run transcribe -- "https://www.youtube.com/watch?v=rvPxbwVfRdk"
```

需要其他清晰度时可任选一种写法。

```sh
npm run transcribe -- -r 720p "https://youtu.be/rvPxbwVfRdk"
npm run transcribe -- --resolution 1440 "https://youtu.be/rvPxbwVfRdk"
npm run transcribe -- -r 4K "https://youtu.be/rvPxbwVfRdk"
```

脚本优先选择不超过目标档位的最高可用分辨率。如果只有更高的档位，会选较小的一档。保留下载源的实际尺寸，不拉伸画面。例如某些标为 1080p 的视频实际为 1920×1072。终端会显示实际尺寸。

| 参数 | 用途 |
|---|---|
| `--local "视频.mp4"` | 直接处理本地视频，保留原分辨率，替代链接 |
| `--voice adaptive` | 使用原声自适应。命令行保留原有默认 cedar，也可指定 marin、alloy、coral、ash |
| `--voice custom` | 智能定制音色，复用同一视频已选定的音色。首次使用可直接生成整片 |
| `--preview --start 56` | 仅从第 56 秒开始生成最长 30 秒的试听。省略 `--start` 从片头开始 |
| `-o "结果目录"` | 更改输出目录，默认使用 `data/output/`。缓存跟随输出目录 |
| `--jobs 2` | 减少并发请求，默认 4，范围 1 到 8 |
| `--font "/路径/字体.ttf"` | 指定简体中文字体 |
| `--render-again` | 重新合成，已有的 API 结果优先复用，缺少的部分仍会请求 |
| `--help` | 列出所有选项 |

## 三种配音模式与 30 秒试听

在新建任务时输入链接，或在已有任务中选「试听其他配音」。设定起点（秒）后点击「生成 30 秒试听」。试听会在后台继续，重新打开同一链接和起点可找回结果。切换视频上方的版本会保留播放位置，正式任务的配音由上方的模式和音色决定。试听不会创建整片任务，也不会投稿。只有点击「开始转录」或「创建并启用自动投稿」才会处理整片。

- 智能定制音色和手动选声使用相同的原声转写、中文翻译、回听校验和字幕流程。第一次会从所选片段在本地估算音高分布与适合中文译稿的语速，用文字描述和通用中文样稿创建 [OpenAI 定制音色](https://developers.openai.com/api/docs/guides/custom-voices)。不使用真人录音克隆声音。程序会先朗读译稿中的一段，若音高明显不符会再选一次。音高判断可能受背景音乐或多人对话影响，建议先选择主讲人单独说话的片段。
- 每个视频的音色标识保存在 `data/output/视频ID/.custom-voice.json`。在同一输出目录下，更换试听起点、清晰度、重启程序或重试都会沿用同一个标识。未试听直接开始时，整片会先选声，之后试听也会复用。全片使用一种声音，各次朗读的语气、停顿和措辞细节可能有差别。请保留本地音色记录及 OpenAI 项目中的对应音色。若记录丢失、损坏或音色无法访问，程序会提示恢复，避免中途换声。
- 定制音色由 GPT-Live 分段朗读。遇到静音、断线或朗读不完整时，同一段最多重试两次，成功的语音按音色和文稿缓存。费用按 [OpenAI 语音会话时长](https://developers.openai.com/api/docs/guides/voice-latency-cost) 计算，每分钟 0.05 美元，另计转写、翻译与回听。会话包括等待和静音，分段及重试会产生额外用量。中断后没有最终秒数的请求会用已收到音频时长与最近回报的较大值估算，并在费用记录中标明。
- 手动选声可在五款预设音色中选一款用于全片。免费样音与使用原片生成的 30 秒试听分开计费，播放已有试听不重复调用模型。
- 原声自适应通过 [OpenAI 实时翻译](https://developers.openai.com/api/docs/guides/realtime-translation) 将原声直接译成中文语音，跟随语气与音高。模型不保证还原说话人的身份或每个术语。程序按停顿分段，逐段对齐，校验成品音频并核对译文。请特别复听多人讨论、姓名、数字、术语和片尾未讲完的句子。
- 原声自适应的试听与整片共用配音恢复流程。若原声有转写结果，但自适应配音为空、静音、过短或没有可用文稿，程序会重试两次。仍失败时，在片段中部较安静的位置切成两段，各翻译一次。每段至少保留 2 秒，不挪用相邻片段。短于 4 秒或任一半仍失败时，用原文翻译和 Cedar 固定音色补配该段，并做回听校验。若仍无有效配音，任务会报出片段编号和时间，避免带着缺失的语音投稿。
- 校验记录中，`recovery` 的 `retry`、`split`、`fixed` 分别表示重试成功、重新切分、固定音色补配。后两种都会标记 `review: true` 并保留核对建议。已启用的自动投稿会照常执行，如需先复听，请在重试任务前关闭自动投稿。重试和补配会额外计费，重新运行时可复用已成功的请求及恢复方式。鉴权失败和额度不足等服务错误不会触发音色切换。
- 有本地原片时直接截取，有对应成片时自动生成免费对照片段。否则通过 yt-dlp 下载所选区间。试听视频最高 720p，长度受剩余片长限制，整片分辨率由新任务单独决定。若片头没有说话声，可调整起点再试。
- 同一视频的试听按起点和模式保存在 `data/output/视频ID/previews/起点/`。原声和配音视频可以直接播放，每个音色单独保存 API 缓存和 `costs.json`。重播免费，生成新片段或新音色会按用量计费。工作台费用估算包含试听，单个正式任务单独计价。
- [GPT-Realtime-Translate](https://developers.openai.com/api/docs/models/gpt-realtime-translate) 按发送的音频时长估算，每分钟 0.034 美元，包含每段末尾附加的 1.5 秒静音。另计原声转写、配音回听和译文核对。实际金额以 OpenAI 账单为准。

## 输出和重跑

每个视频在 `data/output/视频ID/` 下有单独的目录。不同分辨率分开保存。本地视频使用文件内容生成标识。

- `1080p/source.mp4` 是下载的原片，保留原声。处理本地文件时，原片留在原处。
- YouTube 任务的 `1080p/title.txt` 保存原标题，`1080p/titles.json` 记录原标题和完整中文译名。翻译使用现有 OpenAI 文本模型，按「标题翻译」统计费用，同一原标题可复用缓存。
- `1080p/普通话AI配音-cedar.mp4` 是成片。中文旁白替换原音轨，原背景音乐和环境音不会保留。简体字幕直接显示在画面中。
- `1080p/中文字幕-cedar.srt` 是可以编辑的独立字幕。修改它不会改变已经压制的成片。
- `1080p/文稿与校验-cedar.json` 保存各段原文、译文、回听转写和时间。译文中竖线表示分行。脚本按停顿划分语音，长静音处留白，字幕根据各段语速和停顿近似对齐。手动与智能定制模式下，数字不一致、相似度较低或语速过快时会自动尝试重配一次。自适应模式的文件名以 `-adaptive` 结尾，核对建议记录在 `note` 中。建议先复听 `review: true` 的片段，尤其是年份、人名和金额。回听转写也可能出错。
- `costs.json` 记录同一视频最近一次运行和累计的分项费用。隐藏文件 `.api.sqlite3` 保存请求用量、文稿和语音缓存。删除它会失去该视频的缓存和累计记录。

中途失败可以重跑相同命令。已完成的成片默认跳过。改变分辨率时，如果提取的音轨和请求内容一致，可以复用缓存。更换输出目录或源音轨、改变配音选项等可能产生新费用。旧版自适应配音重新合成时，音频采样的细微差异可能触发新的回听校验。

## 用量与隐私

转录引擎只从项目根目录下的 `.env` 读取 `OPENAI_API_KEY`。不要分享这个文件。下载使用 yt-dlp，合成使用本机 FFmpeg。仅向 OpenAI API 提交视频标题、音频片段和文稿，未将整段视频上传给模型。配音需要网络支持连接到 api.openai.com 的 HTTPS 和 WebSocket 服务。

脚本按 API 回传的秒数、文本和音频 token 计算美元估价，包含校验和重配。计价依据为 [GPT-Transcribe](https://developers.openai.com/api/docs/models/gpt-transcribe)、[GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) 和 [GPT-Realtime-2.1 mini](https://developers.openai.com/api/docs/models/gpt-realtime-2.1-mini) 的标准价格。单价保存在 `backend/server/ledger.js` 的 `rates`，不会联网自动更新。转写缺少用量时用时长估算，缺少 token 总数的调用列为未计价。中断后未收到用量的请求、折扣和税费可能影响账单，实际扣费以 [OpenAI 用量后台](https://platform.openai.com/usage) 为准。

## 安装与打包

在 macOS 上安装 Node.js 24 或更高版本、FFmpeg（含 ffprobe）和中文字体。首次安装和构建在根目录执行以下命令。

```sh
brew install node ffmpeg
npm ci --include=optional
npm run build
npm start
```

首次构建或开发启动会用 curl 下载官方独立版 yt-dlp 到 `backend/bin/` 并校验 SHA-256，后续复用。版本和平台校验值在 `scripts/tools.js` 中。使用独立 CLI 前也可以先执行 `npm run tools`。

每次运行 `npm run build` 都会在临时目录中用 Vite 编译页面、esbuild 打包 API 与 CLI，再将前端、后端、运行依赖和下载器写入 `dist/`。项目内运行 `npm start` 与开发模式共用项目根目录的 `.env` 和 `data/`。构建不包含密钥、登录状态、任务库、视频或已保存音色。

复制整个 `dist/` 到相同系统和 CPU 架构的机器后，在其中创建 `.env` 并填写 `OPENAI_API_KEY=你的密钥`。进入该目录执行 `npm start`，无需安装 npm 依赖。目标机仍需 Node.js 24+、FFmpeg、ffprobe 和中文字体。可设置 `YIZHAN_HOME` 指向独立的应用根目录，程序会读取该目录中的 `.env`，并在其下的 `data/studio/` 和 `data/output/` 保存数据。备份时先停止服务，再完整复制 `data/`，单独安全保管 `.env`。从旧版迁移时，将原来的 `.studio/` 移到 `data/studio/`，将 `output/` 移到 `data/output/`。如目标已存在，请先备份并核对内容，避免覆盖。

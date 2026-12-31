<p align="center">
  <img src="frontend/public/mark.svg" width="80" height="80" alt="译站 Logo">
</p>

<h1 align="center">译站</h1>

<p align="center">把 YouTube 视频译成普通话，配上简体中文字幕，支持下载成片和投稿到 B 站。</p>

<p align="center">
  <a href="#github-release">GitHub Release</a> ·
  <a href="#docker-compose推荐"><strong>Docker Compose（推荐）</strong></a> ·
  <a href="#源码运行">源码运行</a> ·
  <a href="#ai-agent-调用指南">AI Agent 调用指南</a>
</p>

![译站 · 让世界的好视频说中文](docs/images/yizhan.webp)

<details>
<summary>查看工作台、配音和投稿界面</summary>

![译站工作台，使用示例任务展示视频预览和字幕](docs/images/studio.webp)

<p align="center">
  <img src="docs/images/voices.webp" width="46%" alt="配音模式与音色选择">
  <img src="docs/images/publish.webp" width="46%" alt="B 站投稿确认">
</p>

</details>

下面三种方式任选一种。启动后，在运行译站的电脑上打开 **[http://127.0.0.1:3928](http://127.0.0.1:3928)**。

- **首次登录**时，用户名和密码均为 `admin`。按提示设置至少 8 个字符的新密码。
- **开始转译前**，在「设置」中保存自己的 [OpenAI API Key](https://platform.openai.com/api-keys)。转译需要联网访问 YouTube 和 OpenAI，按 API 用量计费。
- **升级或切换运行方式前**，先停止旧服务，备份完整的 `data/` 目录（含隐藏文件）。账号、任务和视频都保存在这里。

## GitHub Release

适合直接在电脑上运行。便携包已包含运行所需的工具，请确保系统已安装简体中文字体。

从 [GitHub Releases](https://github.com/EsunR/yizhan-studio/releases/latest) 下载对应的压缩包，完整解压到可写目录，再运行启动文件。

| 系统 | 下载预编译应用 | 解压后启动 |
| --- | --- | --- |
| macOS · Apple 芯片 | [yizhan-studio-macos-arm64.tar.gz](https://github.com/EsunR/yizhan-studio/releases/latest/download/yizhan-studio-macos-arm64.tar.gz) | 双击 `start.command` |
| Windows 10 / 11 · x64 | [yizhan-studio-windows-x64.zip](https://github.com/EsunR/yizhan-studio/releases/latest/download/yizhan-studio-windows-x64.zip) | 双击 `start.cmd` |
| Linux · x64 | [yizhan-studio-linux-x64.tar.gz](https://github.com/EsunR/yizhan-studio/releases/latest/download/yizhan-studio-linux-x64.tar.gz) | 在解压目录运行 `./start.sh` |

运行期间请保持启动窗口开启。要停止译站，在该窗口按 `Ctrl+C`。

## Docker Compose（推荐）

适合长期在后台运行。安装并启动 Docker，确认 `docker compose version` 能显示版本号。预编译[镜像](https://hub.docker.com/r/esunr/yizhan-studio)支持 Linux amd64 和 arm64，无需下载项目源码。

在 macOS 或 Linux 终端中，新建一个空目录，下载 Compose 配置并启动服务。

```sh
mkdir yizhan
cd yizhan
curl -fsSL https://raw.githubusercontent.com/EsunR/yizhan-studio/main/compose.yaml -o compose.yaml
mkdir -m 700 data

cat > .env <<EOF_ENV
YIZHAN_IMAGE=esunr/yizhan-studio:latest
YIZHAN_UID=$(id -u)
YIZHAN_GID=$(id -g)
EOF_ENV

docker compose up -d --no-build --pull always
docker compose ps
```

状态显示 `healthy` 后即可[打开工作台](http://127.0.0.1:3928)。默认仅允许本机访问。数据保存在当前目录的 `data/` 中，停止容器后仍会保留。

以后在 `yizhan` 目录执行以下命令。

| 操作 | 命令 |
| --- | --- |
| 查看日志 | `docker compose logs -f` |
| 停止服务 | `docker compose down` |
| 再次启动 | `docker compose up -d --no-build` |
| 更新到最新版并启动 | `docker compose up -d --no-build --pull always` |

## 源码运行

适合需要修改代码或本地开发的用户。请先安装 Git、Node.js 24 或更高版本、FFmpeg（含 ffprobe）和简体中文字体。

```sh
git clone https://github.com/EsunR/yizhan-studio.git
cd yizhan-studio
npm ci --include=optional
npm run build
npm start
```

首次构建会从 GitHub 下载并校验 yt-dlp。看到「译站已启动」后即可[打开工作台](http://127.0.0.1:3928)。按 `Ctrl+C` 停止服务。

本地开发时，安装依赖后直接运行 `npm run dev` 即可启用热更新。开发和构建版本默认共用项目根目录下的 `data/`，请勿同时运行。

更多技术说明见[进阶使用与维护参考](docs/advanced.md)。

## 局域网访问（可选）

默认仅允许本机访问。先在本机修改管理员初始密码，再停止服务。工作台使用明文 HTTP，请仅在可信局域网开启，不要将端口转发到公网。

在 macOS 或 Linux 上，从源码构建后运行 `YIZHAN_ALLOW_LAN=1 npm start`。开发模式可运行 `YIZHAN_ALLOW_LAN=1 npm run dev`。便携包可运行 `YIZHAN_ALLOW_LAN=1 ./start.command`（macOS）或 `YIZHAN_ALLOW_LAN=1 ./start.sh`（Linux）。Windows PowerShell 下先执行 `$env:YIZHAN_ALLOW_LAN = "1"`，再运行 `.\start.cmd`。

Docker 用户可直接修改 `compose.yaml`，将 `ports` 中的 `127.0.0.1` 改为 `0.0.0.0`，并在 `environment` 中设置 `YIZHAN_ALLOW_LAN: "1"`。运行 `docker compose up -d` 应用配置。详见 [Docker 局域网访问](docs/advanced.md#docker-局域网访问)。

同一局域网的设备可用浏览器打开 `http://192.168.1.20:3928`，将示例 IP 换成运行译站的电脑的内网 IPv4 地址。关闭时，取消 `YIZHAN_ALLOW_LAN` 或设为 `0` 并重启服务。Docker 用户还需将端口绑定改回 `127.0.0.1`，再运行 `docker compose up -d`。

## Nginx HTTPS 反向代理（可选）

使用公网域名时，先在本机修改管理员初始密码。将 `YIZHAN_PUBLIC_ORIGIN` 设为浏览器使用的完整 HTTPS 来源，例如 `https://studio.example.com`。Nginx 需要保留原始 `Host` 和 `Origin`，并设置 `X-Forwarded-Proto`。同机部署可保持默认的本机端口绑定，无需开启局域网访问。详见 [Nginx 配置与 403 排查](docs/advanced.md#nginx-https-反向代理)。

## CLI 远程连接

从 `yizhan-studio-cli@1.2.0` 起，可信局域网可通过私有 IPv4 地址直连，例如 `http://192.168.1.20:3928`。公网端点仍需 HTTPS。可用 `--proxy http://127.0.0.1:7890` 指定代理，或用 `--no-proxy` 临时直连。详见 [CLI 连接与代理配置](https://github.com/EsunR/yizhan-studio/blob/main/cli/README.md#局域网-http)。

## AI Agent 调用指南

用上面任意一种方式启动译站后，就可以通过 [`yizhan-video` Skill](https://github.com/EsunR/yizhan-studio/tree/main/skills/yizhan-video) 让 AI Agent 转译视频、查询进度和费用、下载成片或投稿到 B 站。

### 首次接入

1. **准备环境。** 在运行 Agent 的电脑上安装 Node.js 22 或更高版本，确认可以运行 `npx`。Skill 会自动调用译站 CLI，无需全局安装。
2. **加载 Skill。** 如果 Agent 已打开本项目，直接让它读取 `skills/yizhan-video/SKILL.md`。使用便携包或 Docker 的用户可以把下面这段话发给支持安装 Skill 的 Agent。

   > 请从 https://github.com/EsunR/yizhan-studio/tree/main/skills/yizhan-video 安装 yizhan-video 到你的个人技能目录。只复制 SKILL.md 和 .gitignore，安装后告诉我保存位置。

3. **获取配置命令。** 将下面的提示发给 Agent。如果译站运行在其他地址，请替换示例中的地址。

   > $yizhan-video 帮我接入 `http://127.0.0.1:3928`。请给出适合我当前系统的配置命令，等我在终端完成配置后，用 `whoami` 核对译站账号。只检查连接，不创建任务或投稿。

4. **配置并验证。** 先将命令粘贴到本机终端，暂不执行。再到工作台「设置 → CLI 访问令牌 → 创建令牌」，选择有效期并复制令牌。按 Agent 的提示运行命令，完成后回复「已配置」，核对返回的用户名。

**不要把令牌发到聊天里。** 令牌以明文保存在与 `SKILL.md` 同目录的 `config.json` 中，请勿分享或提交该文件。配置完成后请清空剪贴板。

### 调用示例

把 `VIDEO_ID` 或 `TASK_ID` 换成实际编号，选择一条发给 Agent。

> $yizhan-video 把 https://youtu.be/VIDEO_ID 转译成 1080P 普通话配音视频，下载中文成片和 SRT 字幕，不投稿。

> $yizhan-video 查询任务 TASK_ID 的进度和预估费用。

> $yizhan-video 将已完成的任务 TASK_ID 投稿到当前登录的 B 站账号，仅自己可见，并返回投稿回执。

投稿前请先在工作台扫码登录 B 站，并确认有权转载。**投稿默认公开**，如需私密投稿，请明确写出「仅自己可见」。

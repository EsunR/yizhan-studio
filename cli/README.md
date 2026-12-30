# yizhan-studio-cli

通过译站服务将 YouTube 视频转成中文配音和字幕，下载文件或向 B 站投稿。客户端需要 Node.js 22 或更新版本。转录、费用记录和投稿均在服务端完成，本机无需安装 FFmpeg、biliup 或配置 OpenAI 密钥。

## 使用 npx 直接运行

无需全局安装。在终端运行以下命令即可查看帮助。首次使用时，npx 会从 npm 下载客户端。

```sh
npx yizhan-studio-cli --help
npx yizhan-studio-cli --version
```

下文命令中的 `yizhan` 均可替换为 `npx yizhan-studio-cli`，两种方式共用同一份配置。自动化脚本可指定版本，例如 `npx --yes yizhan-studio-cli@1.0.1 tasks`。包名前的 `--yes` 只确认安装，向 B 站投稿仍需在投稿参数中单独加入 `--yes`。

## 连接译站

1. 使用支持 CLI 令牌的[译站](https://github.com/EsunR/yizhan-studio)服务，在网页中登录。转录需要在「设置」保存本人的 OpenAI 密钥，投稿还需登录 B 站。
2. 打开「设置 → CLI 访问令牌 → 创建令牌」，填写名称，选择 30 天、90 天（默认）、365 天或永久有效。生成后可复制，之后可在当前账号的令牌列表中点击「查看」再次复制。旧版仅保存摘要的令牌仍按原有效期使用，无法回看。
3. 使用 npx 或全局安装后，选择一次性传参或保存配置。

```sh
npm install -g yizhan-studio-cli
yizhan whoami --endpoint http://127.0.0.1 --port 3928 --token "$YIZHAN_TOKEN"
```

上例的 `YIZHAN_TOKEN` 是调用方提供的 shell 变量。直接传参可能出现在命令行历史或进程列表中。推荐用管道输入。macOS 复制令牌后可运行以下命令。

```sh
pbpaste | yizhan config set --endpoint http://127.0.0.1 --port 3928 --token-stdin
yizhan config show
yizhan whoami
```

PowerShell 可使用 `Get-Clipboard | yizhan config set --endpoint http://127.0.0.1 --port 3928 --token-stdin`。其他系统也可从密钥管理工具通过标准输入传入令牌。使用完请清除剪贴板。

`config set` 验证身份后写入 `~/.config/yizhan/config.json`。这是明文凭据文件，写入时在 POSIX 系统设置为仅本人可读写，请勿共享或提交。也可手动创建以下格式的文件并用 `--config <路径>` 指定。示例中的令牌需替换。

```json
{
  "endpoint": "http://127.0.0.1",
  "port": 3928,
  "token": "yz_请替换为本人令牌"
}
```

命令行参数优先。换服务地址或端口请同时提供新令牌。远程服务需使用 HTTPS，客户端不跟随重定向。原版服务默认只监听本机，可以通过 SSH 本地端口转发连接。使用 HTTPS 反向代理时将上游 Host 设置为服务允许的本地地址和端口，保留 Authorization 和 X-Studio 请求头，限制网络访问范围。

## 日常操作

```sh
yizhan transcribe "https://youtu.be/VIDEO_ID" --resolution 1080 --wait
yizhan tasks
yizhan status TASK_ID
yizhan download TASK_ID dubbed -o zh.mp4
yizhan download TASK_ID captions -o zh.srt
yizhan categories --search 游戏
yizhan suggest TASK_ID
yizhan publish TASK_ID --visibility private --tags 科技,编程 --yes --wait
yizhan posts
```

- 将 VIDEO_ID 和 TASK_ID 换成实际视频编号及任务编号。新建任务返回任务 ID，单独投稿返回投稿 ID。加 `--wait` 会每 3 秒查询一次，直到完成或需要人工处理。Ctrl+C 停止等待，已提交的任务仍在服务器运行。标准输出为 JSON，进度和错误写到标准错误。
- 分辨率支持 360、480、720、1080（默认）、1440、2160。默认使用智能定制音色（`custom`），会复用该视频已有的定制音色。可用 `--voice` 指定 cedar、marin、alloy、coral、ash 或 adaptive（原声自适应）。`--name` 设置任务名称，`--title` 设置投稿标题，留空沿用中文译名。下载类型有 original、dubbed、captions 和 report，已有同名文件不会被覆盖。
- **投稿默认公开**。加 `--visibility private` 改为仅自己可见。单独投稿和自动投稿都需要 `--yes`。可用 `--uid` 指定预期的 B 站账号，账号不符则停止。可用 `--description` 填写简介。请确保有权转录和转载。遇到验证或结果未知时到工作台核对，避免重复提交。
- **分区和标签默认由 AI 补齐**。请同时更新译站服务端。`categories` 列出所有可投稿分区，可用 `--search` 搜索名称或编号。省略 `--tid` 或传入 `--tid auto` 会自动选分区，标签留空会自动生成。服务端通过当前用户的 OpenAI 设置读取标题和最多 2000 字中文文稿，按量计费。已指定的字段会保留，两项都指定则不调用模型。自动生成失败时不会上传。
- **先预览再投稿**。对已完成的任务运行 `yizhan suggest TASK_ID` 只会返回建议，不创建投稿。可附加 `--title`、`--tid` 或 `--tags`。确认后将选定的值显式传给投稿命令，例如 `yizhan publish TASK_ID --tid 229 --tags 设计,排版 --yes --wait`。直接执行 `publish --yes` 时，服务端会补齐空缺项后立即投稿。

转录完成后自动投稿的示例

```sh
yizhan transcribe "https://youtu.be/VIDEO_ID" --voice custom --resolution 720 \
  --publish --uid 123456 --visibility private --yes --wait
```

令牌可查看本账号的任务、费用、投稿和媒体文件，并发起付费任务及投稿。它不能管理用户、修改账号设置或签发令牌。在设置中撤销令牌或修改密码即可阻止后续请求。浏览器退出登录不影响令牌。已提交的队列任务不会因令牌失效而取消。

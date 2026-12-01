# VoiceMate

VoiceMate 是一个纯语音英语陪练项目。浏览器、Android 和 iOS 客户端共用通话和复盘流程，支持 OpenAI Realtime 和可配置的级联语音。选好伙伴后拨号，对方主动问候。卡壳时可看两句参考回答，挂断后逐句查译文、听地道表达，也可以再次拨号接着聊。

## 本机拨第一通电话

使用 Node.js 22.13+ 和 pnpm 11。以下命令均在仓库根目录执行。

```sh
pnpm install --frozen-lockfile
cp -n .env.example .env
pnpm build
pnpm start
```

1. 在根目录的 `.env` 填入有 Realtime 调用权限和可用额度的 `OPENAI_API_KEY`。密钥仅由服务端读取，已排除在 Git 之外。默认实时模型为 `gpt-realtime-2.1`，音色为 `marin`，输入转写为 `gpt-transcribe`。可在同一文件更换为账户可用的对应模型。[Realtime 会话配置](https://developers.openai.com/api/docs/guides/realtime-conversations) · [转写参数](https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create)
2. 在浏览器打开本机通话页，允许麦克风，点「拨给 Milo」。保存密钥或更换模型后刷新页面，下次拨号会读取新配置。监听地址、端口和访问口令在启动时读取。[打开本机通话页](http://127.0.0.1:8787)
3. 听到问候后试说 “I have a 面试 tomorrow.”，等对方回应时插一句 “Actually, it’s on Friday.”。确认能听到新回复、旧声音停止、双方原话出现。再切换字幕、静音和挂断。调试时先戴耳机，再用外放重复一轮。

## 伙伴、通话与复盘

通讯录中点电话图标直接拨号，点联系人可打开「个人信息」。在这里编辑姓名、关系、人设和逐条记忆，通话偏好可展开设置。Milo 和 Iris 的级联通话默认使用 OpenAI TTS，Leo 默认使用 Edge-TTS。原生实时通话使用伙伴的 OpenAI 音色。「救生圈」提供两条可照念的英语短句和中文提示，换轮后自动收起。

挂断后直接进入复盘。原句都能单独展开译文，表达卡只附在需要点拨的完整用户发言下。第一次点朗读按通话时的音色合成并缓存 WAV。摘要、表达卡分别显示生成状态，某一项失败可单独重试。历史入口可重新打开最近的记录。

每位联系人的后续通话会使用手动保存的记忆，并补入此后最近三份有内容的简报。刚挂断就重拨时，如果最新简报还在整理，开场可以引用上通电话已确认的用户原话。不同伙伴分别保存记忆。

### 配置服务和伙伴

服务端从根目录的环境配置读取默认值。通过设置 API 保存的分项配置优先。原生实时、句末 ASR、流式对话、语音合成、复盘分别对应 `native`、`asr`、`chat`、`tts`、`review`。每类服务支持 `VOICEMATE_<大写用途>_BASE_URL`、`_MODEL`、`_API_KEY`。端点填到 API 根路径，例如 `https://api.openai.com/v1`。更换端点后请填该端点自己的凭据，免密本地兼容服务可以留空。复盘模型需支持 Chat Completions 的 JSON 对象输出。Edge 音色使用微软 Read Aloud 服务，适配器在服务器将返回的 MP3 解码为 24 kHz PCM。[Edge-TTS 适配库](https://github.com/Migushthe2nd/MsEdgeTTS)

| 操作 | HTTP 接口 |
| --- | --- |
| 获取一小时访问凭据 | `POST /api/auth`，JSON 传入 `token`。受保护请求可使用返回的 Bearer 凭据，也兼容部署口令。 |
| 读取或修改模型服务 | `GET/PATCH /api/settings`。PATCH 示例为 `{"review":{"model":"my-review-model"}}`。每个用途可单独传 `baseUrl`、`model`、`apiKey`，GET 只返回密钥是否已设置。 |
| 管理伙伴 | `GET/POST /api/personas`、`GET/PATCH/DELETE /api/personas/:id`。字段包含 `name`、`relationship`、`instructions`、`mode`、`tts`、`voice`、`edgeVoice`。删除会归档伙伴，历史快照仍可查看。 |
| 通话历史与复盘 | `GET /api/sessions?personaId=…&cursor=…`、`GET /api/sessions/:id/review`、`POST /api/sessions/:id/end`。同一通话可重复结束。 |
| 重试后台任务 | `POST /api/sessions/:id/jobs/summary/retry` 或 `…/jobs/review/retry`。已完成结果保留。 |
| 译文与朗读 | `POST /api/sessions/:id/messages/:messageId/translation`、`POST /api/sessions/:id/cards/:messageId/audio`。发言 ID 按会话限定，朗读返回 WAV。 |

通过 API 保存的密钥使用 AES-256-GCM 加密。首次保存会在数据库旁生成仅服务端用户可读的 `.key` 文件，迁移或备份配置时一起保管。每个数据库由一个网关进程管理。挂断和任务入队在同一事务内提交，重启后会重新领取中断的任务。对第一周旧记录，首次打开复盘时补建任务。

## iPhone Safari 联调

手机使用能访问这台服务器、且证书受手机信任的 HTTPS 地址。若已有 HTTPS 反向代理，将同一域名的 HTTP 和 WebSocket 都转给服务端，保留原请求的 Host。在服务端设置独立的 `VOICEMATE_ACCESS_TOKEN` 并重启，在手机设置页填入这个访问口令。

也可以让服务端直接提供 HTTPS。下列 `.env` 配置适用于已经持有该局域网主机名或 IP 对应证书的情况。证书的名称须与 Safari 打开的地址相符，私钥留在服务器。

```dotenv
HOST=0.0.0.0
PORT=8787
VOICEMATE_ACCESS_TOKEN=<自行生成的随机口令>
TLS_CERT_FILE=/absolute/path/server-cert.pem
TLS_KEY_FILE=/absolute/path/server-key.pem
```

Safari 打开后可添加到主屏幕。记录机型、系统版本、Wi-Fi 或蜂窝、耳机或外放、模型与音色。浏览器控制台的 `VoiceMate timing` 包含拨号到就绪、每轮首个音频包及端点确认到首包的耗时。麦克风能量估算和首包时间用于分段定位，真机首音与停播指标仍须用实际听到的声音核对。

## 本地验证

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm test:browser
```

协议测试使用本地模拟 Realtime、ASR、LLM 和 TTS 服务，覆盖两种引擎、救生圈、学习结果缓存、同音色回放、任务恢复、记忆隔离和配置鉴权。浏览器测试需要本机 Chrome，使用模拟麦克风完成拨号、插嘴、求助、翻译和朗读。测试使用临时数据库。

可设置 `VOICEMATE_SMOKE_SECONDS=300 pnpm test:browser`，使用模拟麦克风保持五分钟通话并检查持续有 PCM 帧到达。Chrome 脚本还检查三档字幕、拒绝麦克风、意外断线、跨页面刷新、历史伙伴名称快照和设置保存。

## Android 与 iOS 原生客户端

原生 App 首次打开时进入「设置」，填写自托管网关的 HTTPS 根地址和访问口令，再返回首页拨号。外部模型密钥可在「模型服务」配置，由网关保存。Web 直接使用当前站点。Android 和 iOS 将网关连接凭据保存在系统安全存储。

### Android 调试安装

使用 JDK 17、Android SDK 36、NDK 27.1.12297006 和 CMake 3.22.1。设置 `JAVA_HOME` 和 `ANDROID_HOME` 后，在仓库根目录运行下列命令。生成的 arm64 APK 内嵌 JS，可独立打开，使用模板调试签名供本地联调。

```sh
cd apps/mobile
pnpm exec expo prebuild --platform android --no-install
cd android
./gradlew :app:assembleRelease -PreactNativeArchitectures=arm64-v8a
adb install -r app/build/outputs/apk/release/app-release.apk
```

USB 调试时可运行 `adb reverse tcp:8787 tcp:8787`，在 App 设置填写 `http://127.0.0.1:8787` 连接本机网关。无线连接使用手机信任证书的 HTTPS 地址。

### iPhone 自签安装

在安装完整 Xcode 和 CocoaPods 的 Mac 上配对 iPhone，启用开发者模式。在 `apps/mobile` 执行 `pnpm exec expo prebuild --platform ios`，打开生成的 `ios/VoiceMate.xcworkspace`，为 VoiceMate target 选择自己的签名团队。选择设备并用 Xcode 运行，或执行 `pnpm exec expo run:ios --device --configuration Release`。开发者账户如要求唯一的 Bundle ID，可在本地配置后重新生成工程。手机端填入与 Safari 相同的 HTTPS 网关。

也可以在仓库的 Actions 页面手动运行 **Build iOS device IPA**。成功后下载 `VoiceMate-unsigned-device`，解压得到带 JS 资源的 `VoiceMate-unsigned.ipa`，用自己的 Apple 开发签名重签后安装。[iOS 设备构建](https://github.com/xhuandy666/blurt/actions/workflows/ios-device.yml)

### 五分钟真机验收

Android APK、iPhone 主屏幕 PWA、iOS 自签 App 分别操作一次，记录设备型号、系统、网络和外放或耳机。先拒绝麦克风，检查提示并重新授权。接通后交替说英语和夹中文的句子，切换三档字幕、静音和救生圈。外放时插嘴，确认旧音频停播，静音时仍能听见伙伴。连续通话满五分钟后挂断，从历史重开并展开双方译文、播放表达卡。另拨一通断开网络，检查提示、恢复连接并重拨。记录实际时长、回声、打断是否误触和重拨结果。

## 工程入口

| 位置 | 功能 |
| --- | --- |
| `apps/mobile` | 四个 Expo Router 页面、Web AudioWorklet、Android AudioRecord/AudioTrack、iOS AVAudioEngine 和 24 kHz 双工 PCM 通话 |
| `apps/server` | Hono HTTP/WS、访问口令、连接与挂断收尾、PWA 静态资源 |
| `packages/voice-engine` | Realtime 适配器、句末识别、LLM 流式意群切分、OpenAI / Edge 合成、播放打断 |
| `packages/shared`、`packages/persona`、`packages/db` | 共享事件与验证、室友人设、SQLite 和 Drizzle |
| `tests` | 本地模拟供应商、协议集成测试与 Chrome 拨号测试 |

首周网关固定使用 24 kHz PCM16 单声道，客户端按设备实际采样率转换。两个方向的转写用同一条 `transcript` 事件传输，以 `role` 区分，每个事件带当前整段文本。`audio.done` 表示上游发完，`playback.finished` 表示端侧播完。

通话、表达卡、译文与朗读缓存保存在 `data/voicemate.db`。麦克风音频仅在采集、传输和识别期间保留。使用外部服务时，原始语音发给实时或识别服务，文字按用途发送至配置的对话、复盘与合成服务。[MVP 开发文档](docs/MVP-v0.1-开发文档.md)

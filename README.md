# Blurt

[English](README.en.md) · [Blurt v1.0 阶段开发文档](docs/Blurt-v1.0-阶段开发文档.md) · [前期产品设计稿](docs/产品设计-v1.0.md) · [Demo 开发与验收基线](docs/MVP-v0.1-开发文档.md)

Blurt 是一个纯语音英语陪练项目。浏览器、Android 和 iOS 客户端共用通话和复盘流程，六位预置伙伴默认都使用 OpenAI Realtime。选好伙伴后拨号，对方主动问候。卡壳时可看两句参考回答，挂断后逐句查译文、听地道表达，也可以再次拨号接着聊。

Milo 默认使用慢聊。在「通讯录 → Milo 的个人信息 → 编辑」选择「慢聊」或「自然」，保存后下次拨号生效。救生圈提供一句可填空的回答和一句反问。盲听时轻点头像可以偷看对方上一句，再点「译」看中文。挂断后先看听懂回响，两人的原话都能逐句展开译文，每通精选 0–3 张表达卡。救生圈、回响和译文共用「设置 → 学习复盘」的文本模型。

<img src="docs/assets/voicemate-demo.gif" width="280" alt="从通讯录拨号，查看救生圈，挂断后展开逐句译文">

演示使用模拟对话录制。

## 用 Docker Compose 部署

1. 在仓库根目录运行 `cp -n .env.example .env`。在 `.env` 中填写服务端的 `OPENAI_API_KEY`，再用 `openssl rand -hex 32` 生成独立的 `VOICEMATE_ACCESS_TOKEN`。实时模型和输入转写模型可按账户实际权限指定。
2. 从源码运行 `docker compose up -d --build --wait`。若使用已发布的镜像，在 `.env` 设置 `VOICEMATE_IMAGE=ghcr.io/xhuandy666/blurt:<完整发布标签>`，然后运行 `docker compose pull app && docker compose up -d --no-build --wait`。私有镜像需要先登录 GHCR 并具备包读取权限。
3. 在同一台电脑打开通讯录，在设置里输入访问口令，允许麦克风，拨给 Milo。需要换本机端口时设置 `VOICEMATE_PORT`。默认端口为 8787。[打开本机通话页](http://127.0.0.1:8787)

单网关进程提供网页和语音服务。Compose 命名卷挂载到 `/app/data`，保存数据库、加密密钥、伙伴记忆及朗读缓存。升级时沿用同一个 Compose 项目名。`docker compose down` 保留数据卷。升级前停机备份整个卷和当前镜像，恢复时使用新卷。[升级与回退手册](docs/Blurt-升级与回退.md)

### 手机 HTTPS 和局域网

公网域名解析到服务器后，开放 TCP 80 和 443，在 `.env` 填入 `VOICEMATE_DOMAIN=voice.example.com`（替换为你的域名）。运行下列命令后，Caddy 申请证书，并在同一域名下转发网页和通话 WebSocket。

```sh
docker compose -f compose.yaml -f compose.https.yaml up -d --build --wait
```

仅在局域网使用时，让手机能将自选主机名解析到网关内网 IP，然后在 `.env` 中填入该主机名，并添加 `VOICEMATE_CADDYFILE=Caddyfile.lan`。启动后执行下面的命令导出根证书，在自己的 iPhone 上安装，并在「设置 → 通用 → 关于本机 → 证书信任设置」启用完全信任。Android 发布包请使用系统信任的 HTTPS 证书，USB 联调见下文。打开 HTTPS 地址，或在原生 App 的设置中填入该地址和访问口令。

```sh
docker compose -f compose.yaml -f compose.https.yaml cp caddy:/data/caddy/pki/authorities/local/root.crt ./voicemate-root.crt
```

```mermaid
flowchart LR
    clients["浏览器 / iOS / Android"] <-->|HTTPS 与 WebSocket| proxy[Caddy]
    proxy <--> gateway["语音网关与 PWA"]
    gateway <-->|实时音频与转写| realtime[OpenAI Realtime]
    gateway <--> data[(SQLite 持久卷)]
    gateway --> review[救生圈、译文与复盘]
    gateway --> tts[表达卡朗读]
```

## 本机拨第一通电话

使用 Node.js 22.13+ 和 pnpm 11。以下命令均在仓库根目录执行。

```sh
pnpm install --frozen-lockfile
cp -n .env.example .env
pnpm build
pnpm start
```

1. 在根目录的 `.env` 填入有 Realtime 调用权限和可用额度的 `OPENAI_API_KEY`。密钥仅由服务端读取，已排除在 Git 之外。默认实时模型为 `gpt-realtime-2.1`，Milo 的默认音色为 `cedar`，输入转写为 `gpt-transcribe`。可在同一文件更换为账户可用的对应模型。[Realtime 会话配置](https://developers.openai.com/api/docs/guides/realtime-conversations) · [转写参数](https://developers.openai.com/api/reference/resources/realtime/subresources/client_secrets/methods/create)
2. 在浏览器打开本机通话页，允许麦克风，点「拨给 Milo」。保存密钥或更换模型后刷新页面，下次拨号会读取新配置。监听地址、端口和访问口令在启动时读取。[打开本机通话页](http://127.0.0.1:8787)
3. 听到问候后试说 “I have a 面试 tomorrow.”，等对方回应时插一句 “Actually, it’s on Friday.”。确认能听到新回复、旧声音停止、双方原话出现。再切换字幕、静音和挂断。调试时先戴耳机，再用外放重复一轮。

## 伙伴、通话与复盘

首次打开通讯录会看到 Milo。「街角」还有健身搭子 Andy、书友 Tom、影视同好 Leo、职场前辈 Iris 和旅行饭搭子 Maya。选中伙伴可直接拨号，也可先递一句话头。有效首通后会自动加入通讯录，复盘页可以点「暂不保存」。在「个人信息」可编辑人设、专长、音色和通话节奏，或把伙伴移回街角。旧库沿用原联系人的资料。

挂断后直接进入复盘。原句都能单独展开译文，表达卡只附在需要点拨的完整用户发言下。第一次点朗读按通话时的音色合成并缓存 WAV。摘要、表达卡分别显示生成状态，某一项失败可单独重试。历史入口可重新打开最近的记录。

每位伙伴独立保存「近期动态」和「长期默契」。复盘后生成的记忆可追溯到原通话，也可以手动添加。点「翻篇」后，后续拨号会避开该话题。如想再聊，可在「已翻篇的话题」里恢复。原通话保留。

在复盘卡点「收入表达本」即可收藏，点「已收藏」可打开表达本。累计收藏三个不同短语后，首页会显示入口。表达本支持听原通话音色、回看自己的原句、暂时放下、恢复、移除及导出 Markdown。后续通话用出已收藏的词时，可从复盘提示定位自己说的那一句。

跨伙伴主动引导为可选试用。部署者设置 `BLURT_EXPRESSION_TRIAL=1` 并重启服务后，用户可在表达本参加。下一通最多使用两条经过筛选的短语和通用语境。收藏、复盘和按需救生圈开箱可用。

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

### 候选构建和发布包

在 Actions 中手动运行 **Release candidate** 可验证 amd64、arm64 两种镜像，并下载签名的 arm64 APK 和未签名的设备 IPA。推送形如 `v0.1.0-rc.1` 或 `v0.1.0` 的版本标签后，工作流把已测镜像发到 GHCR，并将两个安装包附到对应的 GitHub Release。RC 标签发布为预发布版。[构建记录](https://github.com/xhuandy666/blurt/actions/workflows/release.yml) · [版本下载](https://github.com/xhuandy666/blurt/releases)

Android 首次安装使用 `adb install Blurt-arm64.apk`，后续同签名版本可用 `adb install -r Blurt-arm64.apk` 覆盖升级。已安装模板调试签名版的设备无法直接覆盖为发布签名版。标签会生成递增的版本号，同一版本的正式版可覆盖候选版。

独立维护此项目时，将自有 PKCS#12 签名库以 Base64 保存为仓库 Actions Secret `ANDROID_KEYSTORE_BASE64`，将口令存为 `ANDROID_SIGNING_PASSWORD`。使用别名 `voicemate-release` 并令私钥口令与签名库口令一致。请在仓库外妥善备份这两项，后续升级需要相同的签名身份。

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

在安装完整 Xcode 和 CocoaPods 的 Mac 上配对 iPhone，启用开发者模式。在 `apps/mobile` 执行 `pnpm exec expo prebuild --platform ios`，打开生成的 `ios/Blurt.xcworkspace`，为 Blurt target 选择自己的签名团队。选择设备并用 Xcode 运行，或执行 `pnpm exec expo run:ios --device --configuration Release`。开发者账户如要求唯一的 Bundle ID，可在本地配置后重新生成工程。手机端填入与 Safari 相同的 HTTPS 网关。

也可以在仓库的 Actions 页面手动运行 **Build iOS device IPA**。成功后下载 `Blurt-unsigned-device`，解压得到带 JS 资源的 `Blurt-unsigned.ipa`，用自己的 Apple 开发签名重签后安装。[iOS 设备构建](https://github.com/xhuandy666/blurt/actions/workflows/ios-device.yml)

### 五分钟真机验收

Android APK、iPhone 主屏幕 PWA、iOS 自签 App 分别操作一次，记录设备型号、系统、网络和外放或耳机。先拒绝麦克风，检查提示并重新授权。接通后交替说英语和夹中文的句子，切换三档字幕、静音和救生圈。外放时插嘴，确认旧音频停播，静音时仍能听见伙伴。连续通话满五分钟后挂断，从历史重开并展开双方译文。表达卡朗读作为可选功能单独验证。另拨一通断开网络，检查提示、恢复连接并重拨。记录实际时长、回声、打断是否误触和重拨结果。

## 工程入口

| 位置 | 功能 |
| --- | --- |
| `apps/mobile` | Expo Router 页面、Web AudioWorklet、Android AudioRecord/AudioTrack、iOS AVAudioEngine 和 24 kHz 双工 PCM 通话 |
| `apps/server` | Hono HTTP/WS、访问口令、连接与挂断收尾、PWA 静态资源 |
| `packages/voice-engine` | Realtime 适配器、句末识别、LLM 流式意群切分、OpenAI / Edge 合成、播放打断 |
| `packages/shared`、`packages/persona`、`packages/db` | 共享事件与验证、室友人设、SQLite 和 Drizzle |
| `tests` | 本地模拟供应商、协议集成测试与 Chrome 拨号测试 |

首周网关固定使用 24 kHz PCM16 单声道，客户端按设备实际采样率转换。两个方向的转写用同一条 `transcript` 事件传输，以 `role` 区分，每个事件带当前整段文本。`audio.done` 表示上游发完，`playback.finished` 表示端侧播完。

通话、表达卡、译文与朗读缓存保存在 `data/voicemate.db`。麦克风音频仅在采集、传输和识别期间保留。使用外部服务时，原始语音发给实时或识别服务，文字按用途发送至配置的对话、复盘与合成服务。

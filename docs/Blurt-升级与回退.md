# Blurt 自托管升级与回退

适用于仓库的单网关 Compose 部署。每个数据卷同时只运行一个网关。下面的备份示例针对已有实例；双架构演练和删除验收使用独立的合成数据。本页末尾记录当前候选版的自动验收结果和待测真机项目。

## 升级前留一个恢复点

在原部署目录、用原 Compose 项目名操作。先结束正在进行的通话并等待复盘收尾。选一个仓库外、空间足够且仅部署者可读的目录，保留原来的 `.env`、访问口令和 HTTPS 配置。脚本单独保存运行镜像及数据卷，环境文件由部署者另行保管。

```sh
backup_dir="$HOME/blurt-backups/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$(dirname "$backup_dir")"
docker compose stop app
bash scripts/data-volume.sh backup "$(docker compose ps -a -q app)" "$backup_dir"
```

备份包括整个 `/app/data` 下的 SQLite、存在的 WAL 等旁文件、加密设置依赖的 `voicemate.db.key`，以及同架构镜像归档、镜像 ID 和文件校验和。只有出现 `SHA256SUMS` 才表示写完。备份持有者可以恢复原话和服务密钥，请按私人数据保管；在应用内删除记录不会改写已存档的备份。

将 `.env` 中的 `VOICEMATE_IMAGE` 指向要升级的已发布镜像，沿用原数据卷。在核对目标版本后运行：

```sh
docker compose pull app
docker compose up -d --no-build --wait app
```

若拉取失败，保留备份和已停止的容器。原容器仍在且新程序尚未打开旧卷时，可用 `docker compose start app` 恢复原服务。

## 从备份恢复到新卷

先确认备份来自自己的部署，宿主支持备份所标的架构。下面的恢复会核对文件校验和，把整卷解包到全新卷，并用配套镜像启动。选用相同的 Compose 项目和访问口令。如果当前版本已经接收过新通话，先停写并按上一节另存当前现场。恢复点之后产生的通话、收藏和删除操作需要单独核对，恢复旧备份可能使当时仍存在的记录重新出现。

```sh
docker compose stop app
export BLURT_RESTORE_VOLUME="blurt-recovered-$(date +%Y%m%d-%H%M%S)"
bash scripts/data-volume.sh restore "$backup_dir" "$BLURT_RESTORE_VOLUME"
saved_image=$(cat "$backup_dir/image-id")
export VOICEMATE_IMAGE="blurt/recovery:${saved_image#sha256:}"
docker image tag "$saved_image" "$VOICEMATE_IMAGE"
docker compose -f compose.yaml -f compose.restore.yaml up -d --no-build --pull never --wait app
```

如原部署带有 `compose.https.yaml`，继续使用同一代理配置。恢复成功后，把镜像标签、恢复卷名、项目名与正在使用的 Compose 文件组合记入部署配置，后续重建沿用同一组。原卷保留用于核对差异。核对伙伴资料、已翻篇的话题、表达本条数及状态；进入设置确认密钥可解密，使用合成账号时再进行拨号。

## 统一验收与放行记录

| 场景 | 操作和通过条件 |
| --- | --- |
| Linux amd64 与 arm64 | 在对应 runner 上构建本地镜像，执行 `bash scripts/test-compose.sh`。候选流水线还从旧 Demo 提交 `2b285b3` 构建镜像，通过 `BLURT_LEGACY_IMAGE` 传给脚本。在临时卷写入合成旧资料、通话和密钥，经过升级、新版整卷恢复、旧镜像配旧卷回退三步，逐步核对数据。记录提交、平台和镜像 ID。 |
| 浏览器、Android、iPhone | 执行现有协议和浏览器回归。分别在真机已授权和首次授权时试音，记录点击到实际首音的时间、输出路由与是否听到。已有授权、正常网络下以 3 秒为目标。实际通话期间发起试音应提示占用。 |
| 通话中断与删除 | 用合成台词检查切后台、系统来电、断网重拨、网关重启和同时挂断。对比原话顺序及未收齐标记，重拨有独立会话。删除前后分别看最近通话、伙伴记忆、表达原句和 Markdown 导出，验证已翻篇、手改及多来源记忆，重复删除与迟到任务应无残留。 |
| Android 覆盖与 iOS 安装 | 检查 PWA 名称、原生显示名为 Blurt。Android 使用新 `Blurt-arm64.apk` 和原发布证书覆盖旧包，保留连接设置。iOS 使用原团队和可升级的标识重签 `Blurt-unsigned.ipa` 后真机拨号。两个原生工程默认包标识均为 `dev.voicemate.app`。 |
| 放行 | 记录提交、包版本、机型、OS、网络、耳机或外放、模型及 Prompt 版本。仅记录合成台词或经同意的观察。遇到跨伙伴隐私串入、已翻篇话题复活或升级丢数据，停止放行并保存现场，按上节恢复。 |

手动运行候选流水线可下载 APK、未签名 IPA 和两种架构的网关镜像。选择与 Docker 宿主匹配的 `image-amd64` 或 `image-arm64` 工件，解压后用 `docker load -i amd64.tar.gz` 或 `docker load -i arm64.tar.gz` 导入，再用候选提交中的 Compose 文件和独立项目名启动。镜像的本地标签为 `voicemate/local:dev`。发布由版本标签触发。私钥、部署口令和真实卷留在部署环境。

## v1.0.0-rc.1 自动验收记录

2026-12-07。候选代码为 `23933240b5f6a441648dc6945d500b366a472336`，通话 Prompt 为 `blurt-phase4.1`。手动构建的五项任务全部通过。自动用例使用临时数据库、合成台词和模拟语音／学习服务。[候选构建及工件](https://github.com/xhuandy666/blurt/actions/runs/47779132606) · [对应源码](https://github.com/xhuandy666/blurt/tree/23933240b5f6a441648dc6945d500b366a472336)

| 范围 | 实测结果 |
| --- | --- |
| 通话与复盘 | TypeScript、构建和 18 项集成测试通过。本机 Chrome 完成五分钟模拟通话，覆盖打断、静音、救生圈、完整播完再挂断和复盘。播放中挂断保留未完成标记。伙伴近况生成失败时，已生成的回响与记忆可用，重启后可只重试近况。 |
| 记忆与表达 | 连续三份旧简报在翻篇后均未将该话题带回下一通。捕获给 Tom 的开场和救生圈输入，核对从 Andy 通话带入的内容仅含可迁移短语与通用语境。复盘可区分用户自发说出、求助后说出和仅听伙伴说出。删除来源通话时，手改和多来源记忆各自按剩余依据保留，收藏的短语解除原句引用。 |
| 故障恢复 | 通话中强制终止隔离的网关进程，以同一数据库重启后，原话顺序、完整句和已落盘的半句均保留。另一通断网后立即重拨生成独立会话，连续发出两次挂断请求只结算一次。 |
| 表达本 | 旧卡手选词组、同卡重复收藏、第三个不同短语解锁、暂停／恢复、移除后保留入口均通过。浏览器实际下载的 Markdown 与测试账户的两条表达逐字一致，默认导出省去原句，显式选择后可包含原句。 |
| 部署 | Linux amd64、arm64 的原生 runner 均从旧 Demo `2b285b3` 升级到候选版，再做新版整卷恢复和旧镜像配旧卷回退。验证旧联系人、记忆、历史原话和加密设置，以及新卷中的已翻篇话题和收藏表达。 |
| 移动安装包 | Android 与 iOS 的展示名称均为 Blurt，标识为 `dev.voicemate.app`，版本为 `1.0.0`，构建号为 `10000001`。Android 16 arm64 模拟器用候选 APK 覆盖历史签名 APK，首次安装时间和应用 UID 均保留。冷启动后沿用原口令读到测试联系人。iOS 已验证设备包结构、可执行文件和 JS bundle。 |
| 线路试音与原生导出 | Chrome 和 Android 模拟器均完成试音四步，测试库的通话条数仍为零。Android 模拟器首次弹出麦克风授权框后试音，以及已有授权后再次试音，均收到原生播放完成回执。Android 系统目录选择器实际保存了表达本，读回内容与预期 Markdown 完全一致。 |

四份下载工件均已与该次 Actions 运行的 SHA-256 摘要核对。镜像 ID 来自相应归档的配置，Android 指纹来自新旧 APK 的签名证书。

| 校验对象 | SHA-256 |
| --- | --- |
| Linux amd64 镜像 ID | `3242005d343240177bacbb404aafab01cd71843e6f75880a279deef0de78c8a7` |
| Linux arm64 镜像 ID | `d9b14859160b1c2ccf14447d0bcfd493dbc17daee20e57e22bbbf93ef78a0586` |
| Android 签名证书指纹 | `42378bcfb6849e0cec48c5141f32224d9fe39bafda14687732cb947792815a9c` |

**留待真机。** 用同一候选版，在 Android、iPhone Safari／主屏幕 PWA、重签 iOS App 各完成五分钟真实 Realtime 通话。记录慢聊与自然档的抢话、首音和插嘴停播、耳机与外放切换、来电或切后台后的恢复，以及 iOS 文件保存。另用真实复盘模型核对回响和表达卡。次日／7 日回拨、是否感觉被考词需要跨日试用记录。正式版标签等待真机放行。

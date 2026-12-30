# NetPulse Proxy

[下载 Android ARM64 v1.9](https://github.com/matterquestion/netpulse-proxy/releases/download/v1.9/NetPulseProxy-android-arm64-v1.9.apk) · [查看发布说明](https://github.com/matterquestion/netpulse-proxy/releases/tag/v1.9)

该安装包使用本地调试签名，可覆盖安装同签名的 v1.8。

APK SHA-256 `8726932AC4176901DA70CCD1F517F8B7F773D9D612AB9B0D317D7CCDA92D9CEC`

在「节点」页点击「更新全部」即可批量刷新订阅。点击「订阅管理」展开或收起列表，点订阅名称查看详情。更新失败的订阅会保留原节点，可点击对应的刷新按钮单独重试。手动导入的节点不参与更新。

## 获取和更新源码

首次获取项目时运行以下命令。已有本地仓库可在项目目录运行 `git pull --ff-only`。

```powershell
git clone https://github.com/matterquestion/netpulse-proxy.git
cd netpulse-proxy
npm ci
```

Android 工程位于 [android](android)，桌面端位于 [electron](electron)，共享逻辑和界面位于 [src](src)。[Android 构建工作流](.github/workflows/build-android.yml) 包含内核和地理数据库的下载步骤。工具链、签名私钥和用户订阅不随源码分发。

## 项目简介

跨平台（**Windows 桌面端 + Android 移动端**）代理客户端，基于 **Mihomo (Clash.Meta)** 内核打造，专为 **JMS (Just My Socks) 订阅**与**自建独立 VPS 节点**混合使用而设计。

## 核心特性

* **JMS 订阅 + 独立 VPS 节点统一接入**：支持 JMS Base64 订阅、Clash YAML 订阅，以及手动粘贴 `vless://`（含 Reality）、`vmess://`、`ss://`、`trojan://`、`hy2://` 节点链接。
* **出口 IP 与所在地实时检测**：自动对比「代理出口 IP（国家/城市/ISP/ASN）」与「本机直连 IP」，一眼确认代理是否真正生效。
* **多目标连通性体检**：实时检测 Google、GitHub、OpenAI/ChatGPT、Claude、YouTube 与国内直连的可达性与毫秒级延迟。
* **实时速率与流量监控**：实时上/下行吞吐折线图、本次会话/今日/历史累计流量持久化、近 7 天柱状图与活跃连接列表（支持按域名检索及一键断开）。
* **智能分流与高可用**：内置 `⚡ 自动测速 (url-test)`、`🛡️ 故障切换 (fallback)`、`🤖 AI 专用`（优先挂载独立 VPS 节点）及国内外规则/GeoIP 分流。
* **系统代理与 TUN 接管**：Windows 一键开关系统代理（退出自动清理），支持管理员权限启用 TUN 虚拟网卡，也支持开启局域网共享给手机直连。

## Windows 快速启动

```powershell
npm run build
npm start
```

开发模式（热重载）：

```powershell
npm run dev:electron
```

首次启动后，点击仪表盘顶部 **「一键安装 Mihomo 内核」**（或导入本地 `mihomo.exe`），再进入「节点与订阅」粘贴你的 JMS 订阅链接或 VPS 节点即可使用。

## Android 应用范围与快捷分流

在「设置 → 虚拟网卡 TUN」选择接管范围。默认保持全部应用接管，仍按概览中的模式转发，NetPulse 自身除外。

* 只让几个应用使用代理时，选「仅选中」，勾选应用并开启「选中应用强制代理」。VPN 连接期间这些应用统一使用主节点，忽略域名和 IP 规则。其余应用使用系统网络。关闭强制代理后，选中应用恢复概览里的分流模式。
* 如果只想让少数应用绕过 VPN，选「排除选中」。绕过的连接不会进入流量页。应用列表仅包含有启动入口的应用，按应用名或包名搜索。
* 关闭 TUN 后只启动 HTTP / SOCKS5 代理端口，应用需要手动指定代理。修改接管范围后点击「保存并重连」。VPN 未运行或重连期间不保证阻断直连。

在流量页点地址，选择精确域名或单个目标 IP，再点「走代理」或「直连」。规则自动保存到自定义规则首位，规则分流模式下对新连接生效。单个 IP 匹配已知的目标地址，域名连接建议优先选域名。再次点相同地址可移除覆盖规则。

## 连接归属与出口查询

在「流量」中点开连接，可以分别查看域名对应的常见服务、目标 IP 的网络运营方和 ASN、国家或地区、传输协议、入站方式、命中规则及出口链路。公网 IP 归属优先采用内核提供的国家或地区，其余用离线 IP 段数据补充。网络注册信息可能属于 CDN 或云服务商，无法据此确定物理机房地址。代理仅返回域名时，不会用代理节点 IP 代替目标 IP，也不会为补全归属额外解析域名。

离线索引 `public/networks.bin` 来自 [IPtoASN](https://iptoasn.com/) 的 IPv4 和 IPv6 合并数据，按 [PDDL 1.0](https://opendatacommons.org/licenses/pddl/1-0/) 发布。更新时下载 `https://iptoasn.com/data/ip2asn-combined.tsv.gz` 后运行 `node scripts/build-network-index.mjs <下载文件路径>`，然后重新构建应用。归属查询无需上传连接记录。

Android 概览在连接和切换线路后通过本地混合代理端口查询出口 IP。规则模式下，这个 IP 仅代表检测站的访问路径。查询优先使用 api.ip.sb，失败后尝试 ipinfo.io 和 api.ipify.org。手动网络检测还会对比本机直连出口并检测目标站点。

## Android 本地一键打包 APK

项目已集成完整 Capacitor Android 工程 + 原生 `VpnService`（[NetPulseVpnService.java](android/app/src/main/java/com/netpulse/proxy/NetPulseVpnService.java) + `libmihomo.so` + `hev-socks5-tunnel` 全流量接管）：

1. **本地直接打包（已配置便携 JDK 17 + Android SDK 34）**：
   双击运行 `build-android-local.bat`，构建产物位于：
   * `android\app\build\outputs\apk\debug\app-debug.apk`
   * 根目录副本：`NetPulseProxy-android-arm64.apk`
2. **云端 GitHub Actions 打包**：推送到 GitHub 后在 **Actions → Build Android APK** 也可自动构建 APK。

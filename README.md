# SONA · Atelier Edition — 局域网音乐遥控

> 用手机浏览器或专属 Android App，在同一局域网内零延迟实时遥控 Windows 电脑上的 **网易云音乐** 与 **Spotify**。

## 特性亮点

### 高保真视觉与极低 GPU 占用
- **Spatial Glass × Tactile Hi-Fi**：自适应 4 色封面流体光场（硬件低分采样 + 切歌渐变后自动休眠 0% GPU）、56 柱雕塑感声波进度条、逐行双语同步歌词。
- **三态播放舞台**：支持一键切换 **黑胶唱机**（物理惯性旋转 + 机械落针唱臂动画）、**画廊封面** 与 **同步歌词**；支持封面左右滑切歌、上下滑调音量与顶部下拉收起。
- **双形态真响应式布局**：手机端为悬浮玻璃胶囊导航 + 全屏播放台；电脑宽屏自动展开为双栏 Hi-Fi 音频控制台。
- **6 套氛围主题**：流体取色 / 暗房黑胶 / 月光玻璃 / 雨落窗台 / 京都夜樱 / 星轨深空（同时保留 `/v1/` 经典版界面对照）。

### 稳定可靠的底层架构
- **FastAPI + WebSocket (`/ws`) 实时推送**：状态变化毫秒级广播，配合前端乐观更新锁，告别进度条跳回与按钮闪烁。
- **单常驻事件循环 Windows SMTC 调度**：订阅系统媒体事件并串行执行控制指令，解决并发轮询与点击抢锁失败问题。
- **网易云音乐深度适配**：
  - 复用单条本机回环 CDP 长连接（`127.0.0.1:9223`），绝不启动或重启客户端、绝不调用 `orpheus://`（兼容 BetterNCM / InfLink-rs）。
  - 搜歌点击默认**插播到当前曲目后立即播放**（不清空原队列），支持 `+` 下一首播放、完整歌单同步（最高 1000 首）、队列点击跳播与拖拽排序、我喜欢同步、电脑桌面歌词开关。
  - 未开启 9223 端口时自动优雅降级为 Windows SMTC 基础控制。
- **Spotify 桌面端完整控制**：
  - 修复切出随机模式时未关闭 Shuffle 的问题；支持**自动跟随当前正在播放的软件**。
  - 统一支持**电脑系统主音量 / 应用独立音量**一键切换及一键静音。
  - 清洗歌曲后缀（`feat.`、`Remastered` 等）提升 Spotify 封面与双语歌词匹配率。
- **极简局域网连接与桌面托盘**：
  - 智能过滤 VirtualBox / Clash / VPN 虚拟网卡，优先呈现真实 Wi-Fi 局域网 IP 并生成二维码。
  - 内置 Windows 系统托盘伴侣，后台静默常驻；支持 **Android App (`SONA-2.0.apk`)** 一键扫描局域网自动发现电脑。

---

## 环境要求

- **操作系统**：Windows 10 (1809+) 或 Windows 11
- **Python**：3.11 或更新版本
- **桌面播放器**：网易云音乐桌面端 和/或 Spotify 桌面端

---

## 快速上手（Windows）

### 1. 安装依赖

```powershell
git clone https://github.com/CityLover12/sona-music-remote.git
cd sona-music-remote
.\scripts\install.ps1
```

### 2. 启动服务

```powershell
# 系统托盘后台运行（推荐，默认端口 8780）
.\scripts\start.ps1 -Tray

# 或前台运行查看控制台地址输出（可用 -Port 自定义端口）
.\scripts\start.ps1 -Port 8780
```

### 3. 放行局域网防火墙（手机跨设备访问需执行一次）

仅放行专用网络（Private）下的本地子网（LocalSubnet）访问 TCP 8780 端口：

```powershell
.\scripts\firewall.ps1 -Port 8780
```

### 4. 手机连接 / 安装 Android App

- **方式 A（手机浏览器 / PWA）**：在电脑浏览器打开 `http://127.0.0.1:8780/?qr=1`，用手机扫码即连，无需配对码。
- **方式 B（Android App）**：在 GitHub Releases 下载 `SONA-2.0.apk` 安装，打开后点击 **「一键自动发现局域网电脑」** 即可自动接入。

---

## 启用网易云完整队列与点歌（可选）

基础播放/暂停、切歌、进度拖动与音量调节开箱即用。如需在手机端**搜歌点播、读取与拖拽播放队列、开关桌面歌词**，请在电脑端网易云桌面快捷方式的目标参数末尾追加：

```text
--remote-debugging-address=127.0.0.1 --remote-debugging-port=9223
```

然后手动完全退出并重新打开一次网易云音乐。调试端口仅绑定 `127.0.0.1`，不对外暴露。

---

## 自编译 Android APK（可选）

项目内置无 Gradle 依赖的轻量化 Android 构建脚本（需要 JDK 17 与 Android SDK 34）：

```powershell
$env:SONA_ANDROID_TOOLCHAIN = "你的工具链路径（包含 jdk 与 android-sdk）"
$env:SONA_KEYSTORE_PASS = "你的本地签名口令"
.\android\build.ps1
```

产物输出在 `android/dist/SONA-2.0.apk`（构建产物与私钥目录均已被 `.gitignore` 排除）。

---

## 隐私与安全说明

- **仅限可信局域网使用**：无配对码设计面向家庭/私人 Wi-Fi，请勿将 `8780` 端口映射至公网。
- **零凭据落盘**：网易云个人歌单与喜欢功能仅在内存中通过 Windows DPAPI 临时读取当前登录客户端的本地 Cookie，不写入日志、配置文件或前端存储；绝不读取或存储 Spotify 账号凭据。

---

## 开发与测试

```powershell
.\.venv\Scripts\python.exe -m pytest -v
.\.venv\Scripts\python.exe -m compileall -q app tests packaging
```

## 致谢与协议

网易云本地调试通道设计思路参考了 MIT 协议项目 [Seraph310/cloudmusic-desktop-mcp](https://github.com/Seraph310/cloudmusic-desktop-mcp)。本项目与网易云音乐、Spotify 无任何官方关联，基于 [MIT License](LICENSE) 开源。

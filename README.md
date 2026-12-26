# B站日文实时字幕插件 (bilibili-jp-live-sub)

基于 **Chrome Manifest V3 + WebSocket + 本地 `faster-whisper`** 的 B 站日文实时悬浮字幕浏览器插件——纯本地语音识别，无需付费 API，不上传隐私音频。

> **Star 里程碑**：当前优先适配 B 站网页端；如果觉得好用欢迎点个 **Star**！**满 50 Star 后继续适配 YouTube 及其他通用 HTML5 视频网站**（核心音频捕获与转写引擎已与站点解耦，扩展成本很低）。

---

## 核心特性

- **Chrome Manifest V3 完整架构**：通过 `tabCapture` 捕获标签页音频，在 `offscreen` 文档中处理音频流，由 `background.js`（Service Worker）调度，通过 `content.js` / `content.css` 在视频上方渲染可交互的悬浮日文字幕。
- **纯本地实时转写（零 API 费用）**：本地 Python 服务基于 `faster-whisper` 实时识别日文语音，通过 **WebSocket** 低延迟推送回网页。
- **一键自动拉起（Native Messaging）**：支持可选的 Chrome Native Messaging 宿主脚本（`native_host.py`），点开插件自动启动本地识别服务。
- **干净安全**：无任何硬编码密钥、不读取 B 站 Cookie、不收集任何用户数据。

---

## 工作原理

```mermaid
flowchart LR
    A["B站视频标签页"] -->|"tabCapture 捕获音频"| B["offscreen.js<br/>(音频分片处理)"]
    B -->|"WebSocket 实时传输"| C["server.py<br/>(本地 faster-whisper)"]
    C -->|"识别结果 JSON"| D["background.js<br/>(Service Worker)"]
    D -->|"消息推送"| E["content.js + content.css<br/>(视频上方悬浮字幕)"]
    F["popup.html / popup.js"] -.->|"开关与参数控制"| D
```

---

## 怎么下载与安装（小白友好步骤）

### 第 1 步：下载代码

点击页面右上角绿色的 **`<> Code`** 按钮 → **`Download ZIP`** → 解压到任意英文路径文件夹（或使用 `git clone`）：

```bash
git clone https://github.com/lutianze30-dotcom/bilibili-jp-live-sub.git
```

### 第 2 步：加载 Chrome 浏览器插件

1. 打开 Chrome / Edge 浏览器，地址栏输入：`chrome://extensions`
2. 打开右上角的 **「开发者模式」**
3. 点击左上角 **「加载已解压的扩展程序」**
4. 选择本项目里的 **`extension/`** 文件夹，即可完成安装。

### 第 3 步：安装并启动本地识别服务

1. 确保电脑已安装 **Python 3.10+**（安装时勾选 `Add Python to PATH`）。
2. 双击运行 **`install.bat`**（自动安装 `faster-whisper`、`websockets`、`numpy`）。
3. 双击运行 **`start_server.bat`** 启动本地识别服务。
4. 打开任意 B 站日文视频，点击浏览器右上角插件图标即可开启实时悬浮字幕。

> **进阶（可选）**：如果想免去每次手动双击 `start_server.bat`，可把 `native_manifest.example.json` 复制为 `native_manifest.json`，填入你的本机路径和扩展 ID 后注册到 Chrome Native Messaging Host。

---

## 后续路线图（Roadmap）

- [x] B 站网页端实时日文字幕悬浮渲染
- [x] 本地 `faster-whisper` WebSocket 服务与一键安装脚本
- [ ] **50 Star 解锁**：适配 YouTube 与通用 HTML5 `<video>` 视频站点
- [ ] 可选双语对照与字幕样式快捷调节

---

## 安全与版权说明

- 本仓库**不包含**任何动漫/视频字幕文件（`.srt`）、用户日志或个人配置。
- 本插件仅用于个人外语学习与辅助观看，不内置任何绕过平台限制的功能。

## License

MIT

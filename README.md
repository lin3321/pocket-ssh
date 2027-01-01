# Pocket SSH

**轻量、防冻结、单文件跨平台 Web SSH 工作台** —— 专为高频远程操作 VPS 与远程 AI 编程 CLI（Antigravity CLI / Claude Code / Codex CLI 等）打磨。

把一个约 8MB 的可执行文件拷到任意 **Windows / macOS / Linux** 电脑上，双击即可在浏览器里打开干净清爽的多机 SSH + SFTP 工作台，无需安装任何运行依赖。

[![Release](https://img.shields.io/github/v/release/lin3321/pocket-ssh?style=flat-square)](https://github.com/lin3321/pocket-ssh/releases)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=flat-square)](./LICENSE)

![Pocket SSH 多 VPS 同屏分屏 + SFTP 文件管理 + Antigravity CLI 运行效果](./docs/preview-split.png)

---

## 为什么做 Pocket SSH？

- 用部分桌面 SSH 客户端跑远程 AI CLI 时，高频流式输出容易导致终端假死、键盘冻结无法输入；
- 用重型客户端查看远程 VPS 文件或传图时又卡顿、吃内存；
- 在陌生电脑或临时切换设备连 VPS 时，不想把 `.pem` 私钥残留在本地硬盘。

**Pocket SSH** 用单个 Go 二进制内嵌 `xterm.js` 前端，只保留最高频、最实用的能力：清爽、秒开、不卡顿、不留痕。

---

## 核心特性

- **🛡️ 防冻结终端引擎**：`xterm.js 5.5` + 禁用 XOFF 流控 + 8ms 渲染合批，内置 **「🔄 一键解冻」**（发送 XON 并强制触发 SIGWINCH 重绘）与 **「⚡ 一键 tmux」**（断网保活会话）。
- **📁 轻量 SFTP 文件管理**：右侧边栏秒开远程目录，支持目录浏览、点击下载、拖拽上传，流畅不卡顿。
- **📷 内置截图标注直传 VPS**：
  - 快捷键 `Alt+Shift+S`（或顶部 **「📷 截图」** / **「⏱3s」** 3 秒延时截屏），支持 **框选裁剪、矩形框、箭头、画笔标注**；
  - 按 `Enter` 自动上传高清 PNG 到 `~/uploads/` 并**自动把服务器绝对路径填入当前终端**，远程喂图给 AI CLI 一步到位；
  - 同时支持 **`Ctrl+V` 直接粘贴剪贴板图片** 和 **拖拽本地文件到终端窗口** 上传。
- **⊞ 多 VPS 同屏分屏**：支持标签页切换 + 多机平铺分屏操作，SFTP 与快捷工具自动跟随当前聚焦窗口。
- **🔑 私钥仅驻留内存**：支持上传/粘贴 `.pem` 私钥（含 Passphrase）与密码登录，凭据仅存于内存、绝不写入本机磁盘；Windows 下无黑窗运行，关闭浏览器标签后自动安全退出后台进程。

---

## 快速下载使用（推荐）

前往 [**GitHub Releases**](https://github.com/lin3321/pocket-ssh/releases) 下载对应平台的单文件成品：

| 平台 | 文件名 | 说明 |
| :--- | :--- | :--- |
| **Windows (x64)** | `pocket-ssh-windows-amd64.exe` | 无黑窗运行，双击即开 |
| **macOS (Apple Silicon M1–M4)** | `pocket-ssh-macos-arm64` | 首次运行执行 `chmod +x` 授权 |
| **macOS (Intel)** | `pocket-ssh-macos-amd64` | 首次运行执行 `chmod +x` 授权 |
| **Linux (x64)** | `pocket-ssh-linux-amd64` | `chmod +x` 后直接运行 |

> **macOS 提示**：首次打开如遇系统安全拦截，可在终端运行：
> ```bash
> chmod +x ./pocket-ssh-macos-arm64
> xattr -d com.apple.quarantine ./pocket-ssh-macos-arm64
> ./pocket-ssh-macos-arm64
> ```

---

## 常用快捷键与使用技巧

| 操作 | 快捷键 / 方式 |
| :--- | :--- |
| 内置截图并标注上传 | `Alt + Shift + S`（编辑页按 `Enter` 上传并填路径） |
| 粘贴文字或剪贴板图片 | `Ctrl + V` / `Cmd + V`（剪贴板为图片时自动上传到 VPS） |
| 智能复制 | 选中文字后按 `Ctrl + C` / `Ctrl + Shift + C` / **鼠标右键**（未选中文字时 `Ctrl + C` 照常发送中断信号） |
| 在 `tmux` 或全屏 TUI 中复制 | **按住 `Shift` + 鼠标左键拖动** 选中文字，再用 `Ctrl + C` 或右键复制 |
| 快速上传文件 | 直接把文件拖进终端黑色区域，或在 SFTP 侧边栏拖入 |

---

## 命令行参数（进阶 / 服务端自托管）

默认双击仅监听 `127.0.0.1` 随机端口并自动生成一次性访问 Token。如需手动指定端口或后台常驻，可使用以下参数：

```bash
./pocket-ssh-linux-amd64 \
  -addr 127.0.0.1:8888 \
  -no-open \
  -keep-alive \
  -token your-custom-token
```

- `-addr`：监听地址（默认 `127.0.0.1:0` 自动分配端口）
- `-no-open`：启动后不自动打开浏览器
- `-keep-alive`：关闭浏览器标签页后仍保持后台常驻
- `-token`：自定义访问令牌（留空则每次启动随机生成）

---

## 从源码编译

需要 Go 1.24+：

```bash
# 当前平台编译
go build -ldflags="-s -w" -o pocket-ssh .

# Windows 无黑窗单文件编译
GOOS=windows GOARCH=amd64 CGO_ENABLED=0 go build -ldflags="-s -w -H windowsgui" -o dist/pocket-ssh-windows-amd64.exe .
```

---

## 安全说明

- 所有 API 与 WebSocket 均受启动时随机生成的 `token` 保护，默认仅绑定本机回环地址 `127.0.0.1`。
- 主机书签仅保存在本地浏览器的 `localStorage` 中，**只记录主机地址、端口和用户名，绝不保存密码或 `.pem` 私钥**。
- 如需部署在公网服务器上使用，请务必配置反向代理（HTTPS）及强自定义 `-token`。

---

## 关注与交流

欢迎提 [Issue](https://github.com/lin3321/pocket-ssh/issues) 或 PR，如果你在远程连 VPS / 跑 AI CLI 时还有其他痛点，欢迎留言交流！

- **X (Twitter)**：[@lindidi0206](https://x.com/lindidi0206)（持续分享 AI CLI 与自动化效率小工具）
- **工具店铺**：[shop.addgravity.cc](https://shop.addgravity.cc/)
- **Telegram 交流**：[@lin3321](https://t.me/lin3321)

觉得好用的话，欢迎点一个 **Star ⭐** 支持一下！

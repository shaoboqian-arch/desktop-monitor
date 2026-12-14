<div align="center">

# 桌面监控仪（Desktop Monitor）

**把多平台 AI 额度监测与后台进程诊断融进一个液态玻璃置顶悬浮窗**

AI 额度 · 磁盘空间 · 后台诊断 · 贴边隐身 · stdio MCP

![Version](https://img.shields.io/badge/version-V1.1.0-19c8b9.svg)
![Platform](https://img.shields.io/badge/platform-Windows%2010%2F11-brightgreen.svg)
![Stack](https://img.shields.io/badge/WinForms-WebView2-794f27.svg)
![License](https://img.shields.io/badge/license-MIT-blue.svg)

</div>

---

## 项目简介

桌面监控仪（Desktop Monitor）是一款面向 Windows 10 / 11 的轻量级桌面置顶悬浮 HUD（`200px–720px` 可调宽度液态玻璃面板）。在一个浮窗内通过顶部分段一键切换 **「额度」** 与 **「后台」** 两大监控视图——既可只读采集多平台 AI 模型余量/余额与本机固定磁盘空间，也能以低开销查看处理器/内存排行、常驻后台程序、定时任务与开机自启项。

项目采用 **隐私配置分离** 设计：所有本机运行时配置、自定义私有进程规则与采集缓存均留在本地、不进入版本库；仓库内仅包含脱敏后的默认模板与合成示例。

## 主要功能

### 🧊 单一原生液态玻璃宿主（`DesktopMonitorHost.cs`）

- C# WinForms + Edge WebView2 透明浮窗，遵循设计规范 [设计语言拆解 v3.1](docs/用量统计面板-设计语言拆解-v3.1.md) 与统一样式基线 [design-tokens.css](ui/shell/design-tokens.css)
- 左右边缘原生拖拽调宽（默认 `312px`，范围 `200px–720px`）、高 DPI 自适应、多屏位置与宽度记忆（保存在 `%LOCALAPPDATA%\DesktopMonitor\`）
- **屏幕贴边自动隐身（Edge-Peek）**：拖至屏幕最左/最右外边缘吸附，离开自动缩成半透明细边条，悬停或点击即可展开
- **开机自启开关**：在「设置 → 窗口」内一键切换（[Enable-Autostart.ps1](Enable-Autostart.ps1)）

### 📊 「额度」视图（只读并发采集）

- 通过 [Collect-Quota.ps1](collect/Collect-Quota.ps1) 与 [collect_sources.py](collect/collect_sources.py) 本机只读并发采集：Antigravity（`agy CLI`）、ChatGPT / Codex、智谱 ZCode、WorkBuddy、豆包、DeepSeek Harness、Grok Bot，以及自定义 HTTP JSON / 命令源
- **自动盘符发现**：默认自动枚举本机所有固定磁盘（C 盘默认 80% 告警，其余 90%），亦可在设置页按盘符覆写开关与阈值
- **优雅降级**：未安装 `cryptography` 时，无需解密的监控源与磁盘、后台页面仍可正常运行，需解密项会清晰给出依赖提示

### ⚙️ 「后台」视图（进程与自启诊断）

- 基于 [judge.js](ui/proc/judge.js) 与 [names.js](ui/proc/names.js) 在宿主进程内增量采样处理器 / 内存 / 运行时长 / 窗口归属，非当前分页自动降频挂起
- 内置常见中文软件对照表（支持通过 `ui/proc/names.local.js` 追加私有规则）
- 默认纯只读；仅在「设置 → 后台」主动开启「允许在这里关闭程序」后，才可对「建议关闭」进程执行安全关闭与 3 秒 / 15 秒存活核实（自动跳过系统组件与本程序自身）

### 🔌 标准 stdio MCP Server

- 内置标准 **stdio MCP Server**（[mcp_server.py](collect/mcp_server.py)），支持设置页一键自检与复制 MCP 客户端配置

## 技术栈

| 层级 | 技术选型 |
|:---:|:---|
| 桌面宿主 | C# WinForms + Edge WebView2（系统自带 `.NET Framework 4.x` 编译） |
| 界面与样式 | HTML / CSS / JavaScript（Liquid Glass + `design-tokens.css`） |
| 额度采集与 MCP | PowerShell + Python 3.10–3.14（可选 `cryptography>=41.0.0`） |
| 隐私门禁 | `tests/verify_public_safe.py` + `.gitignore` 运行时隔离 |

## 操作说明

### 基本使用

1. 克隆仓库并可选安装解密依赖：
   ```powershell
   git clone https://github.com/shaoboqian-arch/desktop-monitor.git
   cd desktop-monitor
   pip install -r requirements.txt
   ```
2. 双击 `启动桌面监控仪.bat`，或运行：
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File ".\Start-DesktopMonitor.ps1"
   ```
3. 首次启动会自动从 `config/settings.example.json` 复制生成本机私有的 `config/settings.json`，并调用系统自带的 `csc.exe` 将宿主编译至 `bin/DesktopMonitor.exe` 后拉起悬浮窗。

### 隐私分离与本地自定义

| 用途 | 入仓模板 | 本机私有文件（已忽略） |
|:---|:---|:---|
| 应用与监控源配置 | [config/settings.example.json](config/settings.example.json) | `config/settings.json` |
| 自定义进程 / 任务 / 自启规则 | [ui/proc/names.local.example.js](ui/proc/names.local.example.js) | `ui/proc/names.local.js` |
| 隐私门禁自定义敏感词表 | [tests/public_safe.local.example.txt](tests/public_safe.local.example.txt) | `tests/public_safe.local.txt` |
| 运行时采集缓存与编译产物 | — | `data/`、`bin/`、`collect/data/` |

如需要识别自己的私人脚本或内部服务名称，可将 [ui/proc/names.local.example.js](ui/proc/names.local.example.js) 复制为 `ui/proc/names.local.js` 并填入规则，刷新窗口即可生效。

## 使用边界

- 运行要求 Windows 10（1809+）或 Windows 11 x64，以及 Microsoft Edge WebView2 Runtime（Windows 11 通常自带；仅使用「后台」视图时无需 Python）。
- 所有采集脚本与诊断视图默认只读，绝不将 Token、Cookie、API Key 或私有命令行写入仓库。
- 后台关闭进程功能默认关闭，系统、驱动与安全软件进程不会被列为可关闭建议。

## 开发指南

### 环境准备

- Windows 10（1809+）/ Windows 11 x64（系统自带 `.NET Framework 4.x` `csc.exe`）
- Microsoft Edge WebView2 Runtime
- Python 3.10–3.14（使用「额度」采集与 MCP 时需要）

### 本地构建与验证

版本号唯一真源为根目录 `VERSION`。提交或公开发布前必须通过以下检查：

```powershell
# 1. 隐私与跟踪清单门禁检查
python tests/verify_public_safe.py

# 2. MCP 服务自检
python collect/mcp_server.py --self-test

# 3. 宿主关闭流程安全自测
.\bin\DesktopMonitor.exe --close-selftest
```

## 项目结构

```text
desktop-monitor/
├── assets/                     # 应用图标资源
├── collect/                    # 额度采集脚本（PowerShell / Python）与 stdio MCP Server
├── config/                     # 默认配置模板（settings.example.json）
├── docs/                       # Liquid Glass 设计规范与 Token 说明
├── host/                       # WinForms + WebView2 宿主源码与运行库
├── tests/                      # 隐私安全门禁脚本
├── ui/
│   ├── shell/                  # 合并壳（顶栏分段、设置中心、design-tokens.css）
│   ├── quota/                  # 额度监控视图
│   └── proc/                   # 后台进程视图与规则表
├── Start-DesktopMonitor.ps1    # 编译与启动脚本
├── Enable-Autostart.ps1        # 开机自启配置脚本
├── 启动桌面监控仪.bat          # 双击启动入口
├── VERSION                     # 版本号唯一真源
└── README.md
```

## 许可证

本项目采用 [MIT 许可证](LICENSE) 开源。

/*
 * 进程 → 大家看得懂的名称。排在前面的规则优先。
 *   names    进程名（小写，不带 .exe）
 *   prefix   进程名以这些字样开头
 *   paths    程序所在目录包含这些字样
 *   scripts  脚本文件名包含这些字样（python / node 等）
 *   udd      WebView2 数据目录包含这些字样（只比对路径最后 3 级，开头没有反斜杠）
 *   what     它是什么（一句大白话）
 *   effect   关掉会怎样
 *   how      怎么处理（不写就用分类的默认说法）
 *   main     主程序的进程名：一个都不在运行，说明窗口已经关了、剩下的是残留进程
 *   kill     deny = 系统不允许直接结束；respawn = 结束后会被自动拉起来
 * 分组：sys 系统 · drv 驱动硬件 · sec 安全软件 · own 你的工具 · work 常用软件
 *       game 游戏 · bg 后台程序 · net 网络远程 · upd 更新检查 · misc 其他
 */
window.PM_RULES = [
  // —— 你自己的工具 ——
  { key: "quotamonitor", name: "余量监控仪", cat: "own", names: ["quotamonitor"], udd: ["quotamonitor\\"], what: "你自己做的额度监控悬浮栏。", effect: "悬浮栏会消失，重新打开就好。" },
  { key: "procmon", name: "后台监控仪", cat: "own", names: ["procmonitor"], udd: ["procmonitor\\"], what: "你自己做的后台进程监控窗口。", effect: "这个窗口会关掉。" },
  { key: "desktopmon", name: "桌面监控仪", cat: "own", names: ["desktopmonitor"], udd: ["desktopmonitor\\"], what: "就是你现在看的这个合并监控窗口。", effect: "这个窗口会关掉。" },
  { key: "zcode", name: "ZCode", cat: "own", names: ["zcode", "zcode-runtime-host"], paths: ["\\programs\\zcode\\"], what: "你正在用的 AI 助手 ZCode。", effect: "正在进行的对话会中断。" },

  // —— Windows ——
  { key: "explorer", name: "Windows 资源管理器", cat: "sys", names: ["explorer"], what: "桌面、任务栏和文件窗口都靠它。", effect: "桌面和任务栏会消失，几秒后系统会自动把它重新拉起来。" },
  { key: "winapp", name: "Windows 自带应用", cat: "sys", names: ["snippingtool", "printdialog", "phoneexperiencehost", "xboxpcappft", "calculatorapp", "calculator", "windowsterminal", "notepad", "mspaint", "gamebar", "gamebarftserver", "gamebarpresencewriter", "wmplayer", "searchapp", "lockapp"], what: "Windows 自带的小工具，比如截图工具、计算器、记事本、手机连接、游戏栏。", effect: "对应的小工具会关掉。" },
  { key: "defender", name: "Windows Defender 杀毒", cat: "sec", names: ["msmpeng", "nissrv", "mssense", "mpdefendercoreservice", "mpcmdrun"], what: "Windows 自带的杀毒软件 Defender。", effect: "电脑会失去杀毒保护。" },
  { key: "wsl", name: "WSL（Linux 子系统）", cat: "sys", names: ["wslservice", "wsl", "wslhost", "wslrelay"], what: "Windows 的 Linux 子系统，用来在 Windows 里跑 Linux 程序。", effect: "正在运行的 Linux 程序会中断。" },
  {
    key: "winsys", name: "Windows 系统组件", cat: "sys", what: "Windows 自己的系统进程。", effect: "结束后系统可能不稳定甚至蓝屏，不要动。",
    names: ["svchost", "dwm", "csrss", "smss", "wininit", "winlogon", "services", "lsass", "lsaiso", "registry", "secure system", "memory compression",
      "fontdrvhost", "sihost", "taskhostw", "taskhost", "dllhost", "runtimebroker", "startmenuexperiencehost", "shellexperiencehost", "shellhost",
      "searchhost", "searchindexer", "searchfilterhost", "searchprotocolhost", "textinputhost", "tabtip", "chsime", "ctfmon", "applicationframehost",
      "widgetboard", "widgets", "widgetservice", "crossdeviceservice", "crossdeviceresume", "dashost", "audiodg", "spoolsv", "wmiprvse", "wmiapsrv",
      "unsecapp", "aggregatorhost", "securityhealthsystray", "securityhealthservice", "securityhealthhost", "monotificationux",
      "pushnotificationslongrunningtask", "userooobebroker", "backgroundtaskhost", "smartscreen", "systemsettings", "shellinfrastructurehost",
      "rundll32", "wwahost", "sgrmbroker", "devicecensus", "gamingservices", "gamingservicesnet"]
  },

  // —— 驱动与硬件厂商 ——
  { key: "asus", name: "华硕奥创（Armoury Crate）", cat: "drv", paths: ["\\asus\\"], prefix: ["armoury", "aac3572", "aackingston", "extensioncardhal"],
    names: ["asus_framework", "rogliveservice", "lightingservice", "ascomsvc", "atkexcomsvc", "gamesdk", "noisecancelingengine", "acpowernotification"],
    what: "华硕主板配套的控制中心，管灯效、风扇和驱动更新。",
    effect: "灯效和奥创面板会失效；风扇按 BIOS 里的设定照常转，硬件不受影响。",
    how: "不想要它，在「设置 → 应用」里卸载 Armoury Crate 及其相关组件。" },
  { key: "nvidia", name: "NVIDIA 显卡驱动", cat: "drv", paths: ["\\nvidia corporation\\"], names: ["nvcontainer", "nvdisplay.container", "nvtmrep"], what: "NVIDIA 显卡的驱动程序。", effect: "屏幕可能黑一下，驱动随后会自动恢复。" },
  { key: "realtek", name: "Realtek 音频驱动", cat: "drv", names: ["rtkauduservice64", "rtkauduservice", "rtkngui64"], what: "Realtek 声卡的驱动。", effect: "可能没有声音，重新启动后恢复。" },
  { key: "intel", name: "Intel 驱动组件", cat: "drv", prefix: "intel_", names: ["jhi_service", "rstmwservice", "igccservice"], what: "Intel 芯片组的配套组件。" },
  { key: "logitech", name: "罗技 G HUB", cat: "drv", paths: ["\\lghub\\", "\\logitech\\"], names: ["lghub_updater", "logi_lamparray_service", "logioptionsagent"], what: "罗技鼠标、键盘的驱动和设置程序。", effect: "自定义的按键和灯光设置会失效。" },
  { key: "corsair", name: "海盗船 iCUE", cat: "drv", prefix: "icue", paths: ["\\corsair\\"], what: "海盗船外设的灯效驱动。", effect: "灯光效果恢复默认。" },
  { key: "samsung", name: "三星 Magician", cat: "drv", paths: ["\\samsung\\"], what: "三星固态硬盘的管理工具。", effect: "硬盘照常工作，只是管理功能用不了。" },
  { key: "dts", name: "DTS 音频", cat: "drv", names: ["dtsapo4service"], paths: ["\\dts\\"], what: "声卡的 DTS 音效组件。", effect: "音效会变回默认。" },
  { key: "madvr", name: "madVR 视频渲染器", cat: "drv", names: ["madhcctrl"], paths: ["\\madvr\\"], what: "播放器用的 madVR 视频渲染组件。", effect: "播放器会改用默认的渲染方式。" },

  // —— 安全软件 ——
  { key: "pcmanager", name: "腾讯电脑管家", cat: "sec", paths: ["\\tencent\\qqpcmgr\\"],
    names: ["qqpctray", "qqpcrtp", "qmbsrv", "17565", "qmlauncher", "minimainpagepro", "qmfilesearchproxy64", "qqpcnetflow"],
    what: "腾讯的杀毒和电脑清理工具。",
    effect: "电脑会失去这层杀毒保护，Defender 不会马上接手。",
    how: "保留。想换回 Windows 自带的 Defender，要在电脑管家里卸载它，不要直接结束进程。" },
  { key: "qmedr", name: "腾讯安全组件 QMEdr", cat: "sec", paths: ["\\qmedr\\"], names: ["qmmanager", "qmsense", "qmguard", "qmperfmon", "qmusbguard", "ahunt"], what: "腾讯的终端安全组件，可能随电脑管家或公司的管理软件一起装上。", effect: "对应的防护会失效，并且它通常会自动重启。" },
  { key: "qqprotect", name: "QQ 安全防护", cat: "sec", paths: ["\\common files\\tencent\\qqprotect\\"], names: ["qqprotect"], what: "QQ 和微信共用的保护组件。", effect: "QQ、微信登录时可能提示风险，并且它会自动重启。" },
  { key: "alibaba", name: "阿里保护服务 AlibabaProtect", cat: "sec", paths: ["\\alibabaprotect\\"], names: ["alibabaprotect"], what: "装阿里系软件（淘宝、千牛、钉钉等）时带进来的保护进程。", effect: "阿里系软件的防护功能失效；它不能单独卸载。" },
  { key: "mspcmanager", name: "微软电脑管家", cat: "sec", paths: ["\\microsoftpcmanager_"], names: ["mspcmanagerservice"], what: "微软出的电脑清理加速工具，和腾讯电脑管家功能重复。", effect: "它的清理、弹窗拦截等功能会停。", how: "保留。不需要它，可以在「设置 → 应用」里卸载。" },
  { key: "360", name: "360 安全软件", cat: "sec", paths: ["\\360\\"], names: ["360tray", "360safe", "360drvmgr", "360sd", "zhudongfangyu", "360tptmon"], what: "360 的安全软件。", effect: "电脑会失去这层防护。" },
  { key: "huorong", name: "火绒安全", cat: "sec", names: ["hipstray", "hipsdog", "usysdiag"], what: "火绒的杀毒软件。", effect: "电脑会失去杀毒保护。" },

  // —— 关不掉的后台进程（直接结束会被拒绝，或结束后又回来）——
  { key: "douyinguard", name: "抖音守护进程", cat: "bg", names: ["douyin_guard"], kill: "deny",
    what: "抖音桌面版的守护进程：抖音没开时它也常驻，负责把抖音重新拉起来。",
    effect: "结束它没有用：系统会拒绝，定时任务也会把它再拉起来。",
    how: "要先在「任务计划程序」里禁用 DouyinGuard 任务，再到抖音的设置里关掉开机启动。" },
  { key: "qqsvc", name: "QQ 浏览器后台服务", cat: "bg", names: ["qbupdateservice", "tsservice", "txqbservice"], kill: "deny",
    what: "QQ 浏览器装上的后台服务，负责更新和保活。",
    effect: "QQ 浏览器的自动更新会停，浏览器本身照常能用。",
    how: "它是用系统权限注册的服务，普通权限结束不了。要停用得在「服务」里操作（需要管理员权限），或者卸载 QQ 浏览器。" },
  { key: "wetypeupd", name: "微信输入法更新器", cat: "upd", names: ["wetype_update"], kill: "respawn",
    what: "微信输入法的更新检查程序。", effect: "过一会儿输入法会把它重新拉起来。",
    how: "结束它没有意义，它会被输入法自动拉起来。占用很小，可以不管。" },

  // —— 网络与远程 ——
  { key: "gameviewer", name: "网易 UU 远程", cat: "net", prefix: "gameviewer", paths: ["\\netease\\gameviewer\\"], udd: ["gameviewer\\"], what: "远程控制软件，用来从别的设备连到这台电脑。", effect: "正在进行的远程连接会断开。", how: "不需要远程时，从右下角托盘图标右键退出。" },
  { key: "awesun", name: "向日葵远程控制", cat: "net", names: ["awesun", "sunloginclient", "sunloginservice"], paths: ["\\oray\\"], what: "向日葵远程控制软件。", effect: "正在进行的远程连接会断开，别的设备也连不进这台电脑。", how: "不需要远程时，从右下角托盘图标右键退出。" },
  { key: "todesk", name: "ToDesk 远程控制", cat: "net", prefix: "todesk", what: "ToDesk 远程控制软件。", effect: "正在进行的远程连接会断开，别的设备也连不进这台电脑。", how: "不需要远程时，从右下角托盘图标右键退出。" },

  // —— 腾讯系常用软件 ——
  { key: "deskgo", name: "腾讯桌面整理", cat: "bg", paths: ["\\tencent\\deskgo\\"], names: ["desktopmgr64", "desktopservice64", "desktopaitaskcenter"], what: "管理你桌面上的图标和分区。", effect: "桌面恢复成系统默认的样子。", how: "保留。不想要它，在它的设置里关闭，或者直接卸载。" },
  { key: "weixin", name: "微信", cat: "work", names: ["weixin", "wechat", "wechatappex", "wechatocr", "wechatutility"], paths: ["\\tencent\\weixin\\", "\\tencent\\xwechat\\"], main: ["weixin", "wechat"], what: "微信，包含它的小程序、视频号等子进程。", effect: "微信会退出；没发出去的消息不会丢，重新打开后同步。" },
  { key: "wetype", name: "微信输入法", cat: "work", prefix: "wetype", paths: ["\\tencent\\wetype\\"], what: "微信输入法。", effect: "打字会切回系统默认的输入法。" },
  { key: "qq", name: "QQ", cat: "work", names: ["qq", "qqexternal", "qqsetcloak"], paths: ["\\tencent\\qq\\"], main: ["qq"], what: "QQ 聊天软件。", effect: "QQ 会退出。" },
  { key: "tim", name: "TIM", cat: "work", names: ["tim", "timexternal"], paths: ["\\tencent\\tim\\"], main: ["tim"], what: "腾讯 TIM，办公版的 QQ。", effect: "TIM 会退出。" },
  { key: "qqbrowser", name: "QQ 浏览器", cat: "work", names: ["qqbrowser"], paths: ["\\qq浏览器\\", "\\tencent\\qqbrowser\\"], main: ["qqbrowser"], what: "QQ 浏览器。", effect: "网页会关掉，没保存的内容会丢。" },
  { key: "qqmusic", name: "QQ音乐", cat: "work", names: ["qqmusic"], what: "QQ音乐。", effect: "音乐停止播放。" },
  { key: "wemeet", name: "腾讯会议", cat: "work", names: ["wemeetapp", "wemeet"], what: "腾讯会议。", effect: "正在进行的会议会断开。" },
  { key: "wegame", name: "WeGame 游戏平台", cat: "game", names: ["wegame", "wegame_env", "tcls_core", "tcls", "rail", "dnf_asura"], paths: ["\\wegame\\"], main: ["wegame"],
    what: "腾讯的游戏平台，用来下载和启动游戏。",
    effect: "平台会退出；通过它启动的游戏不受影响，下次打开会重新启动。",
    how: "从右下角托盘的 WeGame 图标右键退出最干净；直接结束进程有时会被拒绝。" },
  { key: "dnf", name: "地下城与勇士", cat: "game", names: ["dnf", "dnfchina"], main: ["dnf", "dnfchina"], what: "游戏《地下城与勇士》。", effect: "游戏会退出。" },

  // —— 浏览器 ——
  { key: "edge", name: "Microsoft Edge 浏览器", cat: "work", names: ["msedge"], main: ["msedge"], what: "Windows 自带的浏览器 Microsoft Edge。", effect: "网页会关掉，没保存的内容会丢。" },
  { key: "edgeupdate", name: "Edge 更新检查", cat: "upd", names: ["microsoftedgeupdate", "microsoftedgeupdatebroker"], paths: ["\\microsoft\\edgeupdate\\"], what: "Edge 浏览器的自动更新检查。", effect: "只是暂时不检查更新，之后会按计划再运行。", how: "保留。它占用很小，而且带来的是安全补丁。" },
  { key: "edgeassist", name: "Edge 游戏助手", cat: "work", paths: ["\\microsoft.edge.gameassist_"], what: "玩游戏时 Edge 自动带起来的侧边栏浏览器。", effect: "游戏里的侧边栏不可用。", how: "不想要它，可以在 Edge 的设置里搜「游戏助手」关掉。" },
  { key: "webviewsetup", name: "Edge WebView2 安装器", cat: "bg", paths: ["\\microsoft\\edgewebview\\"], what: "Edge WebView2（很多软件内嵌网页界面用的组件）的安装器。" },
  { key: "chrome", name: "Google Chrome 浏览器", cat: "work", names: ["chrome"], main: ["chrome"], what: "Google Chrome 浏览器。", effect: "网页会关掉，没保存的内容会丢。" },
  { key: "googleupdate", name: "Chrome 更新检查", cat: "upd", paths: ["\\google\\googleupdater\\", "\\google\\update\\"], names: ["googlecrashhandler", "googlecrashhandler64"], what: "Chrome 浏览器的自动更新检查。", effect: "只是暂时不检查更新，之后会按计划再运行。", how: "保留。它占用很小，而且带来的是安全补丁。" },
  { key: "googlepeh", name: "Chrome 体验助手", cat: "upd", names: ["platform_experience_helper"], paths: ["\\platformexperiencehelper\\"], what: "Chrome 的「体验助手」，用来推送提示和建议。", effect: "不会再收到 Chrome 的提示和建议。" },
  { key: "gemini", name: "Google Gemini", cat: "work", prefix: "gemini", paths: ["\\google\\gemini\\"], what: "Google Gemini 桌面应用。", effect: "应用会关掉。" },
  { key: "firefox", name: "Firefox 浏览器", cat: "work", names: ["firefox", "firefox updater"], paths: ["\\mozilla firefox\\"], main: ["firefox"], what: "Firefox 浏览器。", effect: "网页会关掉，没保存的内容会丢。" },

  // —— 办公与常用软件 ——
  { key: "obsidian", name: "Obsidian 笔记", cat: "work", names: ["obsidian"], what: "Obsidian 笔记软件。", effect: "笔记会关掉；内容是自动保存的，不会丢。" },
  { key: "antigravity", name: "Antigravity", cat: "work", names: ["antigravity", "language_server"], paths: ["\\antigravity\\"], what: "你安装的 Antigravity，一个带 AI 的编程编辑器。", effect: "工具会关掉。" },
  { key: "deepseek", name: "DeepSeek Harness", cat: "work", names: ["deepseek harness"], paths: ["\\deepseek harness\\"], what: "你安装的 DeepSeek Harness。" },
  { key: "grok", name: "Grok Bot", cat: "work", names: ["grok bot"], what: "你安装的 Grok Bot。" },
  { key: "codex", name: "Codex", cat: "work", names: ["codex", "codex-windows-sandbox-service"], paths: ["\\openai.codex_", "\\openai\\codex\\"], what: "OpenAI 的 AI 编程助手 Codex。", effect: "正在进行的任务会中断。" },
  { key: "workbuddy", name: "WorkBuddy", cat: "work", names: ["workbuddy", "workbuddy-cu"], paths: ["\\workbuddy\\", "\\.workbuddy\\"], what: "你安装的 WorkBuddy。" },
  { key: "vscode", name: "Visual Studio Code", cat: "work", names: ["code"], paths: ["\\microsoft vs code\\"], what: "VS Code 代码编辑器。", effect: "编辑器会关掉，没保存的文件会丢。" },
  { key: "jetbrains", name: "JetBrains 开发工具", cat: "work", paths: ["\\jetbrains\\"], what: "JetBrains 系列的开发工具（IDEA、PyCharm 等）。" },
  { key: "visualstudio", name: "Visual Studio", cat: "work", paths: ["\\microsoft visual studio\\"], what: "Visual Studio 开发工具。" },
  { key: "docker", name: "Docker Desktop", cat: "work", names: ["docker desktop", "com.docker.backend", "com.docker.build"], paths: ["\\docker\\"], main: ["docker desktop"], what: "Docker Desktop，用来在电脑上运行容器。", effect: "正在运行的容器会停。" },
  { key: "ollama", name: "Ollama", cat: "work", names: ["ollama", "ollama app"], what: "Ollama，在本机运行 AI 模型的工具。", effect: "已经加载好的模型会卸载，下次用要重新加载。" },
  { key: "everything", name: "Everything 文件搜索", cat: "work", names: ["everything"], what: "文件搜索工具，占用很低。", effect: "搜索不到文件了，重新打开就好。" },
  { key: "telegram", name: "Telegram", cat: "work", names: ["telegram"], main: ["telegram"], what: "Telegram 聊天软件。", effect: "Telegram 会退出。" },
  { key: "office", name: "Microsoft Office", cat: "work", names: ["winword", "excel", "powerpnt", "onenote", "msoutlook", "officeclicktorun"], paths: ["\\microsoft office\\", "\\clicktorun\\"], what: "Microsoft Office（Word、Excel、PPT 等）。", effect: "没保存的文档会丢。" },
  { key: "wps", name: "WPS Office", cat: "work", paths: ["\\kingsoft\\", "\\wps office\\"], names: ["wps", "wpscloudsvr", "wpsupdate", "ksomisc", "wpscenter"], what: "WPS Office 办公软件。", effect: "没保存的文档会丢。" },
  { key: "libreoffice", name: "LibreOffice", cat: "work", paths: ["\\libreoffice\\"], what: "LibreOffice 办公软件。" },
  { key: "onlyoffice", name: "ONLYOFFICE", cat: "work", paths: ["\\onlyoffice\\"], what: "ONLYOFFICE 办公软件。" },
  { key: "dingtalk", name: "钉钉", cat: "work", prefix: "dingtalk", paths: ["\\dingtalk\\"], what: "钉钉，办公聊天和会议软件。", effect: "钉钉会退出，正在进行的会议会断开。" },
  { key: "feishu", name: "飞书", cat: "work", paths: ["\\feishu\\", "\\lark\\"], what: "飞书，办公协作软件。", effect: "飞书会退出。" },
  { key: "baidu", name: "百度网盘", cat: "work", names: ["baidunetdisk", "yundetectservice", "baidunetdiskutility", "yunutilityservice"], paths: ["\\baidunetdisk\\"], what: "百度网盘和它的后台服务。", effect: "正在进行的上传或下载会停。" },
  { key: "xiaomi", name: "小米云服务", cat: "work", paths: ["\\mi\\xiaomi cloud\\"], what: "小米的电脑端云服务组件。", effect: "和小米设备之间的同步会停。" },
  { key: "douyin", name: "抖音", cat: "work", prefix: "douyin", paths: ["\\douyin\\"], main: ["douyin"], what: "抖音桌面版。", effect: "抖音会关掉。" },
  { key: "kuaishou", name: "快手", cat: "work", names: ["kuaishou", "kwai"], what: "快手。", effect: "快手会关掉。" },
  { key: "bilibili", name: "哔哩哔哩", cat: "work", names: ["bilibili"], what: "哔哩哔哩。", effect: "哔哩哔哩会关掉，视频停止播放。" },
  { key: "iqiyi", name: "爱奇艺", cat: "work", names: ["iqiyi", "qyclient"], what: "爱奇艺视频软件。", effect: "爱奇艺会关掉，视频停止播放。" },
  { key: "youku", name: "优酷", cat: "work", names: ["youku"], what: "优酷视频软件。", effect: "优酷会关掉，视频停止播放。" },
  { key: "xunlei", name: "迅雷", cat: "work", names: ["xunlei", "thunderplatform", "xlserviceplatform"], what: "迅雷下载软件。", effect: "正在进行的下载会停。" },
  { key: "douyu", name: "斗鱼", cat: "work", paths: ["\\douyu\\"], names: ["douyu", "dyupdate", "dyupdatem"], what: "斗鱼直播。", effect: "斗鱼会关掉，直播停止播放。" },
  { key: "wallpaper", name: "Wallpaper Engine 动态壁纸", cat: "work", names: ["wallpaperservice32", "wallpaper32", "wallpaper64"], what: "动态壁纸。", effect: "壁纸变回静态的。换成静态壁纸本身就能省一些显卡。" },
  { key: "steam", name: "Steam", cat: "game", names: ["steam", "steamwebhelper", "steamservice", "gameoverlayrenderer"], main: ["steam"], what: "Steam 游戏平台。", effect: "平台会退出，正在玩的游戏可能也会退出。" },

  // —— 其他后台 ——
  { key: "rpahub", name: "实在智能 RPA", cat: "bg", names: ["ii.rpa.servicehub"], paths: ["\\z-servicehub\\"], what: "实在智能的 RPA（自动点鼠标、填表的机器人）后台服务。", effect: "正在跑的自动化任务会停。", how: "不用 RPA 的话可以卸载。" },
  { key: "ldplayer", name: "雷电模拟器", cat: "game", paths: ["\\ldplayerbox\\", "\\ldplayer\\", "\\leidian\\"], main: ["dnplayer"],
    names: ["ldvboxheadless", "ldvboxsvc", "dnplayer", "dnmultiplayer", "ld9boxheadless", "ldconsole", "ldnews"],
    what: "安卓模拟器，在电脑上运行安卓应用和游戏。",
    effect: "模拟器里的应用会退出，游戏里没保存的进度可能丢失。",
    how: "从模拟器窗口右上角关闭。窗口关了它还在后台，就是没关干净。" },
  { key: "emulator", name: "安卓模拟器", cat: "game", names: ["nemuplayer", "nemuvboxheadless", "nemuvboxsvc", "memu", "memuheadless", "memuplayer"], main: ["nemuplayer", "memu", "memuplayer"], what: "安卓模拟器（MuMu 等）。", effect: "模拟器里的应用会退出，游戏里没保存的进度可能丢失。", how: "从模拟器窗口关闭。窗口关了它还在后台，就是没关干净。" }
];

// 定时任务 → 名称。k 是任务路径里包含的字样（小写）。分类：sys 系统 · upd 更新检查 · own 你的脚本 · drv 驱动 · bg 第三方
window.PM_TASK_RULES = [
  { k: "lprpreheat", name: "WorkBuddy 遗留任务", cat: "bg", tip: "WorkBuddy 留下的任务，软件本身不在运行时它也会按时启动。" },
  { k: "wincua", name: "WorkBuddy 插件任务", cat: "bg", tip: "WorkBuddy 的一个插件注册的任务。" },
  { k: "\\softlanding\\", name: "Windows 提示与推荐内容", cat: "sys", tip: "Windows 自带，用来投放系统的提示和建议。" },
  { k: "onessettings\\refreshcache", name: "Windows 云配置刷新", cat: "sys" },
  { k: "googleupdater", name: "Chrome 更新检查", cat: "upd" },
  { k: "platformexperiencehelper", name: "Chrome 体验助手", cat: "upd" },
  { k: "microsoftedgeupdate", name: "Edge 更新检查", cat: "upd" },
  { k: "aliproctectupdate", name: "阿里保护服务更新", cat: "bg" },
  { k: "douyinguard", name: "抖音守护进程保活", cat: "bg", tip: "按计划把抖音的守护进程拉起来。" },
  { k: "nvtmrep", name: "NVIDIA 遥测上报", cat: "drv" },
  { k: "nvdriverupdate", name: "NVIDIA 驱动更新检查", cat: "drv" },
  { k: "\\asus\\", name: "华硕更新检查", cat: "drv" }
];

// 开机启动项 → 名称。键是条目名或命令行里包含的字样（小写）。
window.PM_STARTUP_NAMES = [
  ["securityhealth", { name: "Windows 安全中心托盘", cat: "sys" }],
  ["ctfmon", { name: "Windows 输入法框架", cat: "sys" }],
  ["microsoftedgeautolaunch", { name: "Edge 浏览器后台预启动", cat: "work" }],
  ["googlupdater", { name: "Chrome 更新检查", cat: "bg" }],
  ["rtkauduservice", { name: "Realtek 音频驱动", cat: "drv" }],
  ["icue", { name: "海盗船 iCUE", cat: "drv" }],
  ["everything", { name: "Everything 文件搜索", cat: "work" }],
  ["awesun", { name: "向日葵远程控制", cat: "net" }],
  ["sunlogin", { name: "向日葵远程控制", cat: "net" }],
  ["gameviewer", { name: "网易 UU 远程", cat: "net" }],
  ["douyin", { name: "抖音", cat: "work" }],
  ["workbuddy", { name: "WorkBuddy", cat: "work" }],
  ["gemini", { name: "Google Gemini", cat: "work" }],
  ["ollama", { name: "Ollama", cat: "work" }],
  ["余量监控仪", { name: "余量监控仪", cat: "own" }],
  ["后台监控仪", { name: "后台监控仪", cat: "own" }]
];

/* 补全 closeEffect / how 并提供本机私有规则注册入口（names.local.js 可选加载）。 */
(function () {
  var EFFECT = {
    "intel": "多半只是少了配套的设置或辅助功能；具体影响取决于是哪个组件，不确定时不要结束。",
    "webviewsetup": "这一次安装或更新可能没完成，之后通常会再运行。",
    "deepseek": "窗口会关掉；正在进行的任务可能中断，没保存的内容可能丢失。",
    "grok": "窗口会关掉；正在进行的对话或任务可能中断。",
    "workbuddy": "窗口会关掉；正在进行的任务可能中断，没保存的内容可能丢失。",
    "jetbrains": "开发工具会关掉，没保存的文件可能丢失。",
    "visualstudio": "开发工具会关掉，没保存的文件可能丢失。",
    "libreoffice": "办公软件会关掉，没保存的文档会丢。",
    "onlyoffice": "办公软件会关掉，没保存的文档会丢。"
  };
  var HOW = {
    webviewsetup: "不用管。它装完或更新完会自己退出；如果长时间还在，先观察，不要急着结束。",
    "360": "保留，不要直接结束进程。确实要停用，请在它自己的界面里卸载或关闭。",
    "quotamonitor": "不用时在它自己的界面或托盘图标里退出；如果它在空耗，考虑调低它的检查频率，不要直接结束。",
    "procmon": "要关掉它，点这个窗口右上角的 ×。",
    "zcode": "不用时在 ZCode 里正常退出；正在对话时先等它结束。",
    "explorer": "不用管。桌面卡住时，可以在任务管理器里对它点「重新启动」。",
    "winapp": "不用时关掉对应的小工具窗口即可。",
    "defender": "保留，不要直接结束进程。确实要停用，请在它自己的界面里卸载或关闭。",
    "wsl": "不用 Linux 时，在终端运行 wsl --shutdown 可以关掉整个 Linux 子系统。",
    "winsys": "不用管，也不要结束。",
    "nvidia": "不用管。确实不需要它的附加功能时，到它自己的设置里关闭，或在「设置 → 应用」里卸载。",
    "realtek": "不用管。确实不需要它的附加功能时，到它自己的设置里关闭，或在「设置 → 应用」里卸载。",
    "intel": "不用管。确实不需要它的附加功能时，到它自己的设置里关闭，或在「设置 → 应用」里卸载。",
    "logitech": "不用管。确实不需要它的附加功能时，到它自己的设置里关闭，或在「设置 → 应用」里卸载。",
    "corsair": "不用管。确实不需要它的附加功能时，到它自己的设置里关闭，或在「设置 → 应用」里卸载。",
    "samsung": "不用管。确实不需要它的附加功能时，到它自己的设置里关闭，或在「设置 → 应用」里卸载。",
    "dts": "不用管。确实不需要它的附加功能时，到它自己的设置里关闭，或在「设置 → 应用」里卸载。",
    "madvr": "不用管。确实不需要它的附加功能时，到它自己的设置里关闭，或在「设置 → 应用」里卸载。",
    "qmedr": "保留，不要直接结束进程。确实要停用，请在它自己的界面里卸载或关闭。",
    "qqprotect": "保留，不要直接结束进程。确实要停用，请在它自己的界面里卸载或关闭。",
    "alibaba": "保留，不要直接结束进程。确实要停用，请在它自己的界面里卸载或关闭。",
    "huorong": "保留，不要直接结束进程。确实要停用，请在它自己的界面里卸载或关闭。",
    "weixin": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在任务管理器的「启动应用」里关掉。",
    "wetype": "想换回原来的输入法，用 Win + 空格切换；不想用它，在 Windows 的输入法设置里移除。",
    "qq": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在任务管理器的「启动应用」里关掉。",
    "tim": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在任务管理器的「启动应用」里关掉。",
    "qqbrowser": "不用时关掉浏览器窗口；如果还有后台进程，在浏览器设置里关掉「关闭后继续运行后台应用」之类的选项。",
    "qqmusic": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在它的设置里关闭。",
    "wemeet": "会议结束后从窗口或托盘图标退出；不想开机自启，可在它的设置里关闭。",
    "dnf": "玩完后从游戏里正常退出。",
    "chrome": "不用时关掉浏览器窗口；如果还有后台进程，在浏览器设置里关掉「关闭后继续运行后台应用」之类的选项。",
    "edge": "不用时关掉浏览器窗口；如果还有后台进程，在浏览器设置里关掉「关闭后继续运行后台应用」之类的选项。",
    "firefox": "不用时关掉浏览器窗口；如果还有后台进程，在浏览器设置里关掉「关闭后继续运行后台应用」之类的选项。",
    "googlepeh": "不用管。它只是定时检查更新，占用很小。",
    "gemini": "不用时关掉它的窗口；如果关了窗口它还在后台，从右下角托盘图标退出。",
    "obsidian": "不用时关掉它的窗口；如果关了窗口它还在后台，从右下角托盘图标退出。",
    "antigravity": "不用时关掉它的窗口；如果关了窗口它还在后台，从右下角托盘图标退出。",
    "deepseek": "不用时关掉它的窗口；如果关了窗口它还在后台，从右下角托盘图标退出。",
    "grok": "不用时关掉它的窗口；如果关了窗口它还在后台，从右下角托盘图标退出。",
    "codex": "不用时关掉它的窗口；如果关了窗口它还在后台，从右下角托盘图标退出。",
    "workbuddy": "不用时关掉它的窗口；如果关了窗口它还在后台，从右下角托盘图标退出。",
    "vscode": "不用时关掉编辑器窗口，关之前先保存文件。",
    "jetbrains": "不用时关掉开发工具窗口，关之前先保存文件。",
    "visualstudio": "不用时关掉开发工具窗口，关之前先保存文件。",
    "docker": "不用容器时，从右下角托盘的 Docker 图标退出；不想开机自启，在 Docker 设置里关闭。",
    "ollama": "不用模型时，从右下角托盘的 Ollama 图标退出。",
    "everything": "占用很低，可以不管。不想开机自启，在它的设置里关闭。",
    "telegram": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在任务管理器的「启动应用」里关掉。",
    "office": "不用时关掉它的窗口，关之前先保存文档。",
    "wps": "不用时关掉它的窗口，关之前先保存文档。",
    "libreoffice": "不用时关掉它的窗口，关之前先保存文档。",
    "onlyoffice": "不用时关掉它的窗口，关之前先保存文档。",
    "dingtalk": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在任务管理器的「启动应用」里关掉。",
    "feishu": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在任务管理器的「启动应用」里关掉。",
    "baidu": "确认没有正在上传或下载后，从右下角托盘图标退出；不想开机自启，在它的设置里关闭。",
    "xiaomi": "不用小米设备同步的话，可以从它的窗口或托盘图标退出；不想开机自启，在它的设置里关闭。",
    "douyin": "不用时关掉它的窗口；如果关了窗口它还在后台，从右下角托盘图标退出。",
    "kuaishou": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在它的设置里关闭。",
    "bilibili": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在它的设置里关闭。",
    "iqiyi": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在它的设置里关闭。",
    "youku": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在它的设置里关闭。",
    "douyu": "不用时从它的窗口或右下角托盘图标退出；不想开机自启，可在它的设置里关闭。",
    "xunlei": "确认没有正在下载后，从它的窗口或右下角托盘图标退出。",
    "wallpaper": "不想要动态壁纸，在 Wallpaper Engine 里退出或暂停；不想开机自启，在它的设置里关闭。",
    "steam": "不玩游戏时，从 Steam 菜单选「退出」；不想开机自启，在 Steam 设置里关闭。"
  };
  function normalizeRule(r) {
    if (!r || typeof r !== "object") return r;
    if (!r.closeEffect && !r.effect && EFFECT[r.key]) r.effect = EFFECT[r.key];
    if (!r.closeEffect && r.effect) r.closeEffect = r.effect;
    if (!r.how && HOW[r.key]) r.how = HOW[r.key];
    return r;
  }
  var rules = window.PM_RULES || [];
  for (var i = 0; i < rules.length; i++) normalizeRule(rules[i]);

  window.PM_REGISTER_LOCAL = function (ext) {
    if (!ext || typeof ext !== "object") return;
    if (Array.isArray(ext.rules) && ext.rules.length) {
      var extraRules = ext.rules.map(normalizeRule);
      window.PM_RULES = extraRules.concat(window.PM_RULES || []);
    }
    if (Array.isArray(ext.taskRules) && ext.taskRules.length) {
      window.PM_TASK_RULES = ext.taskRules.concat(window.PM_TASK_RULES || []);
    }
    if (Array.isArray(ext.startupNames) && ext.startupNames.length) {
      window.PM_STARTUP_NAMES = ext.startupNames.concat(window.PM_STARTUP_NAMES || []);
    }
  };
})();

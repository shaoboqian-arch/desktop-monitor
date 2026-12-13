// 用浏览器直接打开 index.html 时显示的合成示例数据，只为预览外观。
// 列：[pid, 进程名, 父进程, 启动时间, 目录, 描述, 附加信息, 占用几个核, 内存 MB, 有没有窗口, 累计 CPU 秒]
(() => {
  const now = Math.floor(Date.now() / 1000);
  const D = 86400;
  const P = [
    [900, "svchost", 0, now - 12 * D, "Windows\\System32", "", "", 0.16, 3820, 0, 0],
    [901, "dwm", 0, now - 12 * D, "Windows\\System32", "", "", 0.04, 196, 0, 0],
    [1001, "asus_framework", 0, now - 12 * D, "Program Files (x86)\\ASUS\\ArmouryDevice", "ASUS NodeJS Web Framework", "", 0.01, 1180, 0, 1240],
    [1002, "nvcontainer", 0, now - 12 * D, "Program Files\\NVIDIA Corporation\\NvContainer", "", "", 0.01, 340, 0, 980],
    [2001, "msedge", 0, now - 3 * D, "Program Files (x86)\\Microsoft\\Edge\\Application", "Microsoft Edge", "", 0.24, 1240, 1, 31200],
    [2002, "msedgewebview2", 2001, now - 3 * D, "Microsoft\\EdgeWebView\\Application\\132.0.0.0", "", "DesktopMonitor\\EBWebView", 0.08, 185, 0, 4820],
    [3001, "Code", 0, now - 1800, "AppData\\Local\\Programs\\Microsoft VS Code", "Visual Studio Code", "", 0.72, 960, 1, 285],
    [3002, "node", 3001, now - 1740, "Program Files\\nodejs", "Node.js JavaScript Runtime", "worker.mjs", 0.03, 76, 0, 12],
    [4001, "DesktopMonitor", 0, now - 600, "DesktopMonitor\\bin", "桌面监控仪", "", 0.02, 112, 1, 18],
    [5001, "Weixin", 0, now - 2400, "Program Files\\Tencent\\Weixin", "Weixin", "", 0.05, 510, 1, 64],
    [6001, "docker", 0, now - 5 * D, "Program Files\\Docker\\Docker", "Docker Desktop", "", 0.12, 840, 0, 14200],
    [7001, "Everything", 0, now - 12 * D, "Program Files\\Everything", "Everything", "", 0.01, 58, 0, 420]
  ];
  window.PM_PREVIEW = [
    { type: "meta", rows: P.map((p) => [p[0], p[1], p[2], p[3], p[4], p[5], p[6]]) },
    { type: "stat", now, procs: 264, rows: P.map((p) => [p[0], p[7], p[8], p[9], p[10]]), cpu: 34.8, cpuOther: 1.4, memTotal: 32768, memFree: 16240, uptimeH: 288 },
    {
      type: "tasks", ok: true, rows: [
        ["\\SoftLanding\\S-1-5-21-0000000000\\SoftLandingDeferralTask-{00000000}", 2, 36],
        ["\\Microsoft\\Windows\\Flighting\\OneSettings\\RefreshCache", 2, 28],
        ["\\MicrosoftEdgeUpdateTaskMachineUA", 1, 24],
        ["\\GoogleSystem\\GoogleUpdater\\GoogleUpdaterTaskSystem", 1, 20],
        ["\\Microsoft\\Windows\\UpdateOrchestrator\\Schedule Work", 0, 12]
      ]
    },
    {
      type: "startup", rows: [
        ["Everything", "\"C:\\Program Files\\Everything\\Everything.exe\" -startup", "machine", 1],
        ["MicrosoftEdgeAutoLaunch", "\"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe\" --no-startup-window", "user", 1],
        ["Docker Desktop", "\"C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe\" -Autostart", "user", 0],
        ["桌面监控仪", "C:\\Users\\demo\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup\\桌面监控仪.lnk", "folder", 1]
      ]
    }
  ];
})();

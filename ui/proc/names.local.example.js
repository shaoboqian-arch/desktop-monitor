/*
 * 可选：本机自定义进程 / 定时任务 / 开机自启规则模板。
 * 复制本文件为 names.local.js 后修改（该文件已在 .gitignore 中排除，不会被提交）。
 */
if (typeof window.PM_REGISTER_LOCAL === "function") {
  window.PM_REGISTER_LOCAL({
    rules: [
      // {
      //   key: "my-local-service",
      //   name: "本地开发服务",
      //   cat: "own",
      //   scripts: ["my_local_worker"],
      //   what: "本机运行的自定义后台脚本。",
      //   effect: "依赖该脚本的任务会停止。",
      //   how: "不用时从对应终端或系统托盘退出。"
      // }
    ],
    taskRules: [
      // { k: "my-daily-backup", name: "本地每日备份", cat: "own", tip: "本机定时备份任务。" }
    ],
    startupNames: [
      // ["my-local-app", { name: "我的本地工具", cat: "own" }]
    ]
  });
}

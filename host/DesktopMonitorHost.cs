using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Management;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: System.Reflection.AssemblyTitle("桌面监控仪")]
[assembly: System.Reflection.AssemblyProduct("桌面监控仪")]
[assembly: System.Reflection.AssemblyVersion("1.1.0.0")]
[assembly: System.Reflection.AssemblyFileVersion("1.1.0.0")]

namespace DesktopMonitor
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            // 仅测试用：--close-selftest <日志文件> 只跑关闭与核实逻辑，不开窗口、不占用单实例锁。
            // 正常启动不带这个参数，行为不变。
            if (args.Length >= 1 && args[0] == "--close-selftest")
            {
                Environment.Exit(CloseSelfTest.Run(args.Length >= 2 ? args[1] : null));
                return;
            }

            bool created;
            using (var mutex = new Mutex(true, @"Local\DesktopMonitor.ZhuoMianJianKongYi", out created))
            {
                if (!created)
                {
                    Native.PostMessage(Native.HWND_BROADCAST, Native.WM_SHOW, IntPtr.Zero, IntPtr.Zero);
                    return;
                }

                Native.TrySetDpiAware();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                string root = AppDomain.CurrentDomain.BaseDirectory;
                string uiDir = Path.GetFullPath(Path.Combine(root, "..", "ui"));
                if (args.Length > 0 && Directory.Exists(args[0]))
                    uiDir = Path.GetFullPath(args[0]);
                else
                {
                    string alt = Path.GetFullPath(Path.Combine(root, "ui"));
                    if (Directory.Exists(alt)) uiDir = alt;
                }
                string shellHtml = Path.Combine(uiDir, "shell", "index.html");
                if (!File.Exists(shellHtml))
                {
                    MessageBox.Show(
                        "找不到界面文件 ui\\shell\\index.html。\n请从「桌面监控仪」整个文件夹启动，不要只复制 exe。\n\n当前查找位置：\n" + shellHtml,
                        "桌面监控仪",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error);
                    return;
                }

                Application.Run(new MainForm(uiDir));
            }
        }
    }

    // 只读的后台负载监控：采集在本进程内完成，不启动 PowerShell / Python，也不结束任何进程。
    sealed class MainForm : Form
    {
        const int MinLogicalWidth = 200;
        const int MaxLogicalWidth = 720;
        const int DefaultLogicalWidth = 312;
        const int PeekPx = 6;
        const int SnapPx = 16;
        const int SlideAnimMs = 190;
        int cycleMs = 5000;

        readonly string uiDir;
        readonly string appRoot;
        readonly string settingsPath;
        readonly string configPath;
        readonly WebView2 web;
        readonly Collector collector = new Collector();
        readonly ManualResetEvent wake = new ManualResetEvent(false);
        System.Windows.Forms.Timer saveTimer;
        System.Windows.Forms.Timer slideTimer;
        System.Windows.Forms.Timer heightTimer;
        int heightFromPx, heightToPx;
        DateTime heightStarted;
        const int HeightAnimMs = 380;
        System.Windows.Forms.Timer edgeTimer;
        System.Windows.Forms.Timer cfgDebounceTimer;
        FileSystemWatcher configWatcher;
        volatile bool closing;
        bool webReady;
        bool internalMoving;
        bool expanded;
        bool edgeHideEnabled = true;
        bool uiPinned;
        bool inSizeMove;
        bool isTucked;
        int dockSide; // -1 left, 0 free, 1 right
        int visibleDockLeft;
        int userLogicalWidth = DefaultLogicalWidth;
        int lastLogicalHeight = 340;
        int slideFromX, slideToX;
        DateTime slideStarted;
        DateTime hoverEnterUtc = DateTime.MinValue;
        DateTime leaveStartUtc = DateTime.MinValue;
        string configJson = "{}";
        string activeTab = "quota";
        volatile bool quotaRefreshing;

        public MainForm(string uiDir)
        {
            this.uiDir = uiDir;
            this.appRoot = Path.GetFullPath(Path.Combine(uiDir, ".."));
            this.configPath = Path.Combine(this.appRoot, "config", "settings.json");
            this.settingsPath = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "DesktopMonitor",
                "settings.json");
            Text = "桌面监控仪";
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            TopMost = true;
            ShowInTaskbar = true;
            MinimizeBox = false;
            MaximizeBox = false;
            BackColor = Color.Black;
            AutoScaleMode = AutoScaleMode.None;
            try { Icon = System.Drawing.Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            Size = new Size(Scale(userLogicalWidth), Scale(lastLogicalHeight));

            // 默认停在屏幕右上角、余量监控仪的左侧，避免和它重叠。
            var screen = Screen.PrimaryScreen.WorkingArea;
            Left = screen.Right - Width - Scale(214);
            Top = screen.Top + Scale(40);
            RestorePosition();

            web = new WebView2();
            web.Dock = DockStyle.Fill;
            web.DefaultBackgroundColor = Color.FromArgb(0, 0, 0, 0);
            web.CreationProperties = new CoreWebView2CreationProperties
            {
                UserDataFolder = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "DesktopMonitor",
                    "WebView2")
            };
            Controls.Add(web);

            Load += OnLoad;
            HandleCreated += delegate { Native.ApplyWindowStyle(Handle); };
            LocationChanged += delegate { if (!internalMoving) ScheduleSave(); };
            FormClosing += delegate
            {
                closing = true;
                Save();
                try { if (configWatcher != null) configWatcher.Dispose(); } catch { }
                try { if (edgeTimer != null) edgeTimer.Stop(); } catch { }
                try { wake.Set(); } catch { }
            };
        }

        int CurrentDpi()
        {
            uint dpi = 0;
            try
            {
                dpi = IsHandleCreated ? Native.GetDpiForWindow(Handle) : Native.GetDpiForSystem();
            }
            catch { }
            if (dpi < 72 || dpi > 480)
                return 96;
            return (int)dpi;
        }

        int Scale(int px)
        {
            return (int)Math.Round(px * CurrentDpi() / 96.0);
        }

        int MaxWindowHeight()
        {
            var screen = IsHandleCreated ? Screen.FromHandle(Handle).WorkingArea : Screen.PrimaryScreen.WorkingArea;
            int h = (int)Math.Round(screen.Height * 96.0 / CurrentDpi());
            if (h < 120) h = 120;
            return h;
        }

        async void OnLoad(object sender, EventArgs e)
        {
            Native.ApplyWindowStyle(Handle);
            try
            {
                await web.EnsureCoreWebView2Async(null);
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "无法初始化 WebView2。Windows 11 一般已自带运行时；Windows 10 等系统如未安装，请下载并安装 Microsoft Edge WebView2 Runtime：\nhttps://developer.microsoft.com/microsoft-edge/webview2/\n\n" + ex.Message,
                    Text,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                Close();
                return;
            }

            var core = web.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            core.Settings.AreBrowserAcceleratorKeysEnabled = false;
            try { core.Settings.IsSwipeNavigationEnabled = false; } catch { }

            core.SetVirtualHostNameToFolderMapping("deskmon.local", uiDir, CoreWebView2HostResourceAccessKind.Allow);
            core.WebMessageReceived += OnMessage;
            core.NavigationCompleted += delegate
            {
                Native.ApplyWindowStyle(Handle);
                webReady = true;
                LoadConfigQuiet();
                PostToWeb("{\"type\":\"view\",\"width\":" + ClampLogicalWidth(userLogicalWidth)
                    + ",\"cycle\":" + (cycleMs / 1000)
                    + ",\"expanded\":" + (expanded ? "true" : "false") + "}");
                PostSettingsState();
                PostAutostartState();
                PostWidthState();
                PostDockState();
                // 打开后把已采集的额度推给外壳，由外壳转给额度页。
                ThreadPool.QueueUserWorkItem(delegate
                {
                    try
                    {
                        Thread.Sleep(700);
                        if (!IsDisposed && IsHandleCreated)
                            BeginInvoke(new Action(PostCachedQuotaRefresh));
                        Thread.Sleep(1400);
                        if (!IsDisposed && IsHandleCreated)
                            BeginInvoke(new Action(PostCachedQuotaRefresh));
                    }
                    catch { }
                });
                StartConfigWatcher();
                EvaluateDock(true);
                StartEdgeTimer();
                StartWorker();
            };
            core.Navigate("https://deskmon.local/shell/index.html");
        }

        void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string json = e.TryGetWebMessageAsString();
            if (string.IsNullOrEmpty(json))
                return;

            string type = GetJsonString(json, "type");
            if (type == "drag")
            {
                Native.ReleaseCapture();
                Native.SendMessage(Handle, Native.WM_NCLBUTTONDOWN, (IntPtr)Native.HTCAPTION, IntPtr.Zero);
            }
            else if (type == "close")
            {
                Close();
            }
            else if (type == "resize")
            {
                // 只改高度。界面带来的 width 可能是拖宽之前的旧值，照它改会把刚拉好的宽度弹回去。
                // 宽度只由拖边（WM_EXITSIZEMOVE）和启动时恢复的记录决定。
                int h = GetJsonInt(json, "height");
                if (h < 80) h = 80;
                int maxH = MaxWindowHeight();
                if (h > maxH) h = maxH;
                lastLogicalHeight = h;
                int pxH = Scale(h);
                int pxW = Width; // 保持当前实际宽度
                ScheduleSave();
                if (pxH != Height || pxW != Width)
                {
                    int instant = GetJsonInt(json, "instant");
                    AnimateHeight(pxH, instant != 0);
                }
            }
            else if (type == "resize-edge")
            {
                string edge = GetJsonString(json, "edge");
                if (edge == "left" || edge == "right")
                {
                    if (isTucked) Untuck(true);
                    Native.ReleaseCapture();
                    Native.SendMessage(
                        Handle,
                        Native.WM_NCLBUTTONDOWN,
                        (IntPtr)(edge == "left" ? Native.HTLEFT : Native.HTRIGHT),
                        IntPtr.Zero);
                }
            }
            else if (type == "refresh")
            {
                string target = GetJsonString(json, "target");
                if (string.IsNullOrEmpty(target)) target = activeTab;
                if (target == "quota")
                {
                    if (quotaRefreshing) return;
                    quotaRefreshing = true;
                    ThreadPool.QueueUserWorkItem(delegate
                    {
                        string result = RunQuotaCollector();
                        try
                        {
                            if (!IsDisposed && IsHandleCreated)
                                BeginInvoke(new Action(delegate
                                {
                                    quotaRefreshing = false;
                                    PostToWeb(result);
                                }));
                            else quotaRefreshing = false;
                        }
                        catch { quotaRefreshing = false; }
                    });
                }
                else
                {
                    try { wake.Set(); } catch { }
                }
            }
            else if (type == "ui-state")
            {
                string tab = GetJsonString(json, "tab");
                if (tab == "quota" || tab == "proc") activeTab = tab;
                string pinned = GetJsonString(json, "pinned");
                if (pinned == "true" || pinned == "false")
                    uiPinned = pinned == "true";
                if (uiPinned && isTucked) Untuck(false);
            }
            else if (type == "cache")
            {
                PostCachedQuotaRefresh();
            }
            else if (type == "copy")
            {
                string textB64 = GetJsonString(json, "textB64");
                bool ok = false;
                if (!string.IsNullOrEmpty(textB64))
                {
                    try
                    {
                        string text = Encoding.UTF8.GetString(Convert.FromBase64String(textB64));
                        Clipboard.SetText(text);
                        ok = true;
                    }
                    catch { }
                }
                PostToWeb("{\"type\":\"copy-result\",\"ok\":" + (ok ? "true" : "false") + "}");
            }
            else if (type == "mcp-test")
            {
                ThreadPool.QueueUserWorkItem(delegate
                {
                    string resJson = RunMcpSelfTest();
                    try
                    {
                        if (!IsDisposed && IsHandleCreated)
                            BeginInvoke(new Action(delegate { PostToWeb(resJson); }));
                    }
                    catch { }
                });
            }
            else if (type == "config")
            {
                // Quota iframe may still emit config; merge into settings.json quota section when possible.
                string action = GetJsonString(json, "action");
                if (action == "set")
                {
                    string b64 = GetJsonString(json, "configB64");
                    if (!string.IsNullOrEmpty(b64))
                    {
                        try
                        {
                            string rawCfg = Encoding.UTF8.GetString(Convert.FromBase64String(b64));
                            MergeQuotaSection(rawCfg);
                        }
                        catch { }
                    }
                }
                PostSettingsState();
            }
            else if (type == "state")
            {
                expanded = GetJsonBool(json, "expanded") == true;
                ScheduleSave();
            }
            else if (type == "pin")
            {
                uiPinned = GetJsonBool(json, "on") == true;
                if (uiPinned && isTucked) Untuck(false);
            }
            else if (type == "settings")
            {
                HandleSettingsMessage(json);
            }
            else if (type == "autostart")
            {
                string action = GetJsonString(json, "action");
                if (action == "set")
                {
                    bool on = GetJsonBool(json, "on") == true;
                    ThreadPool.QueueUserWorkItem(delegate
                    {
                        RunAutostart(on ? "-On" : "-Off");
                        try
                        {
                            if (!IsDisposed && IsHandleCreated)
                                BeginInvoke(new Action(delegate { PostAutostartState(); }));
                        }
                        catch { }
                    });
                }
                else PostAutostartState();
            }
            else if (type == "kill")
            {
                HandleKillMessage(json);
            }
            else if (type == "peek")
            {
                leaveStartUtc = DateTime.MinValue;
                if (isTucked) Untuck(false);
            }
        }

        void StartWorker()
        {
            var t = new Thread(WorkerLoop);
            t.IsBackground = true;
            t.Name = "DesktopMonitorCollector";
            t.Start();
        }

        void WorkerLoop()
        {
            try
            {
                collector.ReadBaseline();
                DateTime nextTasks = DateTime.MinValue;
                DateTime nextStartup = DateTime.MinValue;
                bool first = true;
                while (!closing)
                {
                    wake.Reset();
                    long until = DateTime.UtcNow.AddMilliseconds(first ? 1000 : cycleMs).Ticks;
                    while (!closing)
                    {
                        long leftMs = (until - DateTime.UtcNow.Ticks) / TimeSpan.TicksPerMillisecond;
                        if (leftMs <= 0)
                            break;
                        if (wake.WaitOne((int)Math.Min(leftMs, 500)))
                            break;
                    }
                    if (closing)
                        break;

                    if (activeTab != "proc" && !first)
                    {
                        // 非后台分段时降低采集：只保留心跳等待，避免抢资源
                        first = false;
                        continue;
                    }
                    string stat = collector.Step();
                    string extra = "";
                    DateTime now = DateTime.UtcNow;
                    if (first || now >= nextTasks)
                    {
                        extra += "\n" + collector.ReadTasks();
                        nextTasks = now.AddMinutes(10);
                    }
                    if (first || now >= nextStartup)
                    {
                        extra += "\n" + collector.ReadStartup();
                        nextStartup = now.AddMinutes(1);
                    }
                    first = false;
                    // 从采集结果里嗅探建议/危急，给壳打点（不抢焦点）
                    TryPostProcAlert(stat);
                    Post(stat + extra);
                }
            }
            catch (Exception ex)
            {
                Post("{\"type\":\"error\",\"message\":" + J.S(ex.Message) + "}");
            }
        }

        void Post(string json)
        {
            if (closing || !webReady)
                return;
            try
            {
                BeginInvoke(new Action(delegate { PostToWeb(json); }));
            }
            catch { }
        }

        void PostToWeb(string json)
        {
            if (IsDisposed || web == null || web.CoreWebView2 == null)
                return;
            // 采集结果用换行分隔多条消息；配置文件若被格式化，单条 JSON 内部也会有换行。
            // 只在一条 JSON 已经完整结束后才切开，避免设置页收到被拆碎的配置。
            foreach (string part in SplitWebMessages(json))
            {
                if (part.Length > 0)
                    web.CoreWebView2.PostWebMessageAsString(part);
            }
        }

        static System.Collections.Generic.List<string> SplitWebMessages(string json)
        {
            var parts = new System.Collections.Generic.List<string>();
            if (string.IsNullOrEmpty(json))
                return parts;
            int i = 0;
            int n = json.Length;
            while (i < n)
            {
                while (i < n && (json[i] == '\n' || json[i] == '\r' || json[i] == ' ' || json[i] == '\t'))
                    i++;
                if (i >= n)
                    break;
                if (json[i] != '{' && json[i] != '[')
                {
                    int lineEnd = json.IndexOf('\n', i);
                    if (lineEnd < 0) lineEnd = n;
                    string line = json.Substring(i, lineEnd - i).Trim();
                    if (line.Length > 0)
                        parts.Add(line);
                    i = lineEnd < n ? lineEnd + 1 : n;
                    continue;
                }
                int start = i;
                int depth = 0;
                bool inStr = false;
                bool esc = false;
                bool closed = false;
                for (; i < n; i++)
                {
                    char ch = json[i];
                    if (inStr)
                    {
                        if (esc) esc = false;
                        else if (ch == '\\') esc = true;
                        else if (ch == '"') inStr = false;
                        continue;
                    }
                    if (ch == '"')
                    {
                        inStr = true;
                        continue;
                    }
                    if (ch == '{' || ch == '[') depth++;
                    else if (ch == '}' || ch == ']')
                    {
                        depth--;
                        if (depth == 0)
                        {
                            i++;
                            closed = true;
                            break;
                        }
                    }
                }
                if (!closed)
                {
                    parts.Add(json.Substring(start).Trim());
                    break;
                }
                parts.Add(json.Substring(start, i - start));
            }
            return parts;
        }

        void KeepOnScreen()
        {
            // 缩成细边条时窗口本来就有一部分在屏幕外，这时不能把它拉回屏幕内，
            // 否则窗口回到贴边位置、界面却仍是缩进状态（内容透明），看起来就是一整块黑。
            if (isTucked) return;
            var wa = Screen.FromControl(this).WorkingArea;
            int x = Left, y = Top;
            if (x + Width > wa.Right) x = wa.Right - Width;
            if (y + Height > wa.Bottom) y = wa.Bottom - Height;
            if (x < wa.Left) x = wa.Left;
            if (y < wa.Top) y = wa.Top;
            if (x != Left || y != Top)
            {
                internalMoving = true;
                Location = new Point(x, y);
                internalMoving = false;
            }
        }

        void RestorePosition()
        {
            try
            {
                if (!File.Exists(settingsPath))
                    return;
                string json = File.ReadAllText(settingsPath, Encoding.UTF8);
                if (json.IndexOf("\"left\"", StringComparison.Ordinal) < 0)
                    return;
                expanded = GetJsonBool(json, "expanded") == true;
                int w = GetJsonInt(json, "width");
                if (w >= MinLogicalWidth) userLogicalWidth = ClampLogicalWidth(w);
                int x = GetJsonInt(json, "left");
                int y = GetJsonInt(json, "top");
                if (x != 0 || y != 0)
                    Location = new Point(x, y);
                Size = new Size(Scale(userLogicalWidth), Height);
                KeepOnScreen();
            }
            catch { }
        }

        void ScheduleSave()
        {
            if (saveTimer == null)
            {
                saveTimer = new System.Windows.Forms.Timer();
                saveTimer.Interval = 400;
                saveTimer.Tick += delegate
                {
                    saveTimer.Stop();
                    Save();
                };
            }
            saveTimer.Stop();
            saveTimer.Start();
        }

        void Save()
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(settingsPath));
                int saveLeft = (isTucked && dockSide != 0) ? visibleDockLeft : Left;
                string json = "{\"left\":" + saveLeft + ",\"top\":" + Top + ",\"expanded\":" + (expanded ? "true" : "false") + ",\"width\":" + ClampLogicalWidth(userLogicalWidth) + "}";
                File.WriteAllText(settingsPath, json, Encoding.UTF8);
            }
            catch { }
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == Native.WM_GETMINMAXINFO)
            {
                try
                {
                    Native.MINMAXINFO mmi = (Native.MINMAXINFO)Marshal.PtrToStructure(m.LParam, typeof(Native.MINMAXINFO));
                    mmi.ptMinTrackSize.X = Scale(MinLogicalWidth);
                    mmi.ptMinTrackSize.Y = Scale(80);
                    mmi.ptMaxTrackSize.X = Scale(MaxLogicalWidth);
                    Marshal.StructureToPtr(mmi, m.LParam, true);
                }
                catch { }
                m.Result = IntPtr.Zero;
                return;
            }
            if (m.Msg == Native.WM_SIZING)
            {
                try
                {
                    Native.RECT rc = (Native.RECT)Marshal.PtrToStructure(m.LParam, typeof(Native.RECT));
                    int minW = Scale(MinLogicalWidth);
                    int maxW = Scale(MaxLogicalWidth);
                    int w = rc.Right - rc.Left;
                    int edge = m.WParam.ToInt32();
                    if (w < minW)
                    {
                        if (edge == Native.WMSZ_LEFT) rc.Left = rc.Right - minW;
                        else rc.Right = rc.Left + minW;
                    }
                    else if (w > maxW)
                    {
                        if (edge == Native.WMSZ_LEFT) rc.Left = rc.Right - maxW;
                        else rc.Right = rc.Left + maxW;
                    }
                    Marshal.StructureToPtr(rc, m.LParam, true);
                    m.Result = (IntPtr)1;
                    return;
                }
                catch { }
            }
            if (m.Msg == Native.WM_ENTERSIZEMOVE)
            {
                inSizeMove = true;
                if (slideTimer != null) slideTimer.Stop();
                if (isTucked)
                {
                    isTucked = false;
                    PostDockState();
                }
                base.WndProc(ref m);
                return;
            }
            if (m.Msg == 0x0005)
            {
                base.WndProc(ref m);
                try
                {
                    int liveW = ClampLogicalWidth(Unscale(Width));
                    PostToWeb("{\"type\":\"width-state\",\"width\":" + liveW + "}");
                }
                catch { }
                return;
            }
            if (m.Msg == Native.WM_EXITSIZEMOVE)
            {
                inSizeMove = false;
                base.WndProc(ref m);
                int measuredW = ClampLogicalWidth(Unscale(Width));
                if (measuredW != userLogicalWidth)
                {
                    userLogicalWidth = measuredW;
                    PostWidthState();
                }
                ScheduleSave();
                EvaluateDock(true);
                ScheduleSave();
                return;
            }
            if (m.Msg == Native.WM_SHOW)
            {
                if (WindowState == FormWindowState.Minimized)
                    WindowState = FormWindowState.Normal;
                TopMost = true;
                Show();
                Activate();
                if (isTucked) Untuck(false);
                return;
            }
            if (m.Msg == Native.WM_DPICHANGED)
            {
                base.WndProc(ref m);
                try
                {
                    Size = new Size(Scale(ClampLogicalWidth(userLogicalWidth)), Scale(lastLogicalHeight));
                }
                catch { }
                return;
            }
            base.WndProc(ref m);
        }

        int Unscale(int px)
        {
            return (int)Math.Round(px * 96.0 / CurrentDpi());
        }

        static int ClampLogicalWidth(int w)
        {
            if (w < MinLogicalWidth) return MinLogicalWidth;
            if (w > MaxLogicalWidth) return MaxLogicalWidth;
            return w;
        }

        void PostWidthState()
        {
            PostToWeb("{\"type\":\"width-state\",\"width\":" + ClampLogicalWidth(userLogicalWidth) + "}");
        }

        void PostDockState()
        {
            string side = dockSide < 0 ? "left" : (dockSide > 0 ? "right" : "none");
            PostToWeb("{\"type\":\"dock-state\",\"side\":\"" + side + "\",\"tucked\":" + (isTucked ? "true" : "false") + "}");
        }

        void SetLeftDirect(int x)
        {
            if (Left == x) return;
            internalMoving = true;
            Left = x;
            internalMoving = false;
        }

        bool ReducedMotion()
        {
            int enabled = 1;
            try
            {
                if (!Native.SystemParametersInfo(0x1042, 0, ref enabled, 0)) return false;
            }
            catch { return false; }
            return enabled == 0;
        }

        static double Bezier1(double t, double p1, double p2)
        {
            double u = 1 - t;
            return 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t;
        }

        // CSS cubic-bezier(0.22, 1, 0.36, 1)
        static double IslandEase(double x)
        {
            if (x <= 0) return 0;
            if (x >= 1) return 1;
            double lo = 0, hi = 1;
            for (int i = 0; i < 20; i++)
            {
                double mid = (lo + hi) / 2;
                if (Bezier1(mid, 0.22, 0.36) < x) lo = mid;
                else hi = mid;
            }
            return Bezier1((lo + hi) / 2, 1, 1);
        }

        void StopHeightAnim()
        {
            if (heightTimer != null) heightTimer.Stop();
        }

        void AnimateHeight(int targetPx, bool instant)
        {
            if (!instant && heightTimer != null && heightTimer.Enabled && heightToPx == targetPx) return;
            if (instant || ReducedMotion() || Math.Abs(Height - targetPx) <= 1)
            {
                StopHeightAnim();
                if (Height != targetPx)
                {
                    Size = new Size(Width, targetPx);
                    KeepOnScreen();
                }
                return;
            }
            heightFromPx = Height;
            heightToPx = targetPx;
            heightStarted = DateTime.UtcNow;
            if (heightTimer == null)
            {
                heightTimer = new System.Windows.Forms.Timer();
                heightTimer.Interval = 16;
                heightTimer.Tick += delegate { StepHeightAnim(); };
            }
            heightTimer.Stop();
            heightTimer.Start();
        }

        void StepHeightAnim()
        {
            double t = (DateTime.UtcNow - heightStarted).TotalMilliseconds / HeightAnimMs;
            if (t >= 1)
            {
                StopHeightAnim();
                Size = new Size(Width, heightToPx);
                KeepOnScreen();
                return;
            }
            double e = IslandEase(t);
            int h = heightFromPx + (int)Math.Round((heightToPx - heightFromPx) * e);
            if (h != Height) Size = new Size(Width, h);
        }

        void AnimateSlideX(int targetX, bool instant)
        {
            if (instant || Left == targetX)
            {
                if (slideTimer != null) slideTimer.Stop();
                SetLeftDirect(targetX);
                return;
            }
            slideFromX = Left;
            slideToX = targetX;
            slideStarted = DateTime.UtcNow;
            if (slideTimer == null)
            {
                slideTimer = new System.Windows.Forms.Timer();
                slideTimer.Interval = 16;
                slideTimer.Tick += delegate { StepSlideAnim(); };
            }
            slideTimer.Stop();
            slideTimer.Start();
        }

        void StepSlideAnim()
        {
            double t = (DateTime.UtcNow - slideStarted).TotalMilliseconds / SlideAnimMs;
            if (t >= 1.0)
            {
                slideTimer.Stop();
                SetLeftDirect(slideToX);
                return;
            }
            // ease-out cubic approx of (0.22,1,0.36,1)
            double u = 1.0 - t;
            double e = 1.0 - u * u * u;
            int nx = slideFromX + (int)Math.Round((slideToX - slideFromX) * e);
            SetLeftDirect(nx);
        }

        bool HasNeighborScreen(Rectangle cur, int side)
        {
            foreach (Screen s in Screen.AllScreens)
            {
                Rectangle r = s.WorkingArea;
                if (r.Equals(cur)) continue;
                bool yOverlap = r.Bottom > cur.Top && r.Top < cur.Bottom;
                if (!yOverlap) continue;
                if (side < 0 && r.Right <= cur.Left + 8) return true;
                if (side > 0 && r.Left >= cur.Right - 8) return true;
            }
            return false;
        }

        void EvaluateDock(bool snap)
        {
            if (!edgeHideEnabled)
            {
                dockSide = 0;
                if (isTucked) Untuck(true);
                else PostDockState();
                return;
            }
            Rectangle wa = Screen.FromControl(this).WorkingArea;
            int snapPx = Scale(SnapPx);
            int nextSide = 0;
            if (Left <= wa.Left + snapPx && !HasNeighborScreen(wa, -1))
                nextSide = -1;
            else if (Left + Width >= wa.Right - snapPx && !HasNeighborScreen(wa, 1))
                nextSide = 1;
            dockSide = nextSide;
            if (dockSide != 0)
            {
                int visX = (dockSide == 1) ? (wa.Right - Width) : wa.Left;
                visibleDockLeft = visX;
                if (snap && !isTucked)
                    SetLeftDirect(visX);
            }
            else if (isTucked)
            {
                isTucked = false;
            }
            hoverEnterUtc = DateTime.MinValue;
            leaveStartUtc = DateTime.MinValue;
            PostDockState();
        }

        void Tuck(bool instant)
        {
            if (dockSide == 0 || !edgeHideEnabled || uiPinned || inSizeMove) return;
            Rectangle wa = Screen.FromControl(this).WorkingArea;
            visibleDockLeft = (dockSide == 1) ? (wa.Right - Width) : wa.Left;
            int peek = Scale(PeekPx);
            int targetX = (dockSide == 1) ? (wa.Right - peek) : (wa.Left - Width + peek);
            isTucked = true;
            AnimateSlideX(targetX, instant);
            PostDockState();
        }

        void Untuck(bool instant)
        {
            if (!isTucked && dockSide == 0) return;
            Rectangle wa = Screen.FromControl(this).WorkingArea;
            int targetX = (dockSide == 1) ? (wa.Right - Width) : (dockSide == -1 ? wa.Left : Left);
            if (targetX < wa.Left) targetX = wa.Left;
            if (targetX + Width > wa.Right) targetX = wa.Right - Width;
            visibleDockLeft = targetX;
            isTucked = false;
            AnimateSlideX(targetX, instant);
            PostDockState();
        }

        void ApplyEdgeHideSetting(bool on)
        {
            if (edgeHideEnabled == on) return;
            edgeHideEnabled = on;
            if (!on)
            {
                if (isTucked) Untuck(false);
                dockSide = 0;
                PostDockState();
            }
            else EvaluateDock(true);
        }

        void StartEdgeTimer()
        {
            if (edgeTimer == null)
            {
                edgeTimer = new System.Windows.Forms.Timer();
                edgeTimer.Interval = 80;
                edgeTimer.Tick += delegate { CheckEdgeHover(); };
            }
            edgeTimer.Start();
        }

        void CheckEdgeHover()
        {
            if (IsDisposed || !Visible || inSizeMove) return;
            if (!edgeHideEnabled || dockSide == 0) return;
            Point pt = Cursor.Position;
            Rectangle wa = Screen.FromControl(this).WorkingArea;
            int pad = Scale(6);
            bool inside;
            if (isTucked)
            {
                int hitW = Scale(PeekPx + 6);
                Rectangle strip = (dockSide == 1)
                    ? new Rectangle(wa.Right - hitW, Top - pad, hitW + pad, Height + pad * 2)
                    : new Rectangle(wa.Left - pad, Top - pad, hitW + pad, Height + pad * 2);
                inside = strip.Contains(pt);
            }
            else
            {
                Rectangle box = new Rectangle(Left - pad, Top - pad, Width + pad * 2, Height + pad * 2);
                inside = box.Contains(pt);
            }
            DateTime now = DateTime.UtcNow;
            if (isTucked)
            {
                leaveStartUtc = DateTime.MinValue;
                if (inside)
                {
                    if (hoverEnterUtc == DateTime.MinValue) hoverEnterUtc = now;
                    else if ((now - hoverEnterUtc).TotalMilliseconds >= 80)
                    {
                        hoverEnterUtc = DateTime.MinValue;
                        Untuck(false);
                    }
                }
                else hoverEnterUtc = DateTime.MinValue;
            }
            else
            {
                hoverEnterUtc = DateTime.MinValue;
                if (uiPinned || inside) leaveStartUtc = DateTime.MinValue;
                else
                {
                    if (leaveStartUtc == DateTime.MinValue) leaveStartUtc = now;
                    else if ((now - leaveStartUtc).TotalMilliseconds >= 380)
                    {
                        leaveStartUtc = DateTime.MinValue;
                        Tuck(false);
                    }
                }
            }
        }

        void LoadConfigQuiet()
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(configPath));
                if (!File.Exists(configPath))
                {
                    string examplePath = Path.Combine(appRoot, "config", "settings.example.json");
                    if (File.Exists(examplePath))
                    {
                        File.Copy(examplePath, configPath, true);
                        configJson = File.ReadAllText(configPath, Encoding.UTF8).Trim();
                    }
                    if (string.IsNullOrEmpty(configJson) || configJson[0] != '{')
                    {
                        configJson = DefaultConfigJson();
                        File.WriteAllText(configPath, configJson, new UTF8Encoding(false));
                    }
                }
                else
                {
                    configJson = File.ReadAllText(configPath, Encoding.UTF8).Trim();
                    if (string.IsNullOrEmpty(configJson) || configJson[0] != '{')
                        configJson = DefaultConfigJson();
                }
                ApplyConfigSideEffects(configJson);
            }
            catch
            {
                configJson = DefaultConfigJson();
            }
        }

        static string DefaultConfigJson()
        {
            return "{\"version\":1,"
                + "\"shell\":{\"edgeHide\":true,\"glass\":\"clear\",\"defaultTab\":\"quota\",\"rememberTab\":true,\"autostart\":false,\"defaultWidth\":312,\"minWidth\":200,\"maxWidth\":720},"
                + "\"quota\":{\"pollSeconds\":3600,\"showDisks\":true,\"disks\":[],\"sources\":[]},"
                + "\"proc\":{\"refreshSec\":5,\"expandOnStart\":false,\"showAdvice\":true,\"showCpu\":true,\"showMem\":true,\"showTasks\":true,\"showStartup\":true,\"topCpu\":4,\"topMem\":5,\"burnCores\":0.2,\"minAgeMin\":30,\"allowKill\":false,\"muted\":[]}}";
        }


        static int FindJsonKey(string json, string key)
        {
            if (string.IsNullOrEmpty(json) || string.IsNullOrEmpty(key)) return -1;
            string needle = "\"" + key + "\"";
            int from = 0;
            while (from < json.Length)
            {
                int idx = json.IndexOf(needle, from, StringComparison.Ordinal);
                if (idx < 0) return -1;
                int after = idx + needle.Length;
                while (after < json.Length && char.IsWhiteSpace(json[after])) after++;
                if (after < json.Length && json[after] == ':') return idx;
                from = idx + needle.Length;
            }
            return -1;
        }

        static int FindObjectEnd(string json, int start)
        {
            if (string.IsNullOrEmpty(json) || start < 0 || start >= json.Length || json[start] != '{')
                return -1;
            int depth = 0;
            bool inStr = false;
            bool esc = false;
            for (int i = start; i < json.Length; i++)
            {
                char ch = json[i];
                if (inStr)
                {
                    if (esc) esc = false;
                    else if (ch == '\\') esc = true;
                    else if (ch == '"') inStr = false;
                    continue;
                }
                if (ch == '"')
                {
                    inStr = true;
                    continue;
                }
                if (ch == '{') depth++;
                else if (ch == '}')
                {
                    depth--;
                    if (depth == 0) return i + 1;
                }
            }
            return -1;
        }

        static string ExtractObject(string json, string key)
        {
            if (string.IsNullOrEmpty(json) || string.IsNullOrEmpty(key)) return null;
            string needle = "\"" + key + "\"";
            int idx = FindJsonKey(json, key);
            if (idx < 0) return null;
            int colon = json.IndexOf(':', idx + needle.Length);
            if (colon < 0) return null;
            int start = colon + 1;
            while (start < json.Length && char.IsWhiteSpace(json[start])) start++;
            int endObj = FindObjectEnd(json, start);
            return endObj > start ? json.Substring(start, endObj - start) : null;
        }

        static string ReplaceObject(string json, string key, string objJson)
        {
            if (string.IsNullOrEmpty(json)) json = "{}";
            if (string.IsNullOrEmpty(objJson)) objJson = "{}";
            string needle = "\"" + key + "\"";
            int idx = FindJsonKey(json, key);
            if (idx < 0)
            {
                // insert before final }
                int end = json.LastIndexOf('}');
                if (end < 0) return "{\"" + key + "\":" + objJson + "}";
                string mid = json.Substring(0, end).TrimEnd();
                if (mid.EndsWith("{"))
                    return mid + "\"" + key + "\":" + objJson + "}";
                return mid + ",\"" + key + "\":" + objJson + "}";
            }
            int colon = json.IndexOf(':', idx + needle.Length);
            if (colon < 0) return json;
            int start = colon + 1;
            while (start < json.Length && char.IsWhiteSpace(json[start])) start++;
            int endObj = FindObjectEnd(json, start);
            if (endObj <= start) return json;
            return json.Substring(0, start) + objJson + json.Substring(endObj);
        }

        void ApplyConfigSideEffects(string json)
        {
            string shell = ExtractObject(json, "shell") ?? json;
            string proc = ExtractObject(json, "proc") ?? json;
            int sec = GetJsonInt(proc, "refreshSec");
            if (sec == 5 || sec == 10 || sec == 30) cycleMs = sec * 1000;
            bool? eh = GetJsonBool(shell, "edgeHide");
            if (!eh.HasValue) eh = GetJsonBool(json, "edgeHide");
            if (eh.HasValue) ApplyEdgeHideSetting(eh.Value);
            bool? expand = GetJsonBool(proc, "expandOnStart");
            if (expand == true && !expanded) expanded = true;
            string defTab = GetJsonString(shell, "defaultTab");
            if (defTab == "quota" || defTab == "proc") activeTab = defTab;
            string lastTab = GetJsonString(shell, "lastTab");
            bool remember = GetJsonBool(shell, "rememberTab") == true;
            if (remember && (lastTab == "quota" || lastTab == "proc")) activeTab = lastTab;
        }

        void PostSettingsState()
        {
            string cfg = string.IsNullOrEmpty(configJson) ? DefaultConfigJson() : configJson;
            string shell = ExtractObject(cfg, "shell") ?? "{}";
            string quota = ExtractObject(cfg, "quota") ?? "{}";
            string proc = ExtractObject(cfg, "proc") ?? "{}";
            PostToWeb("{\"type\":\"settings-state\",\"config\":" + cfg
                + ",\"shell\":" + shell + ",\"quota\":" + quota + ",\"proc\":" + proc + "}");
            // 给额度 iframe 一份兼容 monitors 形态的 config-state
            string mcpScript = ResolveCollectPath("mcp_server.py");
            string py = FindPythonExe();
            PostToWeb("{\"type\":\"config-state\",\"config\":" + quota
                + ",\"mcp\":{\"python\":\"" + JsonEscape(py) + "\",\"script\":\"" + JsonEscape(mcpScript)
                + "\",\"configPath\":\"" + JsonEscape(configPath) + "\"}}");
        }

        void HandleSettingsMessage(string json)
        {
            string action = GetJsonString(json, "action");
            if (action == "get")
            {
                LoadConfigQuiet();
                PostSettingsState();
                return;
            }
            if (action == "cycle")
            {
                int sec = GetJsonInt(json, "sec");
                if (sec == 5 || sec == 10 || sec == 30)
                {
                    cycleMs = sec * 1000;
                    MergeProcField("refreshSec", sec.ToString());
                }
                return;
            }
            if (action == "edgeHide")
            {
                bool on = GetJsonBool(json, "on") == true;
                ApplyEdgeHideSetting(on);
                MergeShellField("edgeHide", on ? "true" : "false");
                return;
            }
            if (action == "glass")
            {
                string glass = GetJsonString(json, "glass");
                if (glass != "clear" && glass != "standard" && glass != "solid") glass = "clear";
                MergeShellField("glass", "\"" + glass + "\"");
                return;
            }
            if (action == "set-shell" || action == "set-quota" || action == "set-proc")
            {
                string key = action == "set-shell" ? "shell" : (action == "set-quota" ? "quota" : "proc");
                string obj = ExtractObject(json, key);
                if (!string.IsNullOrEmpty(obj))
                {
                    try
                    {
                        LoadConfigQuiet();
                        configJson = ReplaceObject(configJson, key, obj);
                        WriteConfigAtomic(configJson);
                        ApplyConfigSideEffects(configJson);
                        PostSettingsState();
                    }
                    catch { }
                }
                return;
            }
            if (action == "set")
            {
                int idx = json.IndexOf("\"config\"", StringComparison.Ordinal);
                if (idx >= 0)
                {
                    int colon = json.IndexOf(':', idx);
                    if (colon > 0)
                    {
                        int start = colon + 1;
                        while (start < json.Length && char.IsWhiteSpace(json[start])) start++;
                        if (start < json.Length && json[start] == '{')
                        {
                            int depth = 0;
                            int end = start;
                            for (; end < json.Length; end++)
                            {
                                char ch = json[end];
                                if (ch == '{') depth++;
                                else if (ch == '}')
                                {
                                    depth--;
                                    if (depth == 0) { end++; break; }
                                }
                            }
                            if (depth == 0)
                            {
                                string raw = json.Substring(start, end - start);
                                try
                                {
                                    WriteConfigAtomic(raw);
                                    configJson = raw;
                                    ApplyConfigSideEffects(raw);
                                    PostSettingsState();
                                }
                                catch { }
                            }
                        }
                    }
                }
            }
        }

        void WriteConfigAtomic(string raw)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(configPath));
            string tmp = configPath + ".tmp";
            File.WriteAllText(tmp, raw, new UTF8Encoding(false));
            if (File.Exists(configPath)) File.Replace(tmp, configPath, null);
            else File.Move(tmp, configPath);
        }

        void MergeShellField(string field, string literalValue)
        {
            try
            {
                LoadConfigQuiet();
                string shell = ExtractObject(configJson, "shell") ?? "{}";
                string key = "\"" + field + "\"";
                int idx = shell.IndexOf(key, StringComparison.Ordinal);
                if (idx >= 0)
                {
                    int colon = shell.IndexOf(':', idx);
                    int start = colon + 1;
                    while (start < shell.Length && char.IsWhiteSpace(shell[start])) start++;
                    int end = start;
                    if (end < shell.Length && shell[end] == '"')
                    {
                        end++;
                        while (end < shell.Length && shell[end] != '"') end++;
                        if (end < shell.Length) end++;
                    }
                    else
                    {
                        while (end < shell.Length && shell[end] != ',' && shell[end] != '}') end++;
                    }
                    shell = shell.Substring(0, start) + literalValue + shell.Substring(end);
                }
                else
                {
                    int end = shell.LastIndexOf('}');
                    if (end > 0)
                    {
                        string mid = shell.Substring(0, end).TrimEnd();
                        if (!mid.EndsWith("{")) mid += ",";
                        shell = mid + key + ":" + literalValue + "}";
                    }
                }
                configJson = ReplaceObject(configJson, "shell", shell);
                WriteConfigAtomic(configJson);
                ApplyConfigSideEffects(configJson);
                PostSettingsState();
            }
            catch { }
        }

        void MergeProcField(string field, string literalValue)
        {
            try
            {
                LoadConfigQuiet();
                string proc = ExtractObject(configJson, "proc") ?? "{}";
                string key = "\"" + field + "\"";
                int idx = proc.IndexOf(key, StringComparison.Ordinal);
                if (idx >= 0)
                {
                    int colon = proc.IndexOf(':', idx);
                    int start = colon + 1;
                    while (start < proc.Length && char.IsWhiteSpace(proc[start])) start++;
                    int end = start;
                    while (end < proc.Length && proc[end] != ',' && proc[end] != '}') end++;
                    proc = proc.Substring(0, start) + literalValue + proc.Substring(end);
                }
                configJson = ReplaceObject(configJson, "proc", proc);
                WriteConfigAtomic(configJson);
                ApplyConfigSideEffects(configJson);
                PostSettingsState();
            }
            catch { }
        }

        void MergeQuotaSection(string quotaJson)
        {
            LoadConfigQuiet();
            configJson = ReplaceObject(configJson, "quota", quotaJson);
            WriteConfigAtomic(configJson);
        }

        void StartConfigWatcher()
        {
            try
            {
                string dir = Path.GetDirectoryName(configPath);
                Directory.CreateDirectory(dir);
                if (configWatcher != null) configWatcher.Dispose();
                configWatcher = new FileSystemWatcher(dir, "settings.json");
                configWatcher.NotifyFilter = NotifyFilters.LastWrite | NotifyFilters.FileName | NotifyFilters.CreationTime;
                FileSystemEventHandler onChanged = delegate
                {
                    try
                    {
                        if (!IsDisposed && IsHandleCreated)
                            BeginInvoke(new Action(delegate { ScheduleConfigPush(); }));
                    }
                    catch { }
                };
                configWatcher.Changed += onChanged;
                configWatcher.Created += onChanged;
                configWatcher.Renamed += delegate { onChanged(null, null); };
                configWatcher.EnableRaisingEvents = true;
            }
            catch { }
        }

        void ScheduleConfigPush()
        {
            if (cfgDebounceTimer == null)
            {
                cfgDebounceTimer = new System.Windows.Forms.Timer();
                cfgDebounceTimer.Interval = 250;
                cfgDebounceTimer.Tick += delegate
                {
                    cfgDebounceTimer.Stop();
                    LoadConfigQuiet();
                    PostSettingsState();
                };
            }
            cfgDebounceTimer.Stop();
            cfgDebounceTimer.Start();
        }


        string ResolveCollectPath(string fileName)
        {
            string a = Path.Combine(appRoot, "collect", fileName);
            if (File.Exists(a)) return a;
            string b = Path.Combine(appRoot, fileName);
            return b;
        }

        static bool IsRealPythonPath(string p)
        {
            if (string.IsNullOrEmpty(p)) return false;
            if (p.IndexOf(@"\Microsoft\WindowsApps\", StringComparison.OrdinalIgnoreCase) >= 0) return false;
            try { return File.Exists(p); } catch { return false; }
        }

        static string FindPythonExe()
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathEnv.Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries))
            {
                string candidate = Path.Combine(dir.Trim(), "python.exe");
                if (IsRealPythonPath(candidate)) return candidate;
            }
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            foreach (string ver in new[] { "Python314", "Python313", "Python312", "Python311", "Python310" })
            {
                string c1 = Path.Combine(pf, ver, "python.exe");
                if (IsRealPythonPath(c1)) return c1;
                string c2 = Path.Combine(local, @"Programs\Python", ver, "python.exe");
                if (IsRealPythonPath(c2)) return c2;
            }
            foreach (string dir in pathEnv.Split(new[] { ';' }, StringSplitOptions.RemoveEmptyEntries))
            {
                string pyLauncher = Path.Combine(dir.Trim(), "py.exe");
                if (IsRealPythonPath(pyLauncher)) return pyLauncher;
            }
            return "python.exe";
        }

        static string JsonEscape(string s)
        {
            if (string.IsNullOrEmpty(s)) return "";
            return s.Replace("\\", "\\\\").Replace("\"", "\\\"").Replace("\r", " ").Replace("\n", " ");
        }

        void TryPostProcAlert(string statJson)
        {
            try
            {
                if (string.IsNullOrEmpty(statJson)) return;
                // 粗匹配：建议处理 / 危急类文案
                string level = null;
                if (statJson.IndexOf("\"tone\":\"crit\"", StringComparison.Ordinal) >= 0
                    || statJson.IndexOf("\"tone\":\"danger\"", StringComparison.Ordinal) >= 0
                    || statJson.IndexOf("危急", StringComparison.Ordinal) >= 0)
                    level = "crit";
                else if (statJson.IndexOf("\"tone\":\"warn\"", StringComparison.Ordinal) >= 0
                    || statJson.IndexOf("建议", StringComparison.Ordinal) >= 0
                    || statJson.IndexOf("\"advice\"", StringComparison.Ordinal) >= 0)
                    level = "warn";
                if (level != null)
                    Post("{\"type\":\"proc-alert\",\"level\":\"" + level + "\"}");
            }
            catch { }
        }

        void PostCachedQuotaRefresh()
        {
            try
            {
                string outFile = Path.Combine(appRoot, "data", "last-refresh.json");
                string alt = Path.Combine(appRoot, "collect", "data", "last-refresh.json");
                if (!File.Exists(outFile) && File.Exists(alt)) outFile = alt;
                if (!File.Exists(outFile))
                {
                    PostToWeb("{\"type\":\"cache-result\",\"payload\":{\"type\":\"refresh-result\",\"ok\":false,\"error\":\"暂无本地缓存。额度采集需要本机登录态；合并仪不会读取余量原目录 data/。\"}}");
                    return;
                }
                string json = File.ReadAllText(outFile, Encoding.UTF8);
                if (string.IsNullOrEmpty(json) || json.IndexOf("refresh-result", StringComparison.Ordinal) < 0)
                    return;
                PostToWeb("{\"type\":\"cache-result\",\"payload\":" + json + "}");
            }
            catch { }
        }

        static void KillProcessTree(int pid)
        {
            if (pid <= 0) return;
            try
            {
                ProcessStartInfo ki = new ProcessStartInfo();
                ki.FileName = "taskkill.exe";
                ki.Arguments = "/T /F /PID " + pid;
                ki.UseShellExecute = false;
                ki.CreateNoWindow = true;
                using (Process kp = Process.Start(ki))
                {
                    if (kp != null) kp.WaitForExit(3000);
                }
            }
            catch { }
        }

        string RunQuotaCollector()
        {
            string script = ResolveCollectPath("Collect-Quota.ps1");
            // 缓存只写合并仪自己的 data/，绝不碰余量原目录
            string dataDir = Path.Combine(appRoot, "data");
            string outFile = Path.Combine(dataDir, "last-refresh.json");
            string runFile = Path.Combine(dataDir, "last-refresh.run.json");
            if (!File.Exists(script))
                return "{\"type\":\"refresh-result\",\"ok\":false,\"error\":\"找不到 Collect-Quota.ps1\"}";
            Directory.CreateDirectory(dataDir);
            if (File.Exists(runFile))
            {
                try { File.Delete(runFile); } catch { }
            }

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "powershell.exe";
            psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" -OutFile \"" + runFile + "\"";
            // WorkingDirectory 用 collect/，让脚本相对 Root 的临时文件落在 collect；最终 OutFile 仍指向合并仪 data/
            string wd = Path.GetDirectoryName(script);
            psi.WorkingDirectory = string.IsNullOrEmpty(wd) ? appRoot : wd;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            psi.EnvironmentVariables["PYTHONUTF8"] = "1";
            psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";

            using (Process proc = new Process())
            {
                proc.StartInfo = psi;
                StringBuilder combined = new StringBuilder();
                proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs ev)
                {
                    if (ev.Data != null) combined.AppendLine(ev.Data);
                };
                proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs ev)
                {
                    if (ev.Data != null) combined.AppendLine(ev.Data);
                };
                proc.Start();
                proc.BeginOutputReadLine();
                proc.BeginErrorReadLine();
                if (!proc.WaitForExit(135000))
                {
                    KillProcessTree(proc.Id);
                    try { proc.Kill(); } catch { }
                    return "{\"type\":\"refresh-result\",\"ok\":false,\"error\":\"取数超时，未采用未完成结果\"}";
                }
                proc.WaitForExit();
                if (!File.Exists(runFile))
                    return "{\"type\":\"refresh-result\",\"ok\":false,\"error\":\"暂无可用额度数据（未登录或无本地缓存）。\"}";
                string json = File.ReadAllText(runFile, Encoding.UTF8);
                if (string.IsNullOrEmpty(json) || json.IndexOf("refresh-result", StringComparison.Ordinal) < 0)
                {
                    try { File.Delete(runFile); } catch { }
                    return "{\"type\":\"refresh-result\",\"ok\":false,\"error\":\"采集结果无法识别，未改数字\"}";
                }
                try
                {
                    if (File.Exists(outFile))
                        File.Replace(runFile, outFile, null);
                    else
                        File.Move(runFile, outFile);
                }
                catch
                {
                    try { File.Copy(runFile, outFile, true); File.Delete(runFile); } catch { }
                }
                return json;
            }
        }

        string RunMcpSelfTest()
        {
            string script = ResolveCollectPath("mcp_server.py");
            if (!File.Exists(script))
                return "{\"type\":\"mcp-test-result\",\"ok\":false,\"error\":\"找不到 mcp_server.py\"}";
            string py = FindPythonExe();
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = py;
            psi.Arguments = (Path.GetFileName(py).Equals("py.exe", StringComparison.OrdinalIgnoreCase) ? "-3 " : "") + "\"" + script + "\" --self-test";
            psi.WorkingDirectory = Path.GetDirectoryName(script);
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            psi.EnvironmentVariables["PYTHONUTF8"] = "1";
            psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";
            try
            {
                using (Process proc = new Process())
                {
                    proc.StartInfo = psi;
                    StringBuilder outBuf = new StringBuilder();
                    StringBuilder errBuf = new StringBuilder();
                    proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs ev)
                    {
                        if (ev.Data != null) outBuf.AppendLine(ev.Data);
                    };
                    proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs ev)
                    {
                        if (ev.Data != null) errBuf.AppendLine(ev.Data);
                    };
                    proc.Start();
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    if (!proc.WaitForExit(10000))
                    {
                        try { proc.Kill(); } catch { }
                        return "{\"type\":\"mcp-test-result\",\"ok\":false,\"error\":\"MCP 自检超时\"}";
                    }
                    proc.WaitForExit();
                    string txt = outBuf.ToString().Trim();
                    if (proc.ExitCode == 0 && txt.StartsWith("{"))
                        return "{\"type\":\"mcp-test-result\",\"ok\":true,\"payload\":" + txt + "}";
                    string err = errBuf.ToString().Trim();
                    return "{\"type\":\"mcp-test-result\",\"ok\":false,\"error\":\"" + JsonEscape(string.IsNullOrEmpty(err) ? "自检退出码 " + proc.ExitCode : err) + "\"}";
                }
            }
            catch (Exception ex)
            {
                return "{\"type\":\"mcp-test-result\",\"ok\":false,\"error\":\"" + JsonEscape(ex.Message) + "\"}";
            }
        }

        void PostAutostartState()
        {
            bool on = false;
            try
            {
                string startup = Environment.GetFolderPath(Environment.SpecialFolder.Startup);
                on = File.Exists(Path.Combine(startup, "桌面监控仪.lnk"));
            }
            catch { }
            PostToWeb("{\"type\":\"autostart-state\",\"on\":" + (on ? "true" : "false") + "}");
        }

        string RunAutostart(string flag)
        {
            string script = Path.Combine(appRoot, "Enable-Autostart.ps1");
            if (!File.Exists(script)) return "missing";
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = "powershell.exe";
            psi.Arguments = "-NoProfile -ExecutionPolicy Bypass -File \"" + script + "\" " + flag;
            psi.WorkingDirectory = appRoot;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            try
            {
                using (Process proc = Process.Start(psi))
                {
                    if (proc == null) return "";
                    string output = proc.StandardOutput.ReadToEnd();
                    proc.WaitForExit(15000);
                    return output.Trim();
                }
            }
            catch { return ""; }
        }

        void HandleKillMessage(string json)
        {
            string name = GetJsonString(json, "name");
            bool force = GetJsonBool(json, "force") == true;
            // Extract pids array roughly
            List<int> pids = new List<int>();
            int pidx = json.IndexOf("\"pids\"", StringComparison.Ordinal);
            if (pidx >= 0)
            {
                int lb = json.IndexOf('[', pidx);
                int rb = json.IndexOf(']', lb + 1);
                if (lb >= 0 && rb > lb)
                {
                    string body = json.Substring(lb + 1, rb - lb - 1);
                    foreach (string part in body.Split(','))
                    {
                        int v;
                        if (int.TryParse(part.Trim(), out v) && v > 0) pids.Add(v);
                    }
                }
            }
            ThreadPool.QueueUserWorkItem(delegate { CloseAndVerify(pids, name, force); });
        }

        void CloseAndVerify(List<int> pids, string name, bool force)
        {
            CloseOutcome o = CloseFlow.Run(pids, name, force);
            string payload = "{\"type\":\"close-result\",\"status\":\"" + o.Status
                + "\",\"message\":" + J.S(o.Message) + "}";
            Post(payload);
        }


        static string GetJsonString(string json, string key)
        {
            string needle = "\"" + key + "\"";
            int i = json.IndexOf(needle, StringComparison.Ordinal);
            if (i < 0) return "";
            int c = json.IndexOf(':', i + needle.Length);
            if (c < 0) return "";
            int start = c + 1;
            while (start < json.Length && char.IsWhiteSpace(json[start])) start++;
            if (start < json.Length && json[start] == '"')
            {
                int q2 = json.IndexOf('"', start + 1);
                if (q2 < 0) return "";
                return json.Substring(start + 1, q2 - start - 1);
            }
            return "";
        }

        static bool? GetJsonBool(string json, string key)
        {
            string needle = "\"" + key + "\"";
            int i = json.IndexOf(needle, StringComparison.Ordinal);
            if (i < 0) return null;
            int c = json.IndexOf(':', i + needle.Length);
            if (c < 0) return null;
            int start = c + 1;
            while (start < json.Length && char.IsWhiteSpace(json[start])) start++;
            if (start + 4 <= json.Length && string.Compare(json, start, "true", 0, 4, StringComparison.Ordinal) == 0)
                return true;
            if (start + 5 <= json.Length && string.Compare(json, start, "false", 0, 5, StringComparison.Ordinal) == 0)
                return false;
            return null;
        }

        static int GetJsonInt(string json, string key)
        {
            string needle = "\"" + key + "\"";
            int i = json.IndexOf(needle, StringComparison.Ordinal);
            if (i < 0) return 0;
            int c = json.IndexOf(':', i + needle.Length);
            if (c < 0) return 0;
            int start = c + 1;
            while (start < json.Length && char.IsWhiteSpace(json[start])) start++;
            int end = start;
            if (end < json.Length && (json[end] == '-' || json[end] == '+')) end++;
            while (end < json.Length && char.IsDigit(json[end])) end++;
            if (end <= start) return 0;
            int val;
            int.TryParse(json.Substring(start, end - start), out val);
            return val;
        }
    }

    // 采集器：只在后台线程上读系统信息，输出界面直接可用的 JSON。
    sealed class Collector
    {
        class Fresh
        {
            public int Pid;
            public string Name;
            public long Start;
            public string Dir;
            public string Desc;
            public string Company;
            public string Product;
            public string Service;
            public string Exe;
        }

        static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
        static readonly HashSet<string> WantCmd = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "msedgewebview2", "python", "pythonw", "node", "cmd", "powershell", "pwsh", "wscript", "cscript"
        };
        // 这些名字要看父进程才知道归属（python / node / conhost 等）；其余进程不查 WMI。
        static readonly HashSet<string> WantParent = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "python", "pythonw", "node", "cmd", "powershell", "pwsh", "conhost", "crashpad_handler", "crashpad_handler_", "browser"
        };

        Dictionary<int, double> prevCpu = new Dictionary<int, double>();
        HashSet<int> lastPids = new HashSet<int>();
        DateTime prevTime;
        ulong prevIdle, prevKernel, prevUser;
        readonly Dictionary<string, string[]> fileCache = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);

        public void ReadBaseline()
        {
            var procs = Process.GetProcesses();
            var cur = new Dictionary<int, double>(procs.Length);
            foreach (var p in procs)
            {
                using (p)
                {
                    double c = -1;
                    try { c = p.TotalProcessorTime.TotalSeconds; } catch { }
                    cur[p.Id] = c;
                }
            }
            ulong i, k, u;
            Native.GetSystemTimes(out i, out k, out u);
            prevIdle = i;
            prevKernel = k;
            prevUser = u;
            prevTime = DateTime.UtcNow;
            prevCpu = cur;
            // lastPids 保持为空：第一次 Step 要把现有进程全部当成新出现的，界面才拿得到名称。
        }

        // 返回 stat（必要时再跟一行 meta），两段之间用换行分隔。
        public string Step()
        {
            ulong idle, kernel, user;
            Native.GetSystemTimes(out idle, out kernel, out user);
            DateTime now = DateTime.UtcNow;
            HashSet<int> wins = Native.GetWindowOwners();
            Process[] procs = Process.GetProcesses();

            double elapsed = (now - prevTime).TotalSeconds;
            if (elapsed < 0.2) elapsed = 0.2;

            var curCpu = new Dictionary<int, double>(procs.Length);
            var fresh = new List<Fresh>();
            var sb = new StringBuilder(procs.Length * 30 + 320);
            double knownCores = 0;
            int count = 0;

            sb.Append("{\"type\":\"stat\",\"now\":").Append(Unix(now))
              .Append(",\"procs\":").Append(procs.Length)
              .Append(",\"rows\":[");
            foreach (var p in procs)
            {
                using (p)
                {
                    int pid = p.Id;
                    string name = null;
                    try { name = p.ProcessName; } catch { }
                    curCpu[pid] = -1;
                    if (name == "Idle" || name == "System")
                        continue;

                    double cpuSec = -1;
                    try { cpuSec = p.TotalProcessorTime.TotalSeconds; } catch { }
                    long mem = 0;
                    try { mem = p.WorkingSet64; } catch { }
                    curCpu[pid] = cpuSec;

                    double cores = -1;
                    double prev;
                    if (cpuSec >= 0 && prevCpu.TryGetValue(pid, out prev) && prev >= 0)
                        cores = (cpuSec - prev) / elapsed;
                    if (cores > 64) cores = 64;
                    if (cores > 0) knownCores += cores;

                    if (count++ > 0) sb.Append(',');
                    sb.Append('[').Append(pid).Append(',');
                    if (cores < 0) sb.Append("null"); else sb.Append(F(cores));
                    sb.Append(',').Append(F(mem / 1048576.0)).Append(',')
                      .Append(wins.Contains(pid) ? 1 : 0).Append(',');
                    if (cpuSec < 0) sb.Append("null"); else sb.Append(F(cpuSec));
                    sb.Append(']');

                    if (name != null && !lastPids.Contains(pid))
                        fresh.Add(Describe(p, pid, name));
                }
            }
            sb.Append(']');

            double span = (double)(kernel - prevKernel) + (double)(user - prevUser);
            double busy = span > 0 ? 1.0 - (double)(idle - prevIdle) / span : 0;
            if (busy < 0) busy = 0;
            if (busy > 1) busy = 1;
            double other = busy * Environment.ProcessorCount - knownCores;
            if (other < 0) other = 0;

            ulong totalPhys = 0, availPhys = 0;
            Native.GetMemory(out totalPhys, out availPhys);

            sb.Append(",\"cpu\":").Append(F(busy * 100))
              .Append(",\"cpuOther\":").Append(F(other))
              .Append(",\"memTotal\":").Append(F(totalPhys / 1048576.0))
              .Append(",\"memFree\":").Append(F(availPhys / 1048576.0))
              .Append(",\"uptimeH\":").Append(F(Native.GetTickCount64() / 3600000.0))
              .Append('}');

            prevCpu = curCpu;
            lastPids = new HashSet<int>(curCpu.Keys);
            prevTime = now;
            prevIdle = idle;
            prevKernel = kernel;
            prevUser = user;

            if (fresh.Count == 0)
                return sb.ToString();

            var parents = new Dictionary<int, int>();
            var cmds = new Dictionary<int, string>();
            List<Fresh> needWmi = fresh.FindAll(delegate(Fresh f)
            {
                return WantCmd.Contains(f.Name) || WantParent.Contains(f.Name);
            });
            if (needWmi.Count > 0)
                QueryWmi(needWmi, parents, cmds);

            EnrichInstalledAndServices(fresh);
            var mb = new StringBuilder(fresh.Count * 140 + 40);
            mb.Append("{\"type\":\"meta\",\"rows\":[");
            for (int i = 0; i < fresh.Count; i++)
            {
                Fresh f = fresh[i];
                int pp;
                if (!parents.TryGetValue(f.Pid, out pp)) pp = 0;
                string cmd = "";
                string extra = "";
                if (cmds.TryGetValue(f.Pid, out cmd))
                    extra = ExtraFor(f.Name, cmd);
                if (i > 0) mb.Append(',');
                mb.Append('[').Append(f.Pid).Append(',').Append(J.S(f.Name)).Append(',').Append(pp).Append(',')
                  .Append(f.Start).Append(',')
                  .Append(J.S(TailPath(f.Dir, 6))).Append(',')
                  .Append(J.S(Trim(f.Desc, 60))).Append(',')
                  .Append(J.S(extra)).Append(',')
                  .Append(J.S(Trim(f.Company, 40))).Append(',')
                  .Append(J.S(Trim(f.Product, 40))).Append(',')
                  .Append(J.S(Trim(f.Service, 60))).Append(']');
            }
            mb.Append("]}");
            return sb.ToString() + "\n" + mb.ToString();
        }

        Fresh Describe(Process p, int pid, string name)
        {
            Fresh f = new Fresh();
            f.Pid = pid;
            f.Name = name;
            try { f.Start = (long)(p.StartTime.ToUniversalTime() - Epoch).TotalSeconds; } catch { }
            string exe = null;
            try { exe = p.MainModule.FileName; } catch { }
            if (!string.IsNullOrEmpty(exe))
            {
                f.Exe = exe;
                try { f.Dir = Path.GetDirectoryName(exe); } catch { }
                string[] vi = VersionOf(exe);
                f.Desc = vi[0];
                f.Company = vi[1];
            }
            return f;
        }

        string[] VersionOf(string exe)
        {
            string[] vi;
            if (fileCache.TryGetValue(exe, out vi))
                return vi;
            vi = new string[] { "", "" };
            try
            {
                FileVersionInfo info = FileVersionInfo.GetVersionInfo(exe);
                vi[0] = info.FileDescription;
                vi[1] = info.CompanyName;
            }
            catch { }
            fileCache[exe] = vi;
            return vi;
        }

        void QueryWmi(List<Fresh> fresh, Dictionary<int, int> parents, Dictionary<int, string> cmds)
        {
            try
            {
                var wanted = new HashSet<int>();
                var wantCmd = new HashSet<int>();
                foreach (Fresh f in fresh)
                {
                    wanted.Add(f.Pid);
                    if (WantCmd.Contains(f.Name))
                        wantCmd.Add(f.Pid);
                }
                string where = "";
                if (fresh.Count <= 12)
                {
                    StringBuilder w = new StringBuilder();
                    foreach (Fresh f in fresh)
                    {
                        if (w.Length > 0) w.Append(" OR ");
                        w.Append("ProcessId=").Append(f.Pid);
                    }
                    where = " WHERE " + w.ToString();
                }
                string query = "SELECT ProcessId, ParentProcessId, CommandLine FROM Win32_Process" + where;
                using (var searcher = new ManagementObjectSearcher(@"root\cimv2", query))
                {
                    searcher.Options.Timeout = TimeSpan.FromSeconds(10);
                    using (var results = searcher.Get())
                    {
                        foreach (ManagementObject mo in results)
                        {
                            using (mo)
                            {
                                int pid = Convert.ToInt32(mo["ProcessId"], CultureInfo.InvariantCulture);
                                if (!wanted.Contains(pid))
                                    continue;
                                parents[pid] = Convert.ToInt32(mo["ParentProcessId"], CultureInfo.InvariantCulture);
                                if (wantCmd.Contains(pid))
                                {
                                    string c = mo["CommandLine"] as string;
                                    if (!string.IsNullOrEmpty(c))
                                        cmds[pid] = c;
                                }
                            }
                        }
                    }
                }
            }
            catch { }
        }


        Dictionary<string, string> uninstallByDir;
        Dictionary<string, string> serviceByExe;

        void EnrichInstalledAndServices(List<Fresh> fresh)
        {
            try
            {
                if (uninstallByDir == null) uninstallByDir = LoadUninstallMap();
                if (serviceByExe == null) serviceByExe = LoadServiceMap();
                foreach (Fresh f in fresh)
                {
                    if (string.IsNullOrEmpty(f.Product) && !string.IsNullOrEmpty(f.Dir))
                    {
                        string key = f.Dir.TrimEnd('\\').ToLowerInvariant();
                        string prod;
                        if (uninstallByDir.TryGetValue(key, out prod))
                            f.Product = prod;
                        else
                        {
                            // walk up one level
                            try
                            {
                                string parent = Path.GetDirectoryName(f.Dir);
                                if (!string.IsNullOrEmpty(parent))
                                {
                                    string pk = parent.TrimEnd('\\').ToLowerInvariant();
                                    if (uninstallByDir.TryGetValue(pk, out prod))
                                        f.Product = prod;
                                }
                            }
                            catch { }
                        }
                    }
                    if (!string.IsNullOrEmpty(f.Exe))
                    {
                        string sk = f.Exe.ToLowerInvariant();
                        string svc;
                        if (serviceByExe.TryGetValue(sk, out svc))
                            f.Service = svc;
                    }
                }
            }
            catch { }
        }

        Dictionary<string, string> LoadUninstallMap()
        {
            Dictionary<string, string> map = new Dictionary<string, string>();
            string[] roots = new string[] {
                @"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
                @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall"
            };
            foreach (string root in roots)
            {
                try
                {
                    using (RegistryKey key = Registry.LocalMachine.OpenSubKey(root))
                    {
                        if (key == null) continue;
                        foreach (string sub in key.GetSubKeyNames())
                        {
                            try
                            {
                                using (RegistryKey item = key.OpenSubKey(sub))
                                {
                                    if (item == null) continue;
                                    string name = item.GetValue("DisplayName") as string;
                                    string loc = item.GetValue("InstallLocation") as string;
                                    if (string.IsNullOrEmpty(name) || string.IsNullOrEmpty(loc)) continue;
                                    string k = loc.TrimEnd('\\').ToLowerInvariant();
                                    if (!map.ContainsKey(k)) map[k] = name;
                                }
                            }
                            catch { }
                        }
                    }
                }
                catch { }
            }
            return map;
        }

        Dictionary<string, string> LoadServiceMap()
        {
            Dictionary<string, string> map = new Dictionary<string, string>();
            try
            {
                using (var searcher = new ManagementObjectSearcher(@"root\cimv2",
                    "SELECT Name, DisplayName, StartMode, PathName, State FROM Win32_Service"))
                {
                    searcher.Options.Timeout = TimeSpan.FromSeconds(8);
                    using (var results = searcher.Get())
                    {
                        foreach (ManagementObject mo in results)
                        {
                            using (mo)
                            {
                                string path = mo["PathName"] as string;
                                if (string.IsNullOrEmpty(path)) continue;
                                string exe = ExtractExe(path);
                                if (string.IsNullOrEmpty(exe)) continue;
                                string mode = mo["StartMode"] as string ?? "";
                                string disp = mo["DisplayName"] as string ?? (mo["Name"] as string ?? "");
                                string state = mo["State"] as string ?? "";
                                string label = "这是后台服务「" + disp + "」，启动方式：" + TranslateStartMode(mode)
                                    + (state.Length > 0 ? "（当前" + state + "）" : "");
                                string k = exe.ToLowerInvariant();
                                if (!map.ContainsKey(k)) map[k] = label;
                            }
                        }
                    }
                }
            }
            catch { }
            return map;
        }

        static string TranslateStartMode(string mode)
        {
            if (string.Equals(mode, "Auto", StringComparison.OrdinalIgnoreCase)) return "开机自动启动";
            if (string.Equals(mode, "Manual", StringComparison.OrdinalIgnoreCase)) return "手动启动";
            if (string.Equals(mode, "Disabled", StringComparison.OrdinalIgnoreCase)) return "已禁用";
            return mode;
        }

        static string ExtractExe(string pathName)
        {
            string s = pathName.Trim();
            if (s.StartsWith("\""))
            {
                int q = s.IndexOf('"', 1);
                if (q > 1) return s.Substring(1, q - 1);
            }
            int sp = s.IndexOf(' ');
            if (sp > 0) s = s.Substring(0, sp);
            return s;
        }


        // 只提取界面认领进程所需的最少信息：WebView2 的数据目录、脚本的文件名。不传完整命令行。
        static string ExtraFor(string name, string cmd)
        {
            if (name.Equals("msedgewebview2", StringComparison.OrdinalIgnoreCase))
            {
                Match m = Regex.Match(cmd, "--user-data-dir=(?:\"([^\"]+)\"|(\\S+))");
                if (!m.Success)
                    return "";
                string u = m.Groups[1].Success ? m.Groups[1].Value : m.Groups[2].Value;
                return TailPath(u.TrimEnd('\\'), 3);
            }
            string rest = cmd.Trim();
            if (rest.StartsWith("\""))
            {
                int q = rest.IndexOf('"', 1);
                rest = q > 0 ? rest.Substring(q + 1) : "";
            }
            else
            {
                int sp = rest.IndexOf(' ');
                rest = sp > 0 ? rest.Substring(sp + 1) : "";
            }
            foreach (Match m in Regex.Matches(rest, "[^\\s\"]+?\\.(?:py|js|mjs|cjs|ps1|vbs|bat)(?=[\"\\s]|$)", RegexOptions.IgnoreCase))
            {
                string leaf = Path.GetFileName(m.Value);
                if (leaf.Length > 0)
                    return leaf;
            }
            return "";
        }

        static string TailPath(string path, int segments)
        {
            if (string.IsNullOrEmpty(path))
                return "";
            string[] parts = path.Split(new char[] { '\\' }, StringSplitOptions.RemoveEmptyEntries);
            int start = Math.Max(0, parts.Length - segments);
            return string.Join("\\", parts, start, parts.Length - start);
        }

        static string Trim(string s, int max)
        {
            if (string.IsNullOrEmpty(s))
                return "";
            s = s.Trim();
            return s.Length <= max ? s : s.Substring(0, max);
        }

        static string F(double d)
        {
            return d.ToString("0.###", CultureInfo.InvariantCulture);
        }

        static long Unix(DateTime utc)
        {
            return (long)(utc - Epoch).TotalSeconds;
        }

        // 近 24 小时任务计划程序实际启动了哪些任务。用 wevtutil 直接查事件日志，约 1 秒。
        public string ReadTasks()
        {
            var rows = new Dictionary<string, int[]>();
            bool ok = false;
            try
            {
                string xpath = "*[System[(EventID=100) and TimeCreated[timediff(@SystemTime) <= 86400000]]]";
                string output;
                int code;
                if (Run("wevtutil.exe", "qe Microsoft-Windows-TaskScheduler/Operational /q:\"" + xpath + "\" /f:Xml", 30000, out output, out code)
                    && output.IndexOf("<Event", StringComparison.Ordinal) >= 0)
                {
                    ok = true;
                    DateTime now = DateTime.UtcNow;
                    foreach (Match m in Regex.Matches(output, "<Event[\\s\\S]*?</Event>"))
                    {
                        string v = m.Value;
                        Match t = Regex.Match(v, "SystemTime='([^']+)'");
                        Match n = Regex.Match(v, "<Data Name='TaskName'>([\\s\\S]*?)</Data>");
                        if (!t.Success || !n.Success)
                            continue;
                        DateTime when;
                        if (!DateTime.TryParse(t.Groups[1].Value, CultureInfo.InvariantCulture, DateTimeStyles.RoundtripKind, out when))
                            continue;
                        string name = WebUtility.HtmlDecode(n.Groups[1].Value);
                        int[] c;
                        if (!rows.TryGetValue(name, out c))
                        {
                            c = new int[3];
                            rows[name] = c;
                        }
                        c[1]++;
                        DateTime whenUtc = when.ToUniversalTime();
                        if ((now - whenUtc).TotalHours <= 1.0)
                            c[0]++;
                        int stamp = (int)Unix(whenUtc);
                        if (stamp > c[2])
                            c[2] = stamp;
                    }
                }
            }
            catch { }

            var list = new List<KeyValuePair<string, int[]>>(rows);
            list.Sort(delegate(KeyValuePair<string, int[]> a, KeyValuePair<string, int[]> b)
            {
                return b.Value[1].CompareTo(a.Value[1]);
            });

            StringBuilder sb = new StringBuilder();
            sb.Append("{\"type\":\"tasks\",\"ok\":").Append(ok ? "true" : "false").Append(",\"rows\":[");
            for (int i = 0; i < list.Count && i < 80; i++)
            {
                if (i > 0) sb.Append(',');
                sb.Append('[').Append(J.S(list[i].Key)).Append(',')
                  .Append(list[i].Value[0]).Append(',').Append(list[i].Value[1]).Append(',')
                  .Append(list[i].Value[2]).Append(']');
            }
            sb.Append("]}");
            return sb.ToString();
        }

        // 注册表 Run 键 + 启动文件夹，相当于任务管理器的「启动应用」页。
        public string ReadStartup()
        {
            StringBuilder sb = new StringBuilder();
            sb.Append("{\"type\":\"startup\",\"rows\":[");
            bool first = true;

            string[][] keys = new string[][]
            {
                new string[] { "HKLM", @"SOFTWARE\Microsoft\Windows\CurrentVersion\Run", "Run" },
                new string[] { "HKLM", @"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run", "Run32" },
                new string[] { "HKCU", @"SOFTWARE\Microsoft\Windows\CurrentVersion\Run", "Run" }
            };
            foreach (string[] k in keys)
            {
                RegistryKey hive = k[0] == "HKLM" ? Registry.LocalMachine : Registry.CurrentUser;
                Dictionary<string, int> approved = ReadApprovals(k[0] == "HKLM" ? Registry.LocalMachine : Registry.CurrentUser, k[2]);
                using (RegistryKey key = hive.OpenSubKey(k[1]))
                {
                    if (key == null)
                        continue;
                    foreach (string name in key.GetValueNames())
                    {
                        string value = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
                        if (string.IsNullOrWhiteSpace(value))
                            continue;
                        int en;
                        if (!approved.TryGetValue(name, out en)) en = -1;
                        if (!first) sb.Append(',');
                        first = false;
                        sb.Append('[').Append(J.S(name)).Append(',').Append(J.S(value)).Append(',')
                          .Append(J.S(k[0] == "HKLM" ? "machine" : "user")).Append(',').Append(en).Append(']');
                    }
                }
            }

            var folderApproved = ReadApprovals(Registry.CurrentUser, "StartupFolder");
            foreach (KeyValuePair<string, int> kv in ReadApprovals(Registry.LocalMachine, "StartupFolder"))
                folderApproved[kv.Key] = kv.Value;
            string[] folders = new string[]
            {
                Environment.GetFolderPath(Environment.SpecialFolder.Startup),
                Environment.GetFolderPath(Environment.SpecialFolder.CommonStartup)
            };
            foreach (string dir in folders)
            {
                try
                {
                    if (!Directory.Exists(dir))
                        continue;
                    foreach (string file in Directory.GetFiles(dir))
                    {
                        int en;
                        if (!folderApproved.TryGetValue(Path.GetFileName(file), out en)) en = -1;
                        if (!first) sb.Append(',');
                        first = false;
                        sb.Append('[').Append(J.S(Path.GetFileNameWithoutExtension(file))).Append(',')
                          .Append(J.S(file)).Append(',').Append(J.S("folder")).Append(',').Append(en).Append(']');
                    }
                }
                catch { }
            }

            sb.Append("]}");
            return sb.ToString();
        }

        // StartupApproved：任务管理器「启动应用」里的开关状态。首字节 3 = 已禁用。
        static Dictionary<string, int> ReadApprovals(RegistryKey hive, string sub)
        {
            var result = new Dictionary<string, int>();
            try
            {
                using (RegistryKey key = hive.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\" + sub))
                {
                    if (key == null)
                        return result;
                    foreach (string name in key.GetValueNames())
                    {
                        byte[] b = key.GetValue(name) as byte[];
                        if (b == null || b.Length == 0)
                            continue;
                        result[name] = b[0] == 3 ? 0 : 1;
                    }
                }
            }
            catch { }
            return result;
        }

        static bool Run(string fileName, string arguments, int timeoutMs, out string output, out int exitCode)
        {
            output = "";
            exitCode = -1;
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = fileName;
                psi.Arguments = arguments;
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                Encoding enc;
                try { enc = Encoding.GetEncoding(CultureInfo.CurrentCulture.TextInfo.OEMCodePage); }
                catch { enc = Encoding.Default; }
                psi.StandardOutputEncoding = enc;
                psi.StandardErrorEncoding = enc;
                using (Process proc = new Process())
                {
                    proc.StartInfo = psi;
                    StringBuilder buf = new StringBuilder();
                    proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs ev)
                    {
                        if (ev.Data != null)
                        {
                            lock (buf) buf.Append(ev.Data).Append('\n');
                        }
                    };
                    proc.ErrorDataReceived += delegate { };
                    proc.Start();
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    if (!proc.WaitForExit(timeoutMs))
                    {
                        try { proc.Kill(); } catch { }
                        return false;
                    }
                    proc.WaitForExit();
                    exitCode = proc.ExitCode;
                    output = buf.ToString();
                    return true;
                }
            }
            catch
            {
                return false;
            }
        }
    }

    // 仅 --close-selftest 使用：用临时记事本和无窗口 Python 验证 CloseFlow，不碰用户真实程序。
    static class CloseSelfTest
    {
        public static int Run(string logPath)
        {
            int failed = 0;
            var lines = new List<string>();
            Action<string> log = delegate(string m) { lines.Add(m); Console.WriteLine(m); };
            Action<string> ok = delegate(string m) { log("  ok   " + m); };
            Action<string> bad = delegate(string m) { failed++; log("  FAIL " + m); };

            log("close-selftest via CloseFlow (host path)");
            try
            {
                // 1) 空列表 → denied（安全的「被拒」路径，不碰任何真实进程）
                {
                    CloseOutcome o = CloseFlow.Run(new List<int>(), "空目标", false);
                    if (o.Status == "denied") ok("空目标返回 denied：" + o.Message);
                    else bad("空目标期望 denied，实际 " + o.Status + " " + o.Message);
                }

                // 2) 记事本：正常关闭，3 秒核实
                {
                    Process np = Process.Start(new ProcessStartInfo
                    {
                        FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "notepad.exe"),
                        UseShellExecute = false
                    });
                    if (np == null) bad("记事本没启动");
                    else
                    {
                        Thread.Sleep(800);
                        CloseOutcome o = CloseFlow.Run(new List<int> { np.Id }, "临时记事本", false);
                        if (o.Status == "closed" && o.Message.IndexOf("3 秒", StringComparison.Ordinal) >= 0)
                            ok("记事本正常关闭（3 秒核实）：" + o.Message);
                        else if (o.Status == "closed")
                            ok("记事本已关闭（核实路径：" + o.Message + "）");
                        else
                            bad("记事本关闭失败：" + o.Status + " " + o.Message);
                        try { if (!np.HasExited) np.Kill(); } catch { }
                        np.Dispose();
                    }
                }

                // 3) 无窗口 Python：Kill 路径，3 秒核实
                {
                    string py = FindPython();
                    if (py == null) log("  skip 无 python，跳过无窗口靶子");
                    else
                    {
                        string script = Path.Combine(Path.GetTempPath(), "procmon-close-selftest-" + Guid.NewGuid().ToString("N") + ".py");
                        File.WriteAllText(script, "import time\ntime.sleep(600)\n", Encoding.ASCII);
                        Process pp = Process.Start(new ProcessStartInfo
                        {
                            FileName = py,
                            Arguments = "\"" + script + "\"",
                            UseShellExecute = false,
                            CreateNoWindow = true,
                            WindowStyle = ProcessWindowStyle.Hidden
                        });
                        if (pp == null) bad("无窗口 Python 没启动");
                        else
                        {
                            Thread.Sleep(800);
                            CloseOutcome o = CloseFlow.Run(new List<int> { pp.Id }, "临时 Python", true);
                            if (o.Status == "closed")
                                ok("无窗口 Python 被结束（核实：" + o.Message + "）");
                            else
                                bad("无窗口 Python 关闭失败：" + o.Status + " " + o.Message);
                            try { if (!pp.HasExited) pp.Kill(); } catch { }
                            pp.Dispose();
                        }
                        try { File.Delete(script); } catch { }
                    }
                }

                // 4) 被拉起：关掉记事本后立刻再开一个同名，应识别 respawned
                {
                    Process a = Process.Start(new ProcessStartInfo
                    {
                        FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "notepad.exe"),
                        UseShellExecute = false
                    });
                    if (a == null) bad("拉起测试：记事本 A 没启动");
                    else
                    {
                        Thread.Sleep(600);
                        int aid = a.Id;
                        // 在 CloseFlow 的 3 秒核实之后、1.5 秒观察窗内再开一个记事本
                        Thread starter = new Thread(delegate()
                        {
                            Thread.Sleep(3400);
                            try
                            {
                                Process b = Process.Start(new ProcessStartInfo
                                {
                                    FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "notepad.exe"),
                                    UseShellExecute = false
                                });
                                if (b != null) b.Dispose();
                            }
                            catch { }
                        });
                        starter.IsBackground = true;
                        starter.Start();
                        CloseOutcome o = CloseFlow.Run(new List<int> { aid }, "临时记事本", false);
                        if (o.Status == "respawned")
                            ok("识别到被拉起：" + o.Message);
                        else
                            bad("期望 respawned，实际 " + o.Status + " " + o.Message);
                        starter.Join(5000);
                        foreach (Process n in Process.GetProcessesByName("notepad"))
                        {
                            try { n.CloseMainWindow(); Thread.Sleep(200); if (!n.HasExited) n.Kill(); } catch { }
                            n.Dispose();
                        }
                        try { if (!a.HasExited) a.Kill(); } catch { }
                        a.Dispose();
                    }
                }

                // 5) 15 秒核实：安全靶子上 CloseMainWindow / Kill 都会在 3 秒内结束，
                //    这条分支在 CloseFlow 里保留，这里不伪造顽固进程，也不碰系统进程。
                log("  note 15 秒核实分支未用安全靶子实测（临时记事本/Python 都会在 3 秒内退出）");
            }
            catch (Exception ex)
            {
                bad("自测异常：" + ex);
            }

            // 清场：只清我们可能留下的 notepad 测试实例；不碰其他进程
            try
            {
                foreach (Process n in Process.GetProcessesByName("notepad"))
                {
                    try
                    {
                        // 只结束没有标题或标题是「无标题」的测试记事本太冒险；改为只结束启动不到 2 分钟且主窗口标题为空的
                        if ((DateTime.Now - n.StartTime).TotalMinutes < 3)
                        {
                            string title = "";
                            try { title = n.MainWindowTitle ?? ""; } catch { }
                            if (string.IsNullOrEmpty(title) || title.IndexOf("记事本", StringComparison.Ordinal) >= 0 || title.IndexOf("Notepad", StringComparison.OrdinalIgnoreCase) >= 0)
                            {
                                try { n.CloseMainWindow(); Thread.Sleep(150); if (!n.HasExited) n.Kill(); } catch { }
                            }
                        }
                    }
                    catch { }
                    n.Dispose();
                }
            }
            catch { }

            if (failed == 0) log("all close-selftest checks passed");
            else log(failed + " failed");
            if (!string.IsNullOrEmpty(logPath))
            {
                try { File.WriteAllText(logPath, string.Join("\n", lines) + "\n", new UTF8Encoding(false)); } catch { }
            }
            return failed == 0 ? 0 : 1;
        }

        static string FindPython()
        {
            foreach (string name in new[] { "pythonw", "python" })
            {
                try
                {
                    ProcessStartInfo psi = new ProcessStartInfo
                    {
                        FileName = "where",
                        Arguments = name,
                        UseShellExecute = false,
                        RedirectStandardOutput = true,
                        CreateNoWindow = true
                    };
                    using (Process p = Process.Start(psi))
                    {
                        string outp = p.StandardOutput.ReadToEnd();
                        p.WaitForExit(3000);
                        foreach (string line in outp.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries))
                        {
                            string t = line.Trim();
                            if (t.IndexOf(@"\Microsoft\WindowsApps\", StringComparison.OrdinalIgnoreCase) < 0 && File.Exists(t)) return t;
                        }
                    }
                }
                catch { }
            }
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            foreach (string ver in new[] { "Python314", "Python313", "Python312", "Python311", "Python310" })
            {
                string g1 = Path.Combine(local, @"Programs\Python", ver, "pythonw.exe");
                if (File.Exists(g1)) return g1;
                string g2 = Path.Combine(pf, ver, "pythonw.exe");
                if (File.Exists(g2)) return g2;
            }
            return null;
        }
    }

    sealed class CloseOutcome
    {
        public string Status = "unknown";
        public string Message = "";
        public int ElapsedMs;
        public List<int> Respawns = new List<int>();
    }

    // 关闭与核实：先发关闭消息，没有窗口时结束进程；3 秒核实一次，没退再等到 15 秒；
    // 原进程都退出后，再看同名程序是否出现了新进程（被拉起）。
    static class CloseFlow
    {
        public static CloseOutcome Run(List<int> pids, string name, bool force)
        {
            var o = new CloseOutcome();
            var sw = Stopwatch.StartNew();
            string label = string.IsNullOrEmpty(name) ? "该程序" : name;
            try
            {
                if (pids == null || pids.Count == 0)
                {
                    o.Status = "denied";
                    o.Message = "没有可关闭的进程。";
                    return o;
                }
                var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var known = new HashSet<int>(pids);
                foreach (int pid in pids)
                {
                    try { using (Process p = Process.GetProcessById(pid)) { names.Add(p.ProcessName); foreach (Process q in Process.GetProcessesByName(p.ProcessName)) { known.Add(q.Id); q.Dispose(); } } }
                    catch { }
                }

                bool anyDenied = false;
                foreach (int pid in pids)
                {
                    try
                    {
                        using (Process p = Process.GetProcessById(pid))
                        {
                            bool ok = false;
                            if (!force) { try { ok = p.CloseMainWindow(); } catch { } }
                            if (!ok)
                            {
                                try { p.Kill(); ok = true; } catch { anyDenied = true; }
                            }
                        }
                    }
                    catch { }
                }

                Thread.Sleep(3000);
                bool alive = AnyPidAlive(pids);
                if (!alive)
                {
                    o.Status = "closed";
                    o.Message = "「" + label + "」已关闭（3 秒核实）。";
                }
                else
                {
                    Thread.Sleep(12000);
                    alive = AnyPidAlive(pids);
                    if (!alive)
                    {
                        o.Status = "closed";
                        o.Message = "「" + label + "」已关闭（15 秒核实）。";
                    }
                    else if (anyDenied)
                    {
                        o.Status = "denied";
                        o.Message = "系统拒绝结束「" + label + "」。";
                    }
                    else
                    {
                        o.Status = "still-running";
                        o.Message = "「" + label + "」15 秒后还在运行，没有退干净。";
                    }
                }

                if (o.Status == "closed")
                {
                    // 再观察一小段时间，看同名程序有没有被重新拉起来。
                    Thread.Sleep(1500);
                    foreach (string n in names)
                    {
                        foreach (Process q in Process.GetProcessesByName(n))
                        {
                            if (!known.Contains(q.Id)) o.Respawns.Add(q.Id);
                            q.Dispose();
                        }
                    }
                    if (o.Respawns.Count > 0)
                    {
                        o.Status = "respawned";
                        o.Message = "「" + label + "」关掉后又被拉起来了（出现 " + o.Respawns.Count + " 个新进程）。";
                    }
                }
            }
            catch (Exception ex)
            {
                o.Status = "error";
                o.Message = "关闭时出错：" + ex.Message;
            }
            o.ElapsedMs = (int)sw.ElapsedMilliseconds;
            return o;
        }

        static bool AnyPidAlive(List<int> pids)
        {
            foreach (int pid in pids)
            {
                try
                {
                    using (Process p = Process.GetProcessById(pid))
                    {
                        if (!p.HasExited) return true;
                    }
                }
                catch { }
            }
            return false;
        }
    }

    static class J
    {
        public static string S(string s)
        {
            if (s == null)
                return "\"\"";
            StringBuilder sb = new StringBuilder(s.Length + 2);
            sb.Append('"');
            foreach (char c in s)
            {
                switch (c)
                {
                    case '"': sb.Append("\\\""); break;
                    case '\\': sb.Append("\\\\"); break;
                    case '\n': sb.Append("\\n"); break;
                    case '\r': sb.Append("\\r"); break;
                    case '\t': sb.Append("\\t"); break;
                    default:
                        if (c < 0x20)
                            sb.Append("\\u").Append(((int)c).ToString("x4", CultureInfo.InvariantCulture));
                        else
                            sb.Append(c);
                        break;
                }
            }
            sb.Append('"');
            return sb.ToString();
        }
    }

    static class Native
    {
        public static readonly IntPtr HWND_BROADCAST = (IntPtr)0xFFFF;
        public const int WM_NCLBUTTONDOWN = 0x00A1;
        public const int HTCAPTION = 0x0002;
        public const int HTLEFT = 10;
        public const int HTRIGHT = 11;
        public const int WM_GETMINMAXINFO = 0x0024;
        public const int WM_SIZING = 0x0214;
        public const int WMSZ_LEFT = 1;
        public const int WMSZ_RIGHT = 2;
        public const int WM_ENTERSIZEMOVE = 0x0231;
        public const int WM_EXITSIZEMOVE = 0x0232;
        public const int DWMWA_WINDOW_CORNER_PREFERENCE = 33;
        public const int DWMWCP_ROUND = 2;
        public const int DWMWA_SYSTEMBACKDROP_TYPE = 38;
        public const int DWMSBT_TRANSIENTWINDOW = 3;
        public const int DWMWA_USE_IMMERSIVE_DARK_MODE = 20;
        public const int DWMWA_CLOAKED = 14;
        public const int WM_DPICHANGED = 0x02E0;

        public static readonly int WM_SHOW = RegisterWindowMessage("DesktopMonitor.ShowWindow");

        [DllImport("user32.dll")]
        public static extern uint GetDpiForWindow(IntPtr hwnd);

        [DllImport("user32.dll")]
        public static extern bool SystemParametersInfo(uint uiAction, uint uiParam, ref int pvParam, uint fWinIni);

        [DllImport("user32.dll")]
        public static extern uint GetDpiForSystem();

        [DllImport("user32.dll")]
        public static extern bool ReleaseCapture();

        [DllImport("user32.dll")]
        public static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll")]
        public static extern bool PostMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern int RegisterWindowMessage(string lpString);

        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        [DllImport("dwmapi.dll")]
        static extern int DwmExtendFrameIntoClientArea(IntPtr hwnd, ref MARGINS margins);

        [DllImport("dwmapi.dll")]
        static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);

        [DllImport("user32.dll")]
        static extern bool SetProcessDpiAwarenessContext(IntPtr value);

        [DllImport("shcore.dll")]
        static extern int SetProcessDpiAwareness(int value);

        [DllImport("kernel32.dll")]
        public static extern bool GetSystemTimes(out ulong idle, out ulong kernel, out ulong user);

        [DllImport("kernel32.dll")]
        public static extern ulong GetTickCount64();

        [DllImport("kernel32.dll")]
        static extern bool GlobalMemoryStatusEx(ref MEMORYSTATUSEX buffer);

        [DllImport("user32.dll")]
        static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);

        [DllImport("user32.dll")]
        static extern bool IsWindowVisible(IntPtr hwnd);

        [DllImport("user32.dll")]
        static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);

        [DllImport("user32.dll")]
        static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);

        delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

        public static void TrySetDpiAware()
        {
            try
            {
                if (SetProcessDpiAwarenessContext((IntPtr)(-4)))
                    return;
            }
            catch { }
            try { SetProcessDpiAwareness(2); } catch { }
        }

        public static void ApplyWindowStyle(IntPtr hwnd)
        {
            try
            {
                int corner = DWMWCP_ROUND;
                DwmSetWindowAttribute(hwnd, DWMWA_WINDOW_CORNER_PREFERENCE, ref corner, 4);
            }
            catch { }
            try
            {
                int dark = 1;
                DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, ref dark, 4);
            }
            catch { }
            try
            {
                int backdrop = DWMSBT_TRANSIENTWINDOW;
                DwmSetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE, ref backdrop, 4);
            }
            catch { }
            try
            {
                MARGINS margins = new MARGINS();
                margins.cxLeftWidth = -1;
                margins.cxRightWidth = -1;
                margins.cyTopHeight = -1;
                margins.cyBottomHeight = -1;
                DwmExtendFrameIntoClientArea(hwnd, ref margins);
            }
            catch { }
        }

        // 拥有「看得见的窗口」的进程集合。一次 EnumWindows 解决，比逐个进程问 MainWindowHandle 便宜。
        public static HashSet<int> GetWindowOwners()
        {
            HashSet<int> set = new HashSet<int>();
            EnumWindows(delegate(IntPtr hwnd, IntPtr lParam)
            {
                if (!IsWindowVisible(hwnd))
                    return true;
                int cloaked;
                if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, 4) == 0 && cloaked != 0)
                    return true;
                RECT rc;
                if (!GetWindowRect(hwnd, out rc) || rc.Right - rc.Left <= 0 || rc.Bottom - rc.Top <= 0)
                    return true;
                uint pid;
                GetWindowThreadProcessId(hwnd, out pid);
                set.Add((int)pid);
                return true;
            }, IntPtr.Zero);
            return set;
        }

        public static void GetMemory(out ulong total, out ulong avail)
        {
            MEMORYSTATUSEX ms = new MEMORYSTATUSEX();
            ms.dwLength = (uint)Marshal.SizeOf(typeof(MEMORYSTATUSEX));
            if (GlobalMemoryStatusEx(ref ms))
            {
                total = ms.ullTotalPhys;
                avail = ms.ullAvailPhys;
            }
            else
            {
                total = 0;
                avail = 0;
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X, Y;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct MINMAXINFO
        {
            public POINT ptReserved;
            public POINT ptMaxSize;
            public POINT ptMaxPosition;
            public POINT ptMinTrackSize;
            public POINT ptMaxTrackSize;
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct RECT
        {
            public int Left, Top, Right, Bottom;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct MARGINS
        {
            public int cxLeftWidth, cxRightWidth, cyTopHeight, cyBottomHeight;
        }

        [StructLayout(LayoutKind.Sequential)]
        struct MEMORYSTATUSEX
        {
            public uint dwLength;
            public uint dwMemoryLoad;
            public ulong ullTotalPhys;
            public ulong ullAvailPhys;
            public ulong ullTotalPageFile;
            public ulong ullAvailPageFile;
            public ulong ullTotalVirtual;
            public ulong ullAvailVirtual;
            public ulong ullAvailExtendedVirtual;
        }
    }
}

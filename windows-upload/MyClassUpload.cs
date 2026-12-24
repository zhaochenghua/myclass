using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Pipes;
using System.Net;
using System.Net.Security;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("MyClass 课件上传插件")]
[assembly: AssemblyDescription("Windows 资源管理器右键一键上传课件到 MyClass 投屏平台")]
[assembly: AssemblyProduct("MyClass 课件上传")]
[assembly: AssemblyVersion("1.0.2.0")]
[assembly: AssemblyFileVersion("1.0.2.0")]

namespace MyClassUpload
{
    static class Program
    {
        public const string Version = "1.0.2";
        public const string AppTitle = "MyClass 课件上传";
        public const string DefaultInternalServer = "http://10.30.13.1/myclass";
        public const string DefaultExternalServer = "https://myclass.imst.xyz/myclass";
        public const string RegistryShellKey = @"Software\Classes\*\shell\MyClassUpload";
        public const string OpenWithAppKey = @"Software\Classes\Applications\myclass-upload.exe";
        public const string UninstallKey = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\MyClassUpload";

        public static readonly HashSet<string> SupportedExtensions = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            ".pdf", ".ppt", ".pptx", ".doc", ".docx", ".zip", ".html", ".htm",
            ".mp4", ".mov", ".avi", ".webm", ".mkv", ".3gp",
            ".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp"
        };

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        public static string InstallDir
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MyClassUpload"); }
        }

        public static string InstalledExePath
        {
            get { return Path.Combine(InstallDir, "myclass-upload.exe"); }
        }

        public static string ConfigDir
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MyClassUpload"); }
        }

        public static string ConfigPath
        {
            get { return Path.Combine(ConfigDir, "config.json"); }
        }

        public static string LogPath
        {
            get { return Path.Combine(ConfigDir, "upload.log"); }
        }

        public static string SendToShortcutPath
        {
            get
            {
                string sendTo = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Microsoft\Windows\SendTo");
                return Path.Combine(sendTo, "上传到 MyClass 课件库.lnk");
            }
        }

        public static string StartMenuShortcutPath
        {
            get
            {
                string programs = Environment.GetFolderPath(Environment.SpecialFolder.Programs);
                return Path.Combine(programs, "MyClass 课件上传.lnk");
            }
        }

        [STAThread]
        static int Main(string[] args)
        {
            try { SetProcessDPIAware(); } catch { }
            ConfigureTls();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            List<string> files = new List<string>();
            bool doInstall = false;
            bool doUninstall = false;
            bool doLogin = false;
            bool doLogout = false;
            bool doHelp = false;
            bool share = false;
            bool skipAggregate = false;

            foreach (string raw in args)
            {
                if (string.IsNullOrWhiteSpace(raw)) continue;
                string arg = raw.Trim();
                if (arg.Equals("--install", StringComparison.OrdinalIgnoreCase)) doInstall = true;
                else if (arg.Equals("--uninstall", StringComparison.OrdinalIgnoreCase)) doUninstall = true;
                else if (arg.Equals("--login", StringComparison.OrdinalIgnoreCase)) doLogin = true;
                else if (arg.Equals("--logout", StringComparison.OrdinalIgnoreCase)) doLogout = true;
                else if (arg.Equals("--share", StringComparison.OrdinalIgnoreCase)) share = true;
                else if (arg.Equals("--no-aggregate", StringComparison.OrdinalIgnoreCase)) skipAggregate = true;
                else if (arg.Equals("--help", StringComparison.OrdinalIgnoreCase) || arg.Equals("-h", StringComparison.OrdinalIgnoreCase) || arg.Equals("/?")) doHelp = true;
                else if (arg.Equals("--version", StringComparison.OrdinalIgnoreCase) || arg.Equals("-v", StringComparison.OrdinalIgnoreCase))
                {
                    Console.WriteLine("myclass-upload " + Version);
                    return 0;
                }
                else
                {
                    files.Add(arg);
                }
            }

            if (doHelp)
            {
                Console.WriteLine("MyClass 课件上传插件 v" + Version);
                Console.WriteLine("用法: myclass-upload.exe [文件路径...]");
                Console.WriteLine("  无参数直接运行   打开安装/设置窗口，自动注册右键菜单");
                Console.WriteLine("  --install        静默安装并注册右键菜单");
                Console.WriteLine("  --uninstall      卸载右键菜单与快捷方式");
                Console.WriteLine("  --login          打开登录设置窗口");
                Console.WriteLine("  --logout         清除本机保存的登录凭证");
                return 0;
            }

            if (doInstall)
            {
                try
                {
                    Installer.Install();
                    return 0;
                }
                catch (Exception ex)
                {
                    MessageBox.Show("安装失败：" + ex.Message, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
            }

            if (doUninstall)
            {
                try
                {
                    Installer.UninstallAll();
                    MessageBox.Show("已卸载 MyClass 课件上传插件，右键菜单、打开方式、快捷方式和程序文件将一并移除。", AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    Installer.ScheduleInstallDirRemoval();
                    return 0;
                }
                catch (Exception ex)
                {
                    MessageBox.Show("卸载失败：" + ex.Message, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
            }

            if (doLogout)
            {
                ConfigStore.ClearToken();
                MessageBox.Show("已清除本机保存的 MyClass 登录信息。", AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Information);
                return 0;
            }

            if (doLogin)
            {
                ConfigData cfg = ConfigStore.Load();
                using (LoginForm form = new LoginForm(cfg, null))
                {
                    form.ShowDialog();
                }
                return 0;
            }

            // 带文件参数：说明是右键菜单 / 发送到 / 拖拽到图标触发
            if (files.Count > 0)
            {
                List<string> batch = skipAggregate ? files : BatchAggregator.CollectOrForward(files);
                if (batch == null) return 0; // 已转发给主批次实例
                RunUploadFlow(batch, share);
                return 0;
            }

            // 无参数双击运行：自动确保已安装右键菜单，并打开主控制面板（支持登录、拖拽上传、选择文件、卸载）
            bool justInstalled = false;
            string installError = null;
            try
            {
                justInstalled = Installer.EnsureInstalled();
            }
            catch (Exception ex)
            {
                installError = ex.Message;
                Log("自动安装失败: " + ex.Message);
            }

            Application.Run(new ManagerForm(justInstalled, installError));
            return 0;
        }

        public static void RunUploadFlow(List<string> rawPaths, bool share)
        {
            List<string> validFiles = new List<string>();
            List<string> skipped = new List<string>();
            HashSet<string> seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (string raw in rawPaths)
            {
                string path = raw;
                if (string.IsNullOrWhiteSpace(path)) continue;
                try { path = Path.GetFullPath(path); } catch { }
                if (!seen.Add(path)) continue;
                if (!File.Exists(path))
                {
                    skipped.Add(Path.GetFileName(path) + "（不存在或为文件夹）");
                    continue;
                }
                string ext = Path.GetExtension(path);
                if (!SupportedExtensions.Contains(ext))
                {
                    skipped.Add(Path.GetFileName(path) + "（不支持的格式）");
                    continue;
                }
                validFiles.Add(path);
            }

            if (validFiles.Count == 0)
            {
                string msg = "没有可上传的课件文件。\n\n支持格式：PDF、PPT/PPTX、DOC/DOCX、ZIP、HTML、图片、视频。";
                if (skipped.Count > 0) msg += "\n\n已跳过：\n• " + string.Join("\n• ", skipped.ToArray());
                MessageBox.Show(msg, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            ConfigData cfg = ConfigStore.Load();
            if (!cfg.HasAnyToken() || string.IsNullOrWhiteSpace(cfg.Server))
            {
                using (LoginForm login = new LoginForm(cfg, null))
                {
                    if (login.ShowDialog() != DialogResult.OK) return;
                    cfg = login.SavedConfig;
                }
            }

            using (UploadForm uploader = new UploadForm(cfg, validFiles, skipped, share))
            {
                uploader.ShowDialog();
            }
        }

        public static void ConfigureTls()
        {
            try
            {
                // 3072 = TLS 1.2, 12288 = TLS 1.3 (on supported OS)
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;
            }
            catch
            {
                try { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; } catch { }
            }
            ServicePointManager.Expect100Continue = false;
            ServicePointManager.ServerCertificateValidationCallback = ValidateCertificate;
        }

        private static bool ValidateCertificate(object sender, X509Certificate cert, X509Chain chain, SslPolicyErrors errors)
        {
            if (errors == SslPolicyErrors.None) return true;
            HttpWebRequest req = sender as HttpWebRequest;
            if (req != null && IsLanHost(req.RequestUri.Host)) return true;
            return false;
        }

        public static bool IsLanHost(string host)
        {
            if (string.IsNullOrEmpty(host)) return false;
            string h = host.Trim().ToLowerInvariant();
            if (h == "localhost" || h == "127.0.0.1" || h.EndsWith(".local")) return true;
            if (h.StartsWith("10.") || h.StartsWith("192.168.")) return true;
            if (h.StartsWith("172."))
            {
                string[] parts = h.Split('.');
                int second;
                if (parts.Length >= 2 && int.TryParse(parts[1], out second) && second >= 16 && second <= 31) return true;
            }
            return false;
        }

        public static void Log(string text)
        {
            try
            {
                Directory.CreateDirectory(ConfigDir);
                File.AppendAllText(LogPath, "[" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + "] " + text + Environment.NewLine, Encoding.UTF8);
            }
            catch { }
        }

        public static string FormatSize(long bytes)
        {
            double size = Math.Max(0, bytes);
            string[] units = { "B", "KB", "MB", "GB" };
            int idx = 0;
            while (size >= 1024 && idx < units.Length - 1)
            {
                size /= 1024.0;
                idx++;
            }
            return idx == 0 ? ((long)size + " B") : (size.ToString("0.0") + " " + units[idx]);
        }

        public static Icon AppIcon()
        {
            try
            {
                return Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location);
            }
            catch
            {
                return SystemIcons.Application;
            }
        }
    }

    // --------------------------------------------------------------------------
    // 多选文件聚合器：Explorer 右键多选时每个文件会拉起一个进程，通过本地 NamedPipe
    // 在 280ms 内合并成同一次批量上传，只弹一个进度窗口。
    // --------------------------------------------------------------------------
    static class BatchAggregator
    {
        private static string PipeName()
        {
            string user = Environment.UserName ?? "user";
            StringBuilder sb = new StringBuilder("MyClassUploadPipe_");
            foreach (char c in user)
            {
                if (char.IsLetterOrDigit(c)) sb.Append(c);
            }
            return sb.ToString();
        }

        public static List<string> CollectOrForward(List<string> initialFiles)
        {
            string pipeName = PipeName();
            string mutexName = "Local\\" + pipeName + "_Mutex";
            bool createdNew = false;
            Mutex mutex = null;
            try
            {
                mutex = new Mutex(true, mutexName, out createdNew);
            }
            catch
            {
                return initialFiles;
            }

            if (!createdNew)
            {
                try { mutex.Close(); } catch { }
                if (TrySendToLeader(pipeName, initialFiles)) return null;
                return initialFiles;
            }

            List<string> collected = new List<string>(initialFiles);
            ManualResetEvent stopEvent = new ManualResetEvent(false);
            int lastReceivedTick = Environment.TickCount;

            Thread listener = new Thread(delegate()
            {
                while (!stopEvent.WaitOne(0))
                {
                    try
                    {
                        using (NamedPipeServerStream server = new NamedPipeServerStream(pipeName, PipeDirection.In, 8, PipeTransmissionMode.Byte, PipeOptions.Asynchronous))
                        {
                            IAsyncResult ar = server.BeginWaitForConnection(null, null);
                            int signaled = WaitHandle.WaitAny(new WaitHandle[] { ar.AsyncWaitHandle, stopEvent });
                            if (signaled != 0) break;
                            server.EndWaitForConnection(ar);
                            using (StreamReader reader = new StreamReader(server, Encoding.UTF8))
                            {
                                string line;
                                while ((line = reader.ReadLine()) != null)
                                {
                                    if (!string.IsNullOrWhiteSpace(line))
                                    {
                                        lock (collected) { collected.Add(line.Trim()); }
                                        Interlocked.Exchange(ref lastReceivedTick, Environment.TickCount);
                                    }
                                }
                            }
                        }
                    }
                    catch
                    {
                        break;
                    }
                }
            });
            listener.IsBackground = true;
            listener.Start();

            // 最多等待 260ms 收集同一批多选文件（若持续有新文件进来，顺延最多到 1.2s）
            int startTick = Environment.TickCount;
            while (true)
            {
                Thread.Sleep(50);
                int now = Environment.TickCount;
                int last = Thread.VolatileRead(ref lastReceivedTick);
                if (unchecked(now - last) >= 260 || unchecked(now - startTick) >= 1200) break;
            }

            stopEvent.Set();
            try { mutex.ReleaseMutex(); } catch { }
            try { mutex.Close(); } catch { }
            return collected;
        }

        private static bool TrySendToLeader(string pipeName, List<string> files)
        {
            try
            {
                using (NamedPipeClientStream client = new NamedPipeClientStream(".", pipeName, PipeDirection.Out))
                {
                    client.Connect(300);
                    using (StreamWriter writer = new StreamWriter(client, Encoding.UTF8))
                    {
                        foreach (string f in files) writer.WriteLine(f);
                        writer.Flush();
                    }
                }
                return true;
            }
            catch
            {
                return false;
            }
        }
    }

    // --------------------------------------------------------------------------
    // 安装与卸载（纯当前用户 HKCU，无需管理员权限，安装后立即生效）
    // --------------------------------------------------------------------------
    static class Installer
    {
        public static bool IsInstalled()
        {
            if (!File.Exists(Program.InstalledExePath)) return false;
            using (RegistryKey key = Registry.CurrentUser.OpenSubKey(Program.RegistryShellKey + @"\command"))
            {
                return key != null && key.GetValue(null) != null;
            }
        }

        public static bool IsOpenWithRegistered()
        {
            using (RegistryKey cmd = Registry.CurrentUser.OpenSubKey(Program.OpenWithAppKey + @"\shell\open\command"))
            using (RegistryKey types = Registry.CurrentUser.OpenSubKey(Program.OpenWithAppKey + @"\SupportedTypes"))
            {
                return cmd != null && cmd.GetValue(null) != null
                    && types != null && types.GetValue(".pdf") != null;
            }
        }

        public static bool EnsureInstalled()
        {
            string current = Path.GetFullPath(Assembly.GetExecutingAssembly().Location);
            string target = Path.GetFullPath(Program.InstalledExePath);
            bool already = IsInstalled();
            bool samePath = current.Equals(target, StringComparison.OrdinalIgnoreCase);
            if (!already || !samePath || !IsOpenWithRegistered())
            {
                Install();
                return !already;
            }
            return false;
        }

        public static void Install()
        {
            Directory.CreateDirectory(Program.InstallDir);
            string current = Path.GetFullPath(Assembly.GetExecutingAssembly().Location);
            string target = Path.GetFullPath(Program.InstalledExePath);
            if (!current.Equals(target, StringComparison.OrdinalIgnoreCase))
            {
                if (File.Exists(target))
                {
                    try
                    {
                        FileAttributes attrs = File.GetAttributes(target);
                        if ((attrs & FileAttributes.ReadOnly) != 0)
                        {
                            File.SetAttributes(target, attrs & ~FileAttributes.ReadOnly);
                        }
                    }
                    catch { }
                }
                File.Copy(current, target, true);
                try
                {
                    FileAttributes attrs = File.GetAttributes(target);
                    if ((attrs & FileAttributes.ReadOnly) != 0)
                    {
                        File.SetAttributes(target, attrs & ~FileAttributes.ReadOnly);
                    }
                }
                catch { }
            }

            // 1. 注册 Windows 资源管理器右键菜单（所有文件，多选自动聚合）
            using (RegistryKey shell = Registry.CurrentUser.CreateSubKey(Program.RegistryShellKey))
            {
                if (shell != null)
                {
                    shell.SetValue(null, "上传到 MyClass 课件库");
                    shell.SetValue("Icon", target + ",0");
                    shell.SetValue("MultiSelectModel", "Document");
                }
            }
            using (RegistryKey cmd = Registry.CurrentUser.CreateSubKey(Program.RegistryShellKey + @"\command"))
            {
                if (cmd != null)
                {
                    cmd.SetValue(null, "\"" + target + "\" \"%1\"");
                }
            }

            // 2. 注册到「打开方式」候选列表（按扩展名列出支持的文件类型）
            using (RegistryKey appKey = Registry.CurrentUser.CreateSubKey(Program.OpenWithAppKey))
            {
                if (appKey != null)
                {
                    appKey.SetValue("FriendlyAppName", Program.AppTitle);
                }
            }
            using (RegistryKey types = Registry.CurrentUser.CreateSubKey(Program.OpenWithAppKey + @"\SupportedTypes"))
            {
                if (types != null)
                {
                    foreach (string ext in Program.SupportedExtensions)
                    {
                        types.SetValue(ext, "");
                    }
                }
            }
            using (RegistryKey openCmd = Registry.CurrentUser.CreateSubKey(Program.OpenWithAppKey + @"\shell\open\command"))
            {
                if (openCmd != null)
                {
                    openCmd.SetValue(null, "\"" + target + "\" \"%1\"");
                }
            }

            // 3. 创建「发送到」快捷方式（Win10 / Win11 右键 -> 发送到 也支持一次多选）
            TryCreateShortcut(Program.SendToShortcutPath, target, "将选中课件一键上传到 MyClass 课件库");

            // 4. 创建开始菜单快捷方式（方便随时打开设置、切换账号或卸载）
            TryCreateShortcut(Program.StartMenuShortcutPath, target, "MyClass 课件上传插件设置与管理");

            // 5. 注册到 Windows「设置 -> 应用 -> 已安装的应用」，提供标准卸载入口
            using (RegistryKey uninstallKey = Registry.CurrentUser.CreateSubKey(Program.UninstallKey))
            {
                if (uninstallKey != null)
                {
                    uninstallKey.SetValue("DisplayName", Program.AppTitle + "插件");
                    uninstallKey.SetValue("DisplayVersion", Program.Version);
                    uninstallKey.SetValue("Publisher", "MyClass");
                    uninstallKey.SetValue("InstallLocation", Program.InstallDir);
                    uninstallKey.SetValue("DisplayIcon", target + ",0");
                    uninstallKey.SetValue("UninstallString", "\"" + target + "\" --uninstall");
                    uninstallKey.SetValue("NoModify", 1, RegistryValueKind.DWord);
                    uninstallKey.SetValue("NoRepair", 1, RegistryValueKind.DWord);
                }
            }
        }

        public static void Uninstall()
        {
            try { Registry.CurrentUser.DeleteSubKeyTree(Program.RegistryShellKey, false); } catch { }
            try { Registry.CurrentUser.DeleteSubKeyTree(Program.OpenWithAppKey, false); } catch { }
            try { if (File.Exists(Program.SendToShortcutPath)) File.Delete(Program.SendToShortcutPath); } catch { }
            try { if (File.Exists(Program.StartMenuShortcutPath)) File.Delete(Program.StartMenuShortcutPath); } catch { }
        }

        public static void UninstallAll()
        {
            Uninstall();
            try { Registry.CurrentUser.DeleteSubKeyTree(Program.UninstallKey, false); } catch { }
            try { if (Directory.Exists(Program.ConfigDir)) Directory.Delete(Program.ConfigDir, true); } catch { }
        }

        public static void ScheduleInstallDirRemoval()
        {
            try
            {
                string current = Path.GetFullPath(Assembly.GetExecutingAssembly().Location);
                string installDir = Path.GetFullPath(Program.InstallDir).TrimEnd('\\');
                string installedExe = Path.GetFullPath(Program.InstalledExePath);
                bool runningInstalled = current.Equals(installedExe, StringComparison.OrdinalIgnoreCase)
                    || current.StartsWith(installDir + "\\", StringComparison.OrdinalIgnoreCase);
                if (!runningInstalled || !Directory.Exists(installDir)) return;
                ProcessStartInfo psi = new ProcessStartInfo(
                    "cmd.exe",
                    "/c ping -n 3 127.0.0.1 >nul & rmdir /s /q \"" + installDir + "\"")
                {
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    WorkingDirectory = Path.GetTempPath()
                };
                Process.Start(psi);
            }
            catch { }
        }

        private static void TryCreateShortcut(string shortcutPath, string targetExe, string description)
        {
            try
            {
                string dir = Path.GetDirectoryName(shortcutPath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                Type shellType = Type.GetTypeFromProgID("WScript.Shell");
                if (shellType == null) return;
                object shell = Activator.CreateInstance(shellType);
                object shortcut = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
                Type scType = shortcut.GetType();
                scType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, shortcut, new object[] { targetExe });
                scType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, shortcut, new object[] { Path.GetDirectoryName(targetExe) });
                scType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, shortcut, new object[] { targetExe + ",0" });
                scType.InvokeMember("Description", BindingFlags.SetProperty, null, shortcut, new object[] { description });
                scType.InvokeMember("Save", BindingFlags.InvokeMethod, null, shortcut, null);
                Marshal.FinalReleaseComObject(shortcut);
                Marshal.FinalReleaseComObject(shell);
            }
            catch (Exception ex)
            {
                Program.Log("创建快捷方式失败: " + ex.Message);
            }
        }
    }

    // --------------------------------------------------------------------------
    // 配置存取（只存服务器地址、用户名与按服务器区分的 token，不保存明文密码）
    // --------------------------------------------------------------------------
    class ConfigData
    {
        public string Server { get; set; }
        public string Username { get; set; }
        public string Token { get; set; }
        public Dictionary<string, string> ServerTokens { get; set; }

        public bool HasAnyToken()
        {
            if (!string.IsNullOrWhiteSpace(Token)) return true;
            if (ServerTokens != null)
            {
                foreach (KeyValuePair<string, string> kv in ServerTokens)
                {
                    if (!string.IsNullOrWhiteSpace(kv.Value)) return true;
                }
            }
            return false;
        }

        public string GetTokenFor(string server)
        {
            if (!string.IsNullOrWhiteSpace(server) && ServerTokens != null)
            {
                string key = server.TrimEnd('/').ToLowerInvariant();
                string found;
                if (ServerTokens.TryGetValue(key, out found) && !string.IsNullOrWhiteSpace(found))
                {
                    return found;
                }
            }
            if (!string.IsNullOrWhiteSpace(Token) && !string.IsNullOrWhiteSpace(Server) && !string.IsNullOrWhiteSpace(server))
            {
                if (Server.TrimEnd('/').Equals(server.TrimEnd('/'), StringComparison.OrdinalIgnoreCase))
                {
                    return Token;
                }
            }
            return "";
        }

        public void SetTokenFor(string server, string token)
        {
            if (ServerTokens == null) ServerTokens = new Dictionary<string, string>();
            if (!string.IsNullOrWhiteSpace(server))
            {
                string key = server.TrimEnd('/').ToLowerInvariant();
                if (string.IsNullOrWhiteSpace(token)) ServerTokens.Remove(key);
                else ServerTokens[key] = token;
            }
            Token = token;
        }
    }

    static class ConfigStore
    {
        private static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer();

        public static ConfigData Load()
        {
            try
            {
                if (!File.Exists(Program.ConfigPath)) return new ConfigData();
                string json = File.ReadAllText(Program.ConfigPath, Encoding.UTF8);
                ConfigData data = Serializer.Deserialize<ConfigData>(json);
                return data ?? new ConfigData();
            }
            catch
            {
                return new ConfigData();
            }
        }

        public static void Save(ConfigData data)
        {
            try
            {
                Directory.CreateDirectory(Program.ConfigDir);
                string tmp = Program.ConfigPath + ".tmp";
                File.WriteAllText(tmp, Serializer.Serialize(data), Encoding.UTF8);
                if (File.Exists(Program.ConfigPath)) File.Delete(Program.ConfigPath);
                File.Move(tmp, Program.ConfigPath);
            }
            catch (Exception ex)
            {
                Program.Log("保存配置失败: " + ex.Message);
            }
        }

        public static void ClearToken()
        {
            ConfigData cfg = Load();
            cfg.Token = "";
            cfg.ServerTokens = new Dictionary<string, string>();
            Save(cfg);
        }
    }

    // --------------------------------------------------------------------------
    // HTTP 客户端（支持校内优先探测、流式 multipart 上传、取消与进度回调）
    // --------------------------------------------------------------------------
    class ApiException : Exception
    {
        public int StatusCode { get; private set; }
        public ApiException(string message, int statusCode) : base(message)
        {
            StatusCode = statusCode;
        }
    }

    static class MyClassApi
    {
        private static readonly JavaScriptSerializer Serializer = new JavaScriptSerializer();

        public static string NormalizeServer(string raw)
        {
            string s = (raw ?? "").Trim();
            if (string.IsNullOrEmpty(s)) throw new ApiException("请填写服务器地址", 0);
            if (!s.Contains("://")) s = "http://" + s;
            Uri uri;
            if (!Uri.TryCreate(s, UriKind.Absolute, out uri) || (uri.Scheme != "http" && uri.Scheme != "https"))
            {
                throw new ApiException("服务器地址格式不正确", 0);
            }
            return s.TrimEnd('/');
        }

        public static bool ProbeHealth(string server, int timeoutMs)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(server.TrimEnd('/') + "/health");
                req.Method = "GET";
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
                using (StreamReader reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                {
                    string body = reader.ReadToEnd();
                    return res.StatusCode == HttpStatusCode.OK && body.Contains("myclass");
                }
            }
            catch
            {
                return false;
            }
        }

        public static bool IsBuiltinServer(string server)
        {
            if (string.IsNullOrWhiteSpace(server)) return true;
            try
            {
                Uri uri = new Uri(NormalizeServer(server));
                string host = uri.Host.ToLowerInvariant();
                return host == "10.30.13.1" || host == "myclass.imst.xyz";
            }
            catch
            {
                return true;
            }
        }

        // 并发快速探测校内 HTTP / HTTPS（HTTP 优先，任意一方连通即立刻返回；校外环境最多等 timeoutMs）
        public static string ProbeInternalServer(int timeoutMs)
        {
            string httpUrl = Program.DefaultInternalServer;
            string httpsUrl = "https://10.30.13.1/myclass";
            bool httpOk = false;
            bool httpsOk = false;
            ManualResetEvent httpDone = new ManualResetEvent(false);
            ManualResetEvent httpsDone = new ManualResetEvent(false);

            ThreadPool.QueueUserWorkItem(delegate
            {
                try { httpOk = ProbeHealth(httpUrl, timeoutMs); }
                finally { httpDone.Set(); }
            });
            ThreadPool.QueueUserWorkItem(delegate
            {
                try { httpsOk = ProbeHealth(httpsUrl, timeoutMs); }
                finally { httpsDone.Set(); }
            });

            // 优先等 HTTP（校内正常情况 5-20ms 即返回）
            httpDone.WaitOne(timeoutMs + 100);
            if (httpOk) return httpUrl;

            // HTTP 不通时再看并发中的 HTTPS 结果（几乎无额外等待）
            httpsDone.WaitOne(Math.Max(100, timeoutMs));
            if (httpsOk) return httpsUrl;
            return null;
        }

        public static string AutoDetectServer()
        {
            string internalHit = ProbeInternalServer(1200);
            if (internalHit != null) return internalHit;
            if (ProbeHealth(Program.DefaultExternalServer, 2500)) return Program.DefaultExternalServer;
            return Program.DefaultInternalServer;
        }

        // 每次上传前调用：只要校内通畅一律优先走校内；只有校内不通时才临时切到校外
        public static string ResolveActiveServer(string configuredServer)
        {
            if (!IsBuiltinServer(configuredServer))
            {
                return NormalizeServer(configuredServer);
            }
            string internalHit = ProbeInternalServer(1200);
            if (internalHit != null) return internalHit;
            if (ProbeHealth(Program.DefaultExternalServer, 2500)) return Program.DefaultExternalServer;
            return !string.IsNullOrWhiteSpace(configuredServer) ? NormalizeServer(configuredServer) : Program.DefaultInternalServer;
        }

        public static string Login(string server, string username, string password)
        {
            string baseUrl = NormalizeServer(server);
            Dictionary<string, object> payload = new Dictionary<string, object>();
            payload["username"] = username;
            payload["password"] = password;
            Dictionary<string, object> result = PostJson(baseUrl + "/api/auth/login", payload, null, 15000);
            object tokenObj;
            if (result != null && result.TryGetValue("token", out tokenObj) && tokenObj != null && !string.IsNullOrEmpty(tokenObj.ToString()))
            {
                return tokenObj.ToString();
            }
            throw new ApiException("登录失败：服务器未返回有效登录凭证", 0);
        }

        public static Dictionary<string, object> UploadFile(
            string server,
            string token,
            string filePath,
            bool share,
            Action<long, long> onProgress,
            Func<bool> isCancelled,
            Action<HttpWebRequest> registerRequest)
        {
            string baseUrl = NormalizeServer(server);
            string fileName = Path.GetFileName(filePath);
            long fileSize = new FileInfo(filePath).Length;
            string boundary = "----MyClassWinUpload" + Guid.NewGuid().ToString("N");

            StringBuilder headBuilder = new StringBuilder();
            string nameB64 = Convert.ToBase64String(Encoding.UTF8.GetBytes(fileName));
            headBuilder.Append("--").Append(boundary).Append("\r\n");
            headBuilder.Append("Content-Disposition: form-data; name=\"displayNameBase64\"\r\n\r\n");
            headBuilder.Append(nameB64).Append("\r\n");
            headBuilder.Append("--").Append(boundary).Append("\r\n");
            headBuilder.Append("Content-Disposition: form-data; name=\"share\"\r\n\r\n");
            headBuilder.Append(share ? "true" : "false").Append("\r\n");
            headBuilder.Append("--").Append(boundary).Append("\r\n");
            headBuilder.Append("Content-Disposition: form-data; name=\"file\"; filename=\"").Append(fileName.Replace("\"", "_")).Append("\"\r\n");
            headBuilder.Append("Content-Type: application/octet-stream\r\n\r\n");

            byte[] headBytes = Encoding.UTF8.GetBytes(headBuilder.ToString());
            byte[] tailBytes = Encoding.UTF8.GetBytes("\r\n--" + boundary + "--\r\n");
            long totalLength = headBytes.Length + fileSize + tailBytes.Length;

            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(baseUrl + "/api/courseware");
            req.Method = "POST";
            req.Headers["Authorization"] = "Bearer " + token;
            req.Headers["X-Upload-Id"] = "win-" + Guid.NewGuid().ToString("N");
            req.ContentType = "multipart/form-data; boundary=" + boundary;
            req.ContentLength = totalLength;
            req.Accept = "application/json";
            req.AllowWriteStreamBuffering = false;
            req.Timeout = 30 * 60 * 1000;
            req.ReadWriteTimeout = 30 * 60 * 1000;
            req.KeepAlive = false;
            if (registerRequest != null) registerRequest(req);

            try
            {
                using (Stream reqStream = req.GetRequestStream())
                {
                    reqStream.Write(headBytes, 0, headBytes.Length);
                    byte[] buffer = new byte[512 * 1024];
                    long sent = 0;
                    using (FileStream fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                    {
                        int read;
                        while ((read = fs.Read(buffer, 0, buffer.Length)) > 0)
                        {
                            if (isCancelled != null && isCancelled())
                            {
                                try { req.Abort(); } catch { }
                                throw new OperationCanceledException("已取消上传");
                            }
                            reqStream.Write(buffer, 0, read);
                            sent += read;
                            if (onProgress != null) onProgress(sent, fileSize);
                        }
                    }
                    reqStream.Write(tailBytes, 0, tailBytes.Length);
                    reqStream.Flush();
                }

                return ReadJsonResponse(req);
            }
            catch (WebException ex)
            {
                if (isCancelled != null && isCancelled()) throw new OperationCanceledException("已取消上传");
                throw ToApiException(ex);
            }
        }

        private static Dictionary<string, object> PostJson(string url, object payload, string token, int timeoutMs)
        {
            byte[] body = Encoding.UTF8.GetBytes(Serializer.Serialize(payload));
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
            req.Method = "POST";
            req.ContentType = "application/json; charset=utf-8";
            req.Accept = "application/json";
            req.ContentLength = body.Length;
            req.Timeout = timeoutMs;
            req.ReadWriteTimeout = timeoutMs;
            req.KeepAlive = false;
            if (!string.IsNullOrEmpty(token)) req.Headers["Authorization"] = "Bearer " + token;
            try
            {
                using (Stream s = req.GetRequestStream()) s.Write(body, 0, body.Length);
                return ReadJsonResponse(req);
            }
            catch (WebException ex)
            {
                throw ToApiException(ex);
            }
        }

        private static Dictionary<string, object> ReadJsonResponse(HttpWebRequest req)
        {
            using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
            using (StreamReader reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
            {
                string text = reader.ReadToEnd();
                if (string.IsNullOrWhiteSpace(text)) return new Dictionary<string, object>();
                return Serializer.Deserialize<Dictionary<string, object>>(text);
            }
        }

        private static ApiException ToApiException(WebException ex)
        {
            HttpWebResponse res = ex.Response as HttpWebResponse;
            if (res != null)
            {
                int code = (int)res.StatusCode;
                string body = "";
                try
                {
                    using (StreamReader reader = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                    {
                        body = reader.ReadToEnd();
                    }
                }
                catch { }
                try
                {
                    Dictionary<string, object> obj = Serializer.Deserialize<Dictionary<string, object>>(body);
                    if (obj != null)
                    {
                        object errObj;
                        if (obj.TryGetValue("error", out errObj) && errObj != null) return new ApiException(errObj.ToString(), code);
                        if (obj.TryGetValue("message", out errObj) && errObj != null) return new ApiException(errObj.ToString(), code);
                    }
                }
                catch { }
                if (code == 401) return new ApiException("登录状态已过期，请重新登录", 401);
                return new ApiException("服务器返回错误（HTTP " + code + "）", code);
            }
            return new ApiException("无法连接服务器：" + ex.Message, 0);
        }
    }

    // --------------------------------------------------------------------------
    // 高 DPI 适配：启用 DPI 感知后，字号会按系统缩放自动放大，
    // 这里把按 96 DPI 设计的控件位置与尺寸按同一比例放大，避免文字裁切/重叠。
    // --------------------------------------------------------------------------
    static class UiScale
    {
        public static float Factor()
        {
            try
            {
                using (Graphics g = Graphics.FromHwnd(IntPtr.Zero))
                {
                    return g.DpiX / 96f;
                }
            }
            catch { return 1f; }
        }

        public static void Apply(Form form)
        {
            float f = Factor();
            if (f <= 1.05f) return;
            form.ClientSize = new Size(
                (int)Math.Round(form.ClientSize.Width * f),
                (int)Math.Round(form.ClientSize.Height * f));
            foreach (Control c in form.Controls) ScaleControl(c, f);
        }

        private static void ScaleControl(Control c, float f)
        {
            c.Bounds = new Rectangle(
                (int)Math.Round(c.Left * f),
                (int)Math.Round(c.Top * f),
                (int)Math.Round(c.Width * f),
                (int)Math.Round(c.Height * f));
            foreach (Control child in c.Controls) ScaleControl(child, f);
        }
    }

    // --------------------------------------------------------------------------
    // 窗口 1：登录与服务器设置
    // --------------------------------------------------------------------------
    class LoginForm : Form
    {
        private TextBox serverBox;
        private TextBox userBox;
        private TextBox passBox;
        private Label statusLabel;
        private Button loginBtn;
        private Button detectBtn;

        private readonly ConfigData baseConfig;
        public ConfigData SavedConfig { get; private set; }

        public LoginForm(ConfigData existing, string preferredServer)
        {
            baseConfig = existing ?? new ConfigData();
            Text = Program.AppTitle + " - 登录账号";
            Icon = Program.AppIcon();
            FormBorderStyle = FormBorderStyle.FixedDialog;
            AutoScaleMode = AutoScaleMode.None;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(440, 290);
            Font = new Font("Microsoft YaHei UI", 9.5f);
            BackColor = Color.White;

            string initialServer = !string.IsNullOrWhiteSpace(preferredServer)
                ? preferredServer
                : (!string.IsNullOrWhiteSpace(baseConfig.Server) ? baseConfig.Server : Program.DefaultInternalServer);

            Label lblServer = new Label { Text = "服务器地址：", Left = 24, Top = 22, Width = 92, Height = 24, AutoSize = false };
            serverBox = new TextBox
            {
                Left = 118, Top = 19, Width = 224, Height = 27,
                Text = initialServer
            };
            detectBtn = new Button { Text = "自动检测", Left = 348, Top = 17, Width = 70, Height = 27 };
            detectBtn.Click += delegate { RunAutoDetect(); };

            Label lblPreset = new Label
            {
                Text = "校内自动优先 http://10.30.13.1/myclass，校外自动切 https://myclass.imst.xyz/myclass",
                Left = 118, Top = 48, Width = 300, Height = 32,
                ForeColor = Color.FromArgb(100, 116, 139),
                Font = new Font("Microsoft YaHei UI", 8.2f)
            };

            Label lblUser = new Label { Text = "教师账号：", Left = 24, Top = 92, Width = 92, Height = 24, AutoSize = false };
            userBox = new TextBox
            {
                Left = 118, Top = 89, Width = 300, Height = 27,
                Text = baseConfig.Username != null ? baseConfig.Username : ""
            };

            Label lblPass = new Label { Text = "登录密码：", Left = 24, Top = 132, Width = 92, Height = 24, AutoSize = false };
            passBox = new TextBox { Left = 118, Top = 129, Width = 300, Height = 27, UseSystemPasswordChar = true };

            statusLabel = new Label
            {
                Text = "登录一次后将记住登录状态（不保存明文密码），以后右键一键上传。",
                Left = 24, Top = 170, Width = 394, Height = 44,
                ForeColor = Color.FromArgb(71, 85, 105),
                Font = new Font("Microsoft YaHei UI", 8.8f)
            };

            loginBtn = new Button
            {
                Text = "登录并保存",
                Left = 216, Top = 230, Width = 104, Height = 36,
                BackColor = Color.FromArgb(14, 165, 233),
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat
            };
            loginBtn.FlatAppearance.BorderSize = 0;
            loginBtn.Click += delegate { DoLogin(); };

            Button cancelBtn = new Button { Text = "取消", Left = 330, Top = 230, Width = 88, Height = 36 };
            cancelBtn.Click += delegate { DialogResult = DialogResult.Cancel; Close(); };

            AcceptButton = loginBtn;
            CancelButton = cancelBtn;

            Controls.AddRange(new Control[] { lblServer, serverBox, detectBtn, lblPreset, lblUser, userBox, lblPass, passBox, statusLabel, loginBtn, cancelBtn });
            UiScale.Apply(this);

            // 未指定服务器且当前配置属于默认校内/校外体系时，打开即快速探测（校内优先）
            if (string.IsNullOrWhiteSpace(preferredServer) && MyClassApi.IsBuiltinServer(baseConfig.Server))
            {
                Shown += delegate { RunAutoDetect(); };
            }
        }

        private void RunAutoDetect()
        {
            detectBtn.Enabled = false;
            statusLabel.ForeColor = Color.FromArgb(14, 116, 144);
            statusLabel.Text = "正在自动探测校内 / 校外服务器…";
            ThreadPool.QueueUserWorkItem(delegate
            {
                string found = MyClassApi.AutoDetectServer();
                if (!IsDisposed && IsHandleCreated)
                {
                    BeginInvoke((Action)delegate
                    {
                        serverBox.Text = found;
                        detectBtn.Enabled = true;
                        bool isExternal = found.IndexOf("imst.xyz", StringComparison.OrdinalIgnoreCase) >= 0;
                        statusLabel.ForeColor = Color.FromArgb(15, 118, 110);
                        statusLabel.Text = isExternal
                            ? "校内网络未连通，已自动切换至校外服务器。请输入账号密码登录。"
                            : "已检测到可用服务器：" + found + "，请输入账号密码登录。";
                    });
                }
            });
        }

        private void DoLogin()
        {
            string server = serverBox.Text.Trim();
            string user = userBox.Text.Trim();
            string pass = passBox.Text;
            if (string.IsNullOrEmpty(server) || string.IsNullOrEmpty(user) || string.IsNullOrEmpty(pass))
            {
                statusLabel.ForeColor = Color.FromArgb(220, 38, 38);
                statusLabel.Text = "请填写完整的服务器地址、账号和密码。";
                return;
            }

            loginBtn.Enabled = false;
            detectBtn.Enabled = false;
            statusLabel.ForeColor = Color.FromArgb(14, 116, 144);
            statusLabel.Text = "正在连接服务器并验证账号…";

            ThreadPool.QueueUserWorkItem(delegate
            {
                try
                {
                    string normalized = MyClassApi.NormalizeServer(server);
                    string token = MyClassApi.Login(normalized, user, pass);
                    ConfigData data = ConfigStore.Load();
                    data.Server = normalized;
                    data.Username = user;
                    data.SetTokenFor(normalized, token);
                    ConfigStore.Save(data);
                    if (!IsDisposed && IsHandleCreated)
                    {
                        BeginInvoke((Action)delegate
                        {
                            SavedConfig = data;
                            DialogResult = DialogResult.OK;
                            Close();
                        });
                    }
                }
                catch (Exception ex)
                {
                    if (!IsDisposed && IsHandleCreated)
                    {
                        BeginInvoke((Action)delegate
                        {
                            loginBtn.Enabled = true;
                            detectBtn.Enabled = true;
                            statusLabel.ForeColor = Color.FromArgb(220, 38, 38);
                            statusLabel.Text = "登录失败：" + ex.Message;
                        });
                    }
                }
            });
        }
    }

    // --------------------------------------------------------------------------
    // 窗口 2：上传进度窗口（支持批量顺序上传、取消、401 自动重新登录）
    // --------------------------------------------------------------------------
    class UploadForm : Form
    {
        private ConfigData config;
        private readonly List<string> files;
        private readonly List<string> skipped;
        private readonly bool share;

        private Label titleLabel;
        private Label detailLabel;
        private ProgressBar bar;
        private Button cancelBtn;

        private volatile bool cancelled = false;
        private volatile bool finished = false;
        private HttpWebRequest activeRequest = null;

        public UploadForm(ConfigData cfg, List<string> validFiles, List<string> skippedFiles, bool shareMode)
        {
            config = cfg;
            files = validFiles;
            skipped = skippedFiles;
            share = shareMode;

            Text = Program.AppTitle;
            Icon = Program.AppIcon();
            FormBorderStyle = FormBorderStyle.FixedDialog;
            AutoScaleMode = AutoScaleMode.None;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(460, 178);
            Font = new Font("Microsoft YaHei UI", 9.5f);
            BackColor = Color.White;

            titleLabel = new Label
            {
                Left = 22, Top = 20, Width = 416, Height = 26,
                Font = new Font("Microsoft YaHei UI", 10.5f, FontStyle.Bold),
                ForeColor = Color.FromArgb(15, 23, 42),
                Text = "正在准备上传…"
            };
            detailLabel = new Label
            {
                Left = 22, Top = 50, Width = 416, Height = 24,
                ForeColor = Color.FromArgb(71, 85, 105),
                Text = ""
            };
            bar = new ProgressBar
            {
                Left = 22, Top = 82, Width = 416, Height = 22,
                Minimum = 0, Maximum = 100
            };
            cancelBtn = new Button
            {
                Text = "取消",
                Left = 348, Top = 122, Width = 90, Height = 34
            };
            cancelBtn.Click += delegate
            {
                if (finished) { Close(); return; }
                cancelled = true;
                cancelBtn.Enabled = false;
                detailLabel.Text = "正在取消…";
                HttpWebRequest req = activeRequest;
                if (req != null) { try { req.Abort(); } catch { } }
            };

            Controls.AddRange(new Control[] { titleLabel, detailLabel, bar, cancelBtn });
            UiScale.Apply(this);
            Shown += delegate { StartUploadWorker(); };
            FormClosing += delegate(object s, FormClosingEventArgs e)
            {
                if (!finished)
                {
                    cancelled = true;
                    HttpWebRequest req = activeRequest;
                    if (req != null) { try { req.Abort(); } catch { } }
                }
            };
        }

        private void StartUploadWorker()
        {
            Thread worker = new Thread(RunUploads);
            worker.IsBackground = true;
            worker.Start();
        }

        private void UpdateUi(Action action)
        {
            if (IsDisposed || !IsHandleCreated) return;
            try { BeginInvoke(action); } catch { }
        }

        private bool PromptReloginOnUi(string targetServer)
        {
            bool ok = false;
            ManualResetEvent done = new ManualResetEvent(false);
            UpdateUi(delegate
            {
                try
                {
                    using (LoginForm login = new LoginForm(config, targetServer))
                    {
                        if (login.ShowDialog(this) == DialogResult.OK)
                        {
                            config = login.SavedConfig;
                            ok = true;
                        }
                    }
                }
                finally
                {
                    done.Set();
                }
            });
            done.WaitOne();
            return ok;
        }

        private static bool ReadBool(Dictionary<string, object> dict, string key)
        {
            object val;
            if (dict == null || !dict.TryGetValue(key, out val) || val == null) return false;
            if (val is bool) return (bool)val;
            bool parsed;
            return bool.TryParse(val.ToString(), out parsed) && parsed;
        }

        private static int ReadInt(Dictionary<string, object> dict, string key, int fallback)
        {
            object val;
            if (dict == null || !dict.TryGetValue(key, out val) || val == null) return fallback;
            try { return Convert.ToInt32(val); }
            catch { return fallback; }
        }

        private void RunUploads()
        {
            List<string> succeeded = new List<string>();
            List<string> failed = new List<string>();
            int totalImported = 0;
            bool hasBatch = false;

            // 每次上传前探测网络：只要校内通畅一律优先走校内，仅校内不通时临时切校外
            UpdateUi(delegate { detailLabel.Text = "正在探测校内 / 校外服务器…"; });
            string activeServer = MyClassApi.ResolveActiveServer(config.Server);
            bool isLanRoute = false;
            try { isLanRoute = Program.IsLanHost(new Uri(activeServer).Host); } catch { }
            string routeTag = isLanRoute ? "[校内直连] " : "[校外通道] ";

            string activeToken = config.GetTokenFor(activeServer);
            if (string.IsNullOrWhiteSpace(activeToken))
            {
                if (!PromptReloginOnUi(activeServer))
                {
                    cancelled = true;
                }
                else
                {
                    activeServer = config.Server;
                    try { isLanRoute = Program.IsLanHost(new Uri(activeServer).Host); } catch { }
                    routeTag = isLanRoute ? "[校内直连] " : "[校外通道] ";
                    activeToken = config.GetTokenFor(activeServer);
                }
            }

            for (int i = 0; i < files.Count; i++)
            {
                if (cancelled) break;
                string filePath = files[i];
                string fileName = Path.GetFileName(filePath);
                bool isZip = string.Equals(Path.GetExtension(fileName), ".zip", StringComparison.OrdinalIgnoreCase);
                long fileSize = 0;
                try { fileSize = new FileInfo(filePath).Length; } catch { }
                int currentIdx = i + 1;

                UpdateUi(delegate
                {
                    titleLabel.Text = string.Format("正在上传 ({0}/{1})：{2}", currentIdx, files.Count, fileName);
                    detailLabel.Text = routeTag + "准备传输（" + Program.FormatSize(fileSize) + "）…";
                    bar.Style = ProgressBarStyle.Continuous;
                    bar.Value = 0;
                });

                int attempt = 0;
                while (attempt < 2)
                {
                    attempt++;
                    try
                    {
                        Dictionary<string, object> res = MyClassApi.UploadFile(
                            activeServer,
                            activeToken,
                            filePath,
                            share,
                            delegate(long sent, long total)
                            {
                                int pct = total > 0 ? (int)Math.Min(100, (sent * 100L) / total) : 0;
                                UpdateUi(delegate
                                {
                                    bar.Value = pct;
                                    if (sent >= total)
                                    {
                                        detailLabel.Text = routeTag + (isZip
                                            ? "文件已传输完成，服务器正在解压并批量导入课件…"
                                            : "文件已传输完成，服务器正在转换处理课件…");
                                    }
                                    else
                                    {
                                        detailLabel.Text = string.Format("{0}{1} / {2}（{3}%）", routeTag, Program.FormatSize(sent), Program.FormatSize(total), pct);
                                    }
                                });
                            },
                            delegate { return cancelled; },
                            delegate(HttpWebRequest r) { activeRequest = r; }
                        );
                        activeRequest = null;
                        if (ReadBool(res, "batch"))
                        {
                            hasBatch = true;
                            int importedCount = Math.Max(1, ReadInt(res, "importedCount", 1));
                            int skippedCount = Math.Max(0, ReadInt(res, "skippedCount", 0));
                            int failedCount = Math.Max(0, ReadInt(res, "failedCount", 0));
                            totalImported += importedCount;
                            List<string> notes = new List<string>();
                            notes.Add("已解压导入 " + importedCount + " 份课件");
                            if (skippedCount > 0) notes.Add("跳过 " + skippedCount + " 个");
                            if (failedCount > 0) notes.Add("失败 " + failedCount + " 个");
                            string summaryLabel = fileName + "（" + string.Join("，", notes.ToArray()) + "）";
                            succeeded.Add(summaryLabel);
                            Program.Log("批量上传成功(" + activeServer + "): " + summaryLabel);
                        }
                        else
                        {
                            totalImported += 1;
                            succeeded.Add(fileName);
                            Program.Log("上传成功(" + activeServer + "): " + fileName);
                        }
                        break;
                    }
                    catch (OperationCanceledException)
                    {
                        activeRequest = null;
                        break;
                    }
                    catch (ApiException ex)
                    {
                        activeRequest = null;
                        if (ex.StatusCode == 401 && attempt == 1)
                        {
                            if (PromptReloginOnUi(activeServer))
                            {
                                activeServer = config.Server;
                                try { isLanRoute = Program.IsLanHost(new Uri(activeServer).Host); } catch { }
                                routeTag = isLanRoute ? "[校内直连] " : "[校外通道] ";
                                activeToken = config.GetTokenFor(activeServer);
                                continue;
                            }
                            cancelled = true;
                            break;
                        }
                        failed.Add(fileName + "（" + ex.Message + "）");
                        Program.Log("上传失败: " + fileName + " -> " + ex.Message);
                        break;
                    }
                    catch (Exception ex)
                    {
                        activeRequest = null;
                        failed.Add(fileName + "（" + ex.Message + "）");
                        Program.Log("上传异常: " + fileName + " -> " + ex.Message);
                        break;
                    }
                }
            }

            finished = true;
            UpdateUi(delegate
            {
                if (cancelled)
                {
                    Close();
                    return;
                }
                if (failed.Count == 0 && skipped.Count == 0)
                {
                    bar.Value = 100;
                    titleLabel.ForeColor = Color.FromArgb(15, 118, 110);
                    if (hasBatch)
                    {
                        titleLabel.Text = succeeded.Count == 1
                            ? "上传成功：" + succeeded[0]
                            : string.Format("上传成功：共导入 {0} 份课件！", totalImported);
                    }
                    else
                    {
                        titleLabel.Text = succeeded.Count == 1
                            ? "上传成功：" + succeeded[0]
                            : string.Format("全部 {0} 个课件上传成功！", succeeded.Count);
                    }
                    detailLabel.Text = "已同步到当前账号课件库，窗口将在 2 秒后自动关闭。";
                    cancelBtn.Text = "完成";
                    cancelBtn.Enabled = true;
                    System.Windows.Forms.Timer autoClose = new System.Windows.Forms.Timer { Interval = 2200 };
                    autoClose.Tick += delegate { autoClose.Stop(); Close(); };
                    autoClose.Start();
                }
                else
                {
                    StringBuilder sb = new StringBuilder();
                    if (succeeded.Count > 0) sb.AppendLine("上传成功（" + succeeded.Count + "）：\n• " + string.Join("\n• ", succeeded.ToArray()));
                    if (failed.Count > 0) sb.AppendLine("\n上传失败（" + failed.Count + "）：\n• " + string.Join("\n• ", failed.ToArray()));
                    if (skipped.Count > 0) sb.AppendLine("\n已跳过（" + skipped.Count + "）：\n• " + string.Join("\n• ", skipped.ToArray()));
                    MessageBox.Show(this, sb.ToString().Trim(), Program.AppTitle,
                        MessageBoxButtons.OK, failed.Count > 0 ? MessageBoxIcon.Warning : MessageBoxIcon.Information);
                    Close();
                }
            });
        }
    }

    // --------------------------------------------------------------------------
    // 窗口 3：管理与拖拽上传主窗口（直接双击 myclass-upload.exe 时打开）
    // --------------------------------------------------------------------------
    class ManagerForm : Form
    {
        private Label installStatusLabel;
        private Label accountStatusLabel;
        private Button loginBtn;
        private Button uninstallBtn;

        public ManagerForm(bool justInstalled, string installError)
        {
            Text = Program.AppTitle + " v" + Program.Version;
            Icon = Program.AppIcon();
            FormBorderStyle = FormBorderStyle.FixedSingle;
            AutoScaleMode = AutoScaleMode.None;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            ClientSize = new Size(470, 340);
            Font = new Font("Microsoft YaHei UI", 9.5f);
            BackColor = Color.White;
            AllowDrop = true;

            Label header = new Label
            {
                Text = "MyClass Windows 课件上传插件",
                Left = 22, Top = 18, Width = 426, Height = 30,
                Font = new Font("Microsoft YaHei UI", 13f, FontStyle.Bold),
                ForeColor = Color.FromArgb(15, 23, 42)
            };

            installStatusLabel = new Label
            {
                Left = 22, Top = 54, Width = 426, Height = 44,
                Font = new Font("Microsoft YaHei UI", 9.2f)
            };

            accountStatusLabel = new Label
            {
                Left = 22, Top = 104, Width = 426, Height = 26,
                ForeColor = Color.FromArgb(71, 85, 105)
            };

            // 拖拽上传区域
            Panel dropZone = new Panel
            {
                Left = 22, Top = 138, Width = 426, Height = 104,
                BackColor = Color.FromArgb(240, 249, 255),
                BorderStyle = BorderStyle.FixedSingle
            };
            Label dropText = new Label
            {
                Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleCenter,
                ForeColor = Color.FromArgb(3, 105, 161),
                Font = new Font("Microsoft YaHei UI", 10f),
                Text = "把课件文件或 ZIP 压缩包拖到这里，或点击选择文件上传\n（支持 PPT/PDF/Word/HTML/图片/视频，ZIP 自动解压批量导入）",
                Cursor = Cursors.Hand
            };
            dropText.Click += delegate { PickFilesAndUpload(); };
            dropZone.Controls.Add(dropText);

            DragEnter += delegate(object s, DragEventArgs e)
            {
                if (e.Data.GetDataPresent(DataFormats.FileDrop)) e.Effect = DragDropEffects.Copy;
            };
            DragDrop += delegate(object s, DragEventArgs e)
            {
                string[] dropped = e.Data.GetData(DataFormats.FileDrop) as string[];
                if (dropped != null && dropped.Length > 0)
                {
                    Program.RunUploadFlow(new List<string>(dropped), false);
                    RefreshStatus(false, null);
                }
            };

            loginBtn = new Button
            {
                Text = "登录 / 切换账号",
                Left = 22, Top = 262, Width = 148, Height = 38,
                BackColor = Color.FromArgb(14, 165, 233),
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat
            };
            loginBtn.FlatAppearance.BorderSize = 0;
            loginBtn.Click += delegate
            {
                ConfigData cfg = ConfigStore.Load();
                using (LoginForm f = new LoginForm(cfg, null))
                {
                    f.ShowDialog(this);
                }
                RefreshStatus(false, null);
            };

            Button uploadBtn = new Button
            {
                Text = "选择文件上传",
                Left = 180, Top = 262, Width = 132, Height = 38
            };
            uploadBtn.Click += delegate { PickFilesAndUpload(); };

            uninstallBtn = new Button
            {
                Text = "卸载右键菜单",
                Left = 322, Top = 262, Width = 126, Height = 38,
                ForeColor = Color.FromArgb(185, 28, 28)
            };
            uninstallBtn.Click += delegate
            {
                if (Installer.IsInstalled())
                {
                    if (MessageBox.Show(this, "确定移除资源管理器右键「上传到 MyClass 课件库」菜单？", Program.AppTitle, MessageBoxButtons.YesNo, MessageBoxIcon.Question) == DialogResult.Yes)
                    {
                        Installer.Uninstall();
                        RefreshStatus(false, null);
                    }
                }
                else
                {
                    try
                    {
                        Installer.Install();
                        RefreshStatus(true, null);
                    }
                    catch (Exception ex)
                    {
                        MessageBox.Show(this, "安装失败：" + ex.Message, Program.AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }
                }
            };

            Label footNote = new Label
            {
                Text = "提示：Windows 11 若未在第一层右键看到菜单，可点「显示更多选项」或「发送到」。",
                Left = 22, Top = 310, Width = 426, Height = 22,
                ForeColor = Color.FromArgb(100, 116, 139),
                Font = new Font("Microsoft YaHei UI", 8.2f)
            };

            Controls.AddRange(new Control[] { header, installStatusLabel, accountStatusLabel, dropZone, loginBtn, uploadBtn, uninstallBtn, footNote });
            UiScale.Apply(this);
            RefreshStatus(justInstalled, installError);
        }

        private void PickFilesAndUpload()
        {
            using (OpenFileDialog dlg = new OpenFileDialog())
            {
                dlg.Title = "选择要上传到 MyClass 课件库的文件";
                dlg.Multiselect = true;
                dlg.Filter = "所有支持的课件|*.pdf;*.ppt;*.pptx;*.doc;*.docx;*.zip;*.html;*.htm;*.mp4;*.mov;*.avi;*.webm;*.mkv;*.3gp;*.jpg;*.jpeg;*.png;*.gif;*.webp;*.bmp|所有文件|*.*";
                if (dlg.ShowDialog(this) == DialogResult.OK && dlg.FileNames.Length > 0)
                {
                    Program.RunUploadFlow(new List<string>(dlg.FileNames), false);
                    RefreshStatus(false, null);
                }
            }
        }

        private void RefreshStatus(bool justInstalled, string installError)
        {
            bool installed = Installer.IsInstalled();
            if (!string.IsNullOrEmpty(installError))
            {
                installStatusLabel.ForeColor = Color.FromArgb(185, 28, 28);
                installStatusLabel.Text = "右键菜单注册失败：" + installError;
            }
            else if (installed)
            {
                installStatusLabel.ForeColor = Color.FromArgb(15, 118, 110);
                installStatusLabel.Text = (justInstalled ? "已自动完成安装！" : "右键菜单已就绪。")
                    + "现在可在任意课件文件上右击，选择「上传到 MyClass 课件库」（支持多选）。";
            }
            else
            {
                installStatusLabel.ForeColor = Color.FromArgb(180, 83, 9);
                installStatusLabel.Text = "右键菜单尚未安装，点击下方「安装右键菜单」即可启用。";
            }

            uninstallBtn.Text = installed ? "卸载右键菜单" : "安装右键菜单";
            uninstallBtn.ForeColor = installed ? Color.FromArgb(185, 28, 28) : Color.FromArgb(15, 118, 110);

            ConfigData cfg = ConfigStore.Load();
            if (cfg.HasAnyToken())
            {
                accountStatusLabel.ForeColor = Color.FromArgb(15, 118, 110);
                accountStatusLabel.Text = string.Format("当前已登录：{0}（校内优先自动切换）", cfg.Username ?? "教师账号");
            }
            else
            {
                accountStatusLabel.ForeColor = Color.FromArgb(180, 83, 9);
                accountStatusLabel.Text = "尚未登录账号：请先点「登录 / 切换账号」，或首次右键上传时再登录。";
            }
        }
    }
}

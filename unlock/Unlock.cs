// Portal Remote Unlock: lets a signed-in Portal Remote device see and use the Windows lock screen and
// administrator prompts, which ordinary programs cannot reach.
//
// It runs as a Windows service with full rights, so it is kept small and does as little as possible:
//  - it only listens to one Windows account, on this PC, never to the network;
//  - it pictures and types on the lock screen and administrator prompts only, never on the desktop;
//  - it needs a code from its own authenticator entry, which the Portal Remote app cannot read;
//  - while it is in use, the screen it is used on says so and has a button that ends it.
//
// One program, three jobs: the installer window, the service (--service), and the helper the service starts
// in the signed-in session (--agent). Built with the C# compiler that is part of Windows.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Pipes;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

[assembly: AssemblyTitle("Portal Remote Unlock")]
[assembly: AssemblyProduct("Portal Remote Unlock")]
[assembly: AssemblyVersion("1.0.0.0")]

namespace PortalRemoteUnlock
{
    // --- the codes ------------------------------------------------------------------------------------------
    static class Totp
    {
        const string Alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

        public static string NewSecret()
        {
            var bytes = new byte[20];
            using (var random = new RNGCryptoServiceProvider()) random.GetBytes(bytes);
            return Encode(bytes);
        }

        public static string Encode(byte[] data)
        {
            var text = new StringBuilder();
            int bits = 0, value = 0;
            foreach (byte b in data)
            {
                value = ((value << 8) | b) & 0xffff;
                bits += 8;
                while (bits >= 5) { text.Append(Alphabet[(value >> (bits - 5)) & 31]); bits -= 5; }
            }
            if (bits > 0) text.Append(Alphabet[(value << (5 - bits)) & 31]);
            return text.ToString();
        }

        static byte[] Decode(string text)
        {
            var bytes = new List<byte>();
            int bits = 0, value = 0;
            foreach (char c in text)
            {
                int n = Alphabet.IndexOf(c);
                if (n < 0) continue;
                value = ((value << 5) | n) & 0xffff;
                bits += 5;
                if (bits >= 8) { bytes.Add((byte)(value >> (bits - 8))); bits -= 8; }
            }
            return bytes.ToArray();
        }

        public static string At(string secret, long counter)
        {
            var message = BitConverter.GetBytes(counter);
            Array.Reverse(message);
            byte[] hash;
            using (var hmac = new HMACSHA1(Decode(secret))) hash = hmac.ComputeHash(message);
            int at = hash[hash.Length - 1] & 15;
            int number = ((hash[at] & 127) << 24) | (hash[at + 1] << 16) | (hash[at + 2] << 8) | hash[at + 3];
            return (number % 1000000).ToString("D6");
        }

        public static long Now() { return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalSeconds / 30; }

        // The period a code belongs to, or -1. A period already used is not accepted again.
        public static long Match(string secret, string code, long after)
        {
            if (code == null || code.Length != 6) return -1;
            long now = Now(), found = -1;
            for (long counter = now - 1; counter <= now + 1; counter++)
                if (At(secret, counter) == code && counter > after) found = counter;
            return found;
        }
    }

    // --- a QR code, for an authenticator app's camera ----------------------------------------------------------
    // One size only (33 by 33, the lowest error correction), which holds 78 characters.
    static class Qr
    {
        const int Size = 33, Data = 80, Check = 20;

        public static bool[,] Make(string text)
        {
            var bytes = Encoding.ASCII.GetBytes(text);
            if (bytes.Length > Data - 2) throw new ArgumentException("Too long for the code");
            var bits = new List<int>();
            Add(bits, 4, 4);
            Add(bits, bytes.Length, 8);
            foreach (byte b in bytes) Add(bits, b, 8);
            Add(bits, 0, Math.Min(4, Data * 8 - bits.Count));
            while (bits.Count % 8 != 0) bits.Add(0);
            for (int pad = 0xec; bits.Count < Data * 8; pad ^= 0xec ^ 0x11) Add(bits, pad, 8);
            var words = new byte[Data + Check];
            for (int i = 0; i < bits.Count; i++) words[i / 8] |= (byte)(bits[i] << (7 - i % 8));
            Correct(words);

            var dark = new bool[Size, Size];
            var taken = new bool[Size, Size];
            Action<int, int, bool> set = (row, column, on) => { dark[row, column] = on; taken[row, column] = true; };
            foreach (var corner in new[] { new Point(0, 0), new Point(Size - 7, 0), new Point(0, Size - 7) })
                for (int r = -1; r <= 7; r++)
                    for (int c = -1; c <= 7; c++)
                    {
                        int row = corner.Y + r, column = corner.X + c;
                        if (row < 0 || column < 0 || row >= Size || column >= Size) continue;
                        int ring = Math.Max(Math.Abs(r - 3), Math.Abs(c - 3));
                        set(row, column, ring != 2 && ring != 4);
                    }
            for (int i = 8; i < Size - 8; i++) { set(6, i, i % 2 == 0); set(i, 6, i % 2 == 0); }
            for (int r = -2; r <= 2; r++)
                for (int c = -2; c <= 2; c++) set(26 + r, 26 + c, Math.Max(Math.Abs(r), Math.Abs(c)) != 1);
            // Which error correction and pattern were used, written twice beside the corner squares.
            int format = Format(1, 0);
            for (int i = 0; i < 15; i++)
            {
                bool on = ((format >> i) & 1) != 0;
                if (i < 6) set(i, 8, on); else if (i < 8) set(i + 1, 8, on); else set(Size - 15 + i, 8, on);
                if (i < 8) set(8, Size - 1 - i, on); else if (i == 8) set(8, 7, on); else set(8, 14 - i, on);
            }
            set(Size - 8, 8, true);
            // The words run up and down the square in pairs of columns, from the right.
            int at = 0, step = -1, y = Size - 1;
            for (int right = Size - 1; right > 0; right -= 2)
            {
                if (right == 6) right--;
                while (true)
                {
                    for (int column = right; column > right - 2; column--)
                    {
                        if (taken[y, column]) continue;
                        bool on = at < words.Length * 8 && ((words[at / 8] >> (7 - at % 8)) & 1) != 0;
                        at++;
                        dark[y, column] = on ^ ((y + column) % 2 == 0);
                    }
                    y += step;
                    if (y < 0 || y >= Size) { y -= step; step = -step; break; }
                }
            }
            return dark;
        }

        static void Add(List<int> bits, int value, int count)
        {
            for (int i = count - 1; i >= 0; i--) bits.Add((value >> i) & 1);
        }
        static int Format(int level, int mask)
        {
            int data = (level << 3) | mask, rest = data << 10;
            for (int i = 14; i >= 10; i--) if ((rest & (1 << i)) != 0) rest ^= 0x537 << (i - 10);
            return ((data << 10) | rest) ^ 0x5412;
        }
        // Reed-Solomon: the check words that let a reader repair a poor picture.
        static int Times(int a, int b)
        {
            int product = 0;
            for (int i = 7; i >= 0; i--)
            {
                product = (product << 1) ^ ((product >> 7) * 0x11d);
                if (((b >> i) & 1) != 0) product ^= a;
            }
            return product & 0xff;
        }
        static void Correct(byte[] words)
        {
            var generator = new int[Check];
            generator[Check - 1] = 1;
            int root = 1;
            for (int i = 0; i < Check; i++)
            {
                for (int j = 0; j < Check; j++)
                {
                    generator[j] = Times(generator[j], root);
                    if (j + 1 < Check) generator[j] ^= generator[j + 1];
                }
                root = Times(root, 2);
            }
            var rest = new int[Check];
            for (int i = 0; i < Data; i++)
            {
                int factor = words[i] ^ rest[0];
                for (int j = 0; j < Check - 1; j++) rest[j] = rest[j + 1];
                rest[Check - 1] = 0;
                for (int j = 0; j < Check; j++) rest[j] ^= Times(generator[j], factor);
            }
            for (int i = 0; i < Check; i++) words[Data + i] = (byte)rest[i];
        }
    }

    // --- settings, readable by administrators and Windows only -------------------------------------------------
    static class Store
    {
        public const string Name = "PortalRemoteUnlock";

        public static string Folder
        {
            get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Portal Remote Unlock"); }
        }
        public static string Program { get { return Path.Combine(Folder, "PortalRemoteUnlock.exe"); } }
        static string Settings { get { return Path.Combine(Folder, "settings"); } }

        public static void Save(string account, string secret)
        {
            var security = new FileSecurity();
            security.SetAccessRuleProtection(true, false);
            foreach (var who in new[] { WellKnownSidType.LocalSystemSid, WellKnownSidType.BuiltinAdministratorsSid })
                security.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(who, null), FileSystemRights.FullControl, AccessControlType.Allow));
            File.Delete(Settings);
            // Made with its permissions, so that it is never readable by anyone else, even for a moment.
            using (var stream = new FileStream(Settings, FileMode.CreateNew, FileSystemRights.Write, FileShare.None, 4096, FileOptions.None, security))
            {
                var bytes = Encoding.ASCII.GetBytes(account + "\n" + secret + "\n");
                stream.Write(bytes, 0, bytes.Length);
            }
        }

        public static bool Load(out string account, out string secret)
        {
            account = secret = null;
            try
            {
                var lines = File.ReadAllLines(Settings);
                account = lines[0];
                secret = lines[1];
                return secret.Length >= 16;
            }
            catch { return false; }
        }
    }

    // --- wrong-code count and the last code used, kept so that a restart does not clear them ----------------
    static class Count
    {
        static string File_ { get { return Path.Combine(Store.Folder, "count"); } }
        public static void Load(out long lastCode, out int failures, out int blocks, out DateTime blockedUntil)
        {
            lastCode = -1; failures = blocks = 0; blockedUntil = DateTime.MinValue;
            try
            {
                var p = File.ReadAllText(File_).Split(' ');
                lastCode = long.Parse(p[0]); failures = int.Parse(p[1]); blocks = int.Parse(p[2]); blockedUntil = new DateTime(long.Parse(p[3]), DateTimeKind.Utc);
            }
            catch (Exception) { }
        }
        public static void Save(long lastCode, int failures, int blocks, DateTime blockedUntil)
        {
            try { File.WriteAllText(File_, lastCode + " " + failures + " " + blocks + " " + blockedUntil.Ticks); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    // Sends from its own thread, so an app that stops reading cannot hold anything else up.
    class Outbox
    {
        readonly Channel channel;
        readonly Queue<Dictionary<string, object>> waiting = new Queue<Dictionary<string, object>>();
        readonly AutoResetEvent arrived = new AutoResetEvent(false);
        Dictionary<string, object> picture;
        volatile bool closed;

        public Outbox(Channel channel)
        {
            this.channel = channel;
            new Thread(Run) { IsBackground = true }.Start();
        }
        public void Send(Dictionary<string, object> message)
        {
            lock (waiting) { if (waiting.Count < 100) waiting.Enqueue(message); }
            arrived.Set();
        }
        // Only the newest picture is worth sending.
        public void Show(Dictionary<string, object> message)
        {
            lock (waiting) picture = message;
            arrived.Set();
        }
        public void Close() { closed = true; arrived.Set(); }
        void Run()
        {
            while (!closed)
            {
                Dictionary<string, object> next = null;
                lock (waiting)
                {
                    if (waiting.Count > 0) next = waiting.Dequeue();
                    else { next = picture; picture = null; }
                }
                if (next == null) { arrived.WaitOne(500); continue; }
                try { channel.Send(next); }
                catch (Exception) { return; }
            }
        }
    }

    // --- lines of JSON over a pipe ----------------------------------------------------------------------------
    class Channel
    {
        const int Longest = 8 * 1024 * 1024;
        readonly Stream stream;
        readonly object writing = new object();
        readonly byte[] buffer = new byte[65536];
        readonly MemoryStream line = new MemoryStream();
        int have, at;

        public Channel(Stream stream) { this.stream = stream; }

        public static Dictionary<string, object> Message(params object[] pairs)
        {
            var message = new Dictionary<string, object>();
            for (int i = 0; i + 1 < pairs.Length; i += 2) message[(string)pairs[i]] = pairs[i + 1];
            return message;
        }

        public void Send(Dictionary<string, object> message)
        {
            var json = new JavaScriptSerializer { MaxJsonLength = Longest }.Serialize(message);
            var bytes = Encoding.UTF8.GetBytes(json + "\n");
            lock (writing)
            {
                try { stream.Write(bytes, 0, bytes.Length); stream.Flush(); }
                catch (IOException) { }
                catch (ObjectDisposedException) { }
                catch (InvalidOperationException) { }
            }
        }

        // The next message, or null when the other end has gone.
        public Dictionary<string, object> Read(int limit)
        {
            while (true)
            {
                while (at < have)
                {
                    byte b = buffer[at++];
                    if (b == '\n')
                    {
                        var text = Encoding.UTF8.GetString(line.ToArray());
                        line.SetLength(0);
                        try
                        {
                            var message = new JavaScriptSerializer { MaxJsonLength = Longest, RecursionLimit = 4 }.DeserializeObject(text) as Dictionary<string, object>;
                            if (message != null) return message;
                        }
                        catch (ArgumentException) { }
                        catch (InvalidOperationException) { }
                        continue;
                    }
                    if (line.Length >= limit) return null;
                    line.WriteByte(b);
                }
                try { have = stream.Read(buffer, 0, buffer.Length); }
                catch (IOException) { return null; }
                catch (ObjectDisposedException) { return null; }
                catch (InvalidOperationException) { return null; }
                at = 0;
                if (have <= 0) return null;
            }
        }

        public static string Text(Dictionary<string, object> m, string key)
        {
            object value;
            return m.TryGetValue(key, out value) ? value as string : null;
        }
        public static double Number(Dictionary<string, object> m, string key)
        {
            object value;
            if (!m.TryGetValue(key, out value) || !(value is int || value is long || value is decimal || value is double)) return double.NaN;
            return Convert.ToDouble(value);
        }
        public static bool Flag(Dictionary<string, object> m, string key)
        {
            object value;
            return m.TryGetValue(key, out value) && value is bool && (bool)value;
        }
    }

    // --- Windows ----------------------------------------------------------------------------------------------
    static class Native
    {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        public struct STARTUPINFO
        {
            public int cb; public string lpReserved; public string lpDesktop; public string lpTitle;
            public int dwX, dwY, dwXSize, dwYSize, dwXCountChars, dwYCountChars, dwFillAttribute, dwFlags;
            public short wShowWindow, cbReserved2;
            public IntPtr lpReserved2, hStdInput, hStdOutput, hStdError;
        }
        [StructLayout(LayoutKind.Sequential)]
        public struct PROCESS_INFORMATION { public IntPtr hProcess, hThread; public int dwProcessId, dwThreadId; }

        [StructLayout(LayoutKind.Sequential)]
        public struct MOUSEINPUT { public int dx, dy; public int mouseData; public uint dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Sequential)]
        public struct KEYBDINPUT { public ushort wVk, wScan; public uint dwFlags, time; public IntPtr dwExtraInfo; }
        [StructLayout(LayoutKind.Explicit)]
        public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
        [StructLayout(LayoutKind.Sequential)]
        public struct INPUT { public uint type; public INPUTUNION u; }

        [DllImport("kernel32.dll")] public static extern int WTSGetActiveConsoleSessionId();
        [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll")] public static extern int GetCurrentThreadId();
        [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern bool GetNamedPipeClientProcessId(IntPtr pipe, out int id);
        [DllImport("kernel32.dll", SetLastError = true)] public static extern bool ProcessIdToSessionId(int process, out int session);
        [DllImport("advapi32.dll", SetLastError = true)] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError = true)] public static extern bool DuplicateTokenEx(IntPtr token, uint access, IntPtr attributes, int level, int type, out IntPtr copy);
        [DllImport("advapi32.dll", SetLastError = true)] public static extern bool SetTokenInformation(IntPtr token, int kind, ref int value, int length);
        [DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
        public static extern bool CreateProcessAsUser(IntPtr token, string application, StringBuilder command, IntPtr processAttributes, IntPtr threadAttributes,
            bool inherit, uint flags, IntPtr environment, string directory, ref STARTUPINFO startup, out PROCESS_INFORMATION process);
        [DllImport("wtsapi32.dll", CharSet = CharSet.Unicode)] public static extern bool WTSQuerySessionInformation(IntPtr server, int session, int kind, out IntPtr buffer, out int bytes);
        [DllImport("wtsapi32.dll")] public static extern void WTSFreeMemory(IntPtr memory);

        [DllImport("user32.dll", SetLastError = true)] public static extern IntPtr OpenInputDesktop(uint flags, bool inherit, uint access);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool SetThreadDesktop(IntPtr desktop);
        [DllImport("user32.dll")] public static extern IntPtr GetThreadDesktop(int thread);
        [DllImport("user32.dll")] public static extern bool CloseDesktop(IntPtr desktop);
        [StructLayout(LayoutKind.Sequential)]
        public struct SECURITY_ATTRIBUTES { public int length; public IntPtr descriptor; public bool inherit; }
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr mode, int flags, uint access, ref SECURITY_ATTRIBUTES security);
        [DllImport("user32.dll", SetLastError = true)] public static extern bool SwitchDesktop(IntPtr desktop);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        public static extern bool ConvertStringSecurityDescriptorToSecurityDescriptor(string text, int revision, out IntPtr descriptor, IntPtr size);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern bool GetUserObjectInformation(IntPtr handle, int index, StringBuilder name, int size, out int needed);
        [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")] public static extern int GetSystemMetrics(int index);
        [DllImport("user32.dll", SetLastError = true)] public static extern uint SendInput(uint count, INPUT[] inputs, int size);
        [DllImport("user32.dll")] public static extern uint MapVirtualKey(uint code, uint type);

        public const uint DesktopAccess = 0x01ff; // every right a desktop has

        public static string DesktopName(IntPtr desktop)
        {
            var name = new StringBuilder(128);
            int needed;
            return GetUserObjectInformation(desktop, 2, name, name.Capacity * 2, out needed) ? name.ToString() : "";
        }
    }

    // Keeps the calling thread on whichever desktop Windows is showing.
    class Follower
    {
        IntPtr desktop = IntPtr.Zero;
        public string Name = "";

        public bool Follow()
        {
            var now = Native.OpenInputDesktop(0, false, Native.DesktopAccess);
            if (now == IntPtr.Zero) return false;
            var name = Native.DesktopName(now);
            if (name == Name && desktop != IntPtr.Zero) { Native.CloseDesktop(now); return true; }
            if (!Native.SetThreadDesktop(now)) { Native.CloseDesktop(now); return false; }
            if (desktop != IntPtr.Zero) Native.CloseDesktop(desktop);
            desktop = now;
            Name = name;
            return true;
        }
        // The lock screen, the sign-in screen and administrator prompts are all shown on this desktop.
        public bool Secure { get { return string.Equals(Name, "Winlogon", StringComparison.OrdinalIgnoreCase); } }
    }

    // --- the helper in the signed-in session -------------------------------------------------------------------
    class Agent
    {
        Channel channel;
        volatile bool active, closing;
        volatile string who = "";
        readonly Queue<Dictionary<string, object>> inputs = new Queue<Dictionary<string, object>>();
        readonly AutoResetEvent arrived = new AutoResetEvent(false);
        Banner banner;

        public void Run(string pipeName)
        {
            Native.SetProcessDPIAware();
            using (var pipe = new NamedPipeClientStream(".", pipeName, PipeDirection.InOut, PipeOptions.Asynchronous))
            {
                pipe.Connect(10000);
                channel = new Channel(pipe);
                new Thread(Guard) { IsBackground = true }.Start();
                new Thread(Watch) { IsBackground = true }.Start();
                new Thread(Type) { IsBackground = true }.Start();
                Dictionary<string, object> m;
                while ((m = channel.Read(65536)) != null)
                {
                    var t = Channel.Text(m, "t");
                    if (t == "start") { who = Channel.Text(m, "name") ?? ""; active = true; }
                    else if (t == "stop") { active = false; Queue(Channel.Message("t", "release")); }
                    else if (active) Queue(m);
                }
                closing = true;
                active = false;
                arrived.Set();
            }
        }

        void Queue(Dictionary<string, object> m)
        {
            lock (inputs) { if (inputs.Count < 2000) inputs.Enqueue(m); }
            arrived.Set();
        }

        // Says which screen Windows is showing. Leaving the lock screen or prompt ends the use at once, here,
        // without waiting to be told, so that a second prompt raised straight afterwards is not covered.
        void Guard()
        {
            var follow = new Follower();
            bool? told = null;
            while (!closing)
            {
                bool secure = follow.Follow() && follow.Secure;
                if (!secure && active) { active = false; Queue(Channel.Message("t", "release")); }
                if (told != secure)
                {
                    told = secure;
                    channel.Send(Channel.Message("t", "desktop", "secure", secure, "name", follow.Name));
                }
                Thread.Sleep(40);
            }
        }

        // While in use, sends pictures of the lock screen or prompt.
        void Watch()
        {
            var follow = new Follower();
            var jpeg = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.MimeType == "image/jpeg");
            var quality = new EncoderParameters(1);
            quality.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 70L);
            var last = "";
            var sent = DateTime.MinValue;
            var failure = "";
            while (!closing)
            {
                bool ok = follow.Follow();
                bool secure = ok && follow.Secure;
                if (!secure || !active)
                {
                    HideBanner();
                    last = "";
                    Thread.Sleep(300);
                    continue;
                }
                ShowBanner();
                try
                {
                    int width = Native.GetSystemMetrics(0), height = Native.GetSystemMetrics(1);
                    using (var picture = new Bitmap(width, height, PixelFormat.Format24bppRgb))
                    {
                        using (var drawing = Graphics.FromImage(picture)) drawing.CopyFromScreen(0, 0, 0, 0, picture.Size);
                        using (var stream = new MemoryStream())
                        {
                            picture.Save(stream, jpeg, quality);
                            var data = Convert.ToBase64String(stream.ToArray());
                            // Only when it changes, or now and then.
                            if (data != last || (DateTime.UtcNow - sent).TotalSeconds > 2)
                            {
                                last = data;
                                sent = DateTime.UtcNow;
                                channel.Send(Channel.Message("t", "frame", "w", width, "h", height, "jpg", data));
                            }
                        }
                    }
                }
                catch (Exception error)
                {
                    if (error.Message != failure) { failure = error.Message; channel.Send(Channel.Message("t", "problem", "s", "picture: " + failure)); }
                }
                Thread.Sleep(150);
            }
        }

        void Type()
        {
            var follow = new Follower();
            var keys = new Dictionary<int, bool>();
            var buttons = new Dictionary<int, bool>();
            while (!closing)
            {
                Dictionary<string, object> m = null;
                lock (inputs) { if (inputs.Count > 0) m = inputs.Dequeue(); }
                if (m == null) { arrived.WaitOne(500); continue; }
                // Nothing is typed anywhere except the lock screen and administrator prompts, while allowed.
                if (!follow.Follow() || !follow.Secure || (!active && Channel.Text(m, "t") != "release")) { keys.Clear(); buttons.Clear(); continue; }
                Play(m, keys, buttons);
            }
        }

        void Play(Dictionary<string, object> m, Dictionary<int, bool> keys, Dictionary<int, bool> buttons)
        {
            var t = Channel.Text(m, "t");
            double x = Channel.Number(m, "x"), y = Channel.Number(m, "y");
            if (t == "mm" || ((t == "md" || t == "mu") && !double.IsNaN(x) && !double.IsNaN(y)))
            {
                if (!double.IsNaN(x) && !double.IsNaN(y))
                    Mouse(0x8001, (int)Math.Round(Clamp(x, 0, 1) * 65535), (int)Math.Round(Clamp(y, 0, 1) * 65535), 0);
            }
            if (t == "mr")
            {
                double dx = Channel.Number(m, "dx"), dy = Channel.Number(m, "dy");
                if (!double.IsNaN(dx) && !double.IsNaN(dy)) Mouse(0x0001, (int)Clamp(dx, -4000, 4000), (int)Clamp(dy, -4000, 4000), 0);
            }
            if (t == "md" || t == "mu")
            {
                double b = Channel.Number(m, "b");
                if (b == 0 || b == 1 || b == 2) Button((int)b, t == "md", buttons);
            }
            if (t == "wh")
            {
                double dx = Channel.Number(m, "dx"), dy = Channel.Number(m, "dy");
                if (!double.IsNaN(dy) && dy != 0) Mouse(0x0800, 0, 0, -(int)Clamp(dy, -1200, 1200));
                if (!double.IsNaN(dx) && dx != 0) Mouse(0x1000, 0, 0, (int)Clamp(dx, -1200, 1200));
            }
            if (t == "key")
            {
                double scan = Channel.Number(m, "scan");
                bool down = Channel.Flag(m, "down");
                if (scan > 0 && scan <= 0xffff)
                {
                    int code = (int)scan;
                    if (down) keys[code] = true; else keys.Remove(code);
                    Key(code, down);
                }
            }
            if (t == "text")
            {
                var s = Channel.Text(m, "s");
                if (s != null)
                    for (int i = 0; i < s.Length && i < 500; i++)
                        if (s[i] >= ' ') { Unicode(s[i], false); Unicode(s[i], true); }
            }
            if (t == "release")
            {
                foreach (var code in new List<int>(keys.Keys)) Key(code, false);
                foreach (var b in new List<int>(buttons.Keys)) Button(b, false, buttons);
                keys.Clear();
            }
        }

        static double Clamp(double n, double low, double high) { return Math.Min(high, Math.Max(low, n)); }

        static void Send(Native.INPUT input) { Native.SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Native.INPUT))); }
        static void Mouse(uint flags, int x, int y, int data)
        {
            var input = new Native.INPUT { type = 0 };
            input.u.mi.dx = x; input.u.mi.dy = y; input.u.mi.mouseData = data; input.u.mi.dwFlags = flags;
            Send(input);
        }
        static void Button(int b, bool down, Dictionary<int, bool> held)
        {
            if (!down && !held.ContainsKey(b)) return;
            if (down) held[b] = true; else held.Remove(b);
            uint[] flags = down ? new uint[] { 0x0002, 0x0020, 0x0008 } : new uint[] { 0x0004, 0x0040, 0x0010 };
            Mouse(flags[b], 0, 0, 0);
        }
        // Keys are named by where they are on the keyboard; the high byte marks the second set (arrows and so on).
        static void Key(int scan, bool down)
        {
            var input = new Native.INPUT { type = 1 };
            bool extended = (scan >> 8) == 0xe0;
            input.u.ki.wScan = (ushort)(scan & 0xff);
            input.u.ki.wVk = (ushort)Native.MapVirtualKey((uint)scan, 3);
            input.u.ki.dwFlags = 0x0008u | (extended ? 0x0001u : 0u) | (down ? 0u : 0x0002u);
            Send(input);
        }
        static void Unicode(char c, bool up)
        {
            var input = new Native.INPUT { type = 1 };
            input.u.ki.wScan = c;
            input.u.ki.dwFlags = 0x0004u | (up ? 0x0002u : 0u);
            Send(input);
        }

        // --- the notice on the screen being used ---
        void ShowBanner()
        {
            if (banner != null && !banner.Gone) return;
            banner = new Banner(who, () => channel.Send(Channel.Message("t", "disconnect")));
        }
        void HideBanner()
        {
            if (banner == null) return;
            banner.Close();
            banner = null;
        }
    }

    // A window that never takes the keyboard away from the password box or the prompt under it.
    class Notice : Form
    {
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                var p = base.CreateParams;
                p.ExStyle |= 0x08000000;
                return p;
            }
        }
    }

    class Banner
    {
        volatile Form form;
        volatile bool closed;
        public volatile bool Gone;

        public Banner(string who, Action disconnect)
        {
            var thread = new Thread(() =>
            {
                try
                {
                    var follow = new Follower();
                    if (!follow.Follow() || !follow.Secure) return;
                    var window = Make(who, disconnect);
                    form = window;
                    if (closed) return;
                    Application.Run(window);
                }
                catch (Exception) { }
                finally { Gone = true; }
            }) { IsBackground = true };
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
        }

        static Form Make(string who, Action disconnect)
        {
            var width = 520;
            var window = new Notice
            {
                FormBorderStyle = FormBorderStyle.None, TopMost = true, ShowInTaskbar = false, StartPosition = FormStartPosition.Manual,
                BackColor = Color.White, Bounds = new Rectangle((Native.GetSystemMetrics(0) - width) / 2, 0, width, 60), Padding = new Padding(2)
            };
            var inside = new Panel { Dock = DockStyle.Fill, BackColor = Color.Black };
            var name = new Label
            {
                Text = ("CONNECTED  \u00b7  " + who).ToUpperInvariant(), ForeColor = Color.White, Font = new Font("Arial", 10, FontStyle.Bold),
                AutoEllipsis = true, Bounds = new Rectangle(16, 0, 340, 56), TextAlign = ContentAlignment.MiddleLeft, UseMnemonic = false
            };
            var button = new Button
            {
                Text = "DISCONNECT", ForeColor = Color.FromArgb(255, 70, 70), BackColor = Color.Black, FlatStyle = FlatStyle.Flat,
                Font = new Font("Arial", 9, FontStyle.Bold), Bounds = new Rectangle(370, 9, 134, 38), TabStop = false
            };
            button.FlatAppearance.BorderColor = Color.FromArgb(255, 70, 70);
            button.Click += (s, e) => disconnect();
            inside.Controls.Add(name);
            inside.Controls.Add(button);
            window.Controls.Add(inside);
            return window;
        }

        public void Close()
        {
            closed = true;
            var window = form;
            if (window == null) return;
            try { window.BeginInvoke((Action)window.Close); }
            catch (InvalidOperationException) { }
        }
    }

    // --- the service --------------------------------------------------------------------------------------------
    class Broker
    {
        const int IdleSeconds = 120, LongestSeconds = 600;
        readonly object gate = new object();
        readonly string account, secret;
        NamedPipeServerStream front;
        volatile Outbox client;
        volatile Channel agent;
        Process helper;
        int helperSession = -1, clientSession = -1;
        bool secure, granted;
        DateTime used, since, blockedUntil;
        long lastCode;
        int failures, blocks;
        volatile bool stopping;

        public Broker(string account, string secret)
        {
            this.account = account;
            this.secret = secret;
            Count.Load(out lastCode, out failures, out blocks, out blockedUntil);
        }

        public void Start()
        {
            // Made once and kept, so no other program can take its name while the service runs.
            var security = new PipeSecurity();
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(account), PipeAccessRights.ReadWrite | PipeAccessRights.CreateNewInstance | PipeAccessRights.Synchronize, AccessControlType.Allow));
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
            security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User, PipeAccessRights.FullControl, AccessControlType.Allow));
            front = new NamedPipeServerStream(Store.Name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 65536, 65536, security);
            new Thread(Serve) { IsBackground = true }.Start();
            new Thread(Watch) { IsBackground = true }.Start();
        }

        public void Stop()
        {
            stopping = true;
            EndHelper();
            try { front.Dispose(); }
            catch (IOException) { }
        }

        void Serve()
        {
            while (!stopping)
            {
                try { front.WaitForConnection(); }
                catch (ObjectDisposedException) { return; }
                catch (IOException) { Recycle(); continue; }
                try { Talk(); }
                catch (Exception error) { Log(error.ToString()); }
                lock (gate)
                {
                    End(null);
                    if (client != null) client.Close();
                    client = null;
                    clientSession = -1;
                }
                EndHelper();
                Recycle();
            }
        }
        void Recycle()
        {
            try { front.Disconnect(); }
            catch (InvalidOperationException) { }
            catch (IOException) { }
        }

        void Talk()
        {
            int process, session;
            if (!Native.GetNamedPipeClientProcessId(front.SafePipeHandle.DangerousGetHandle(), out process) || !Native.ProcessIdToSessionId(process, out session)) return;
            var channel = new Channel(front);
            lock (gate) { client = new Outbox(channel); clientSession = session; }
            Dictionary<string, object> m;
            while ((m = channel.Read(65536)) != null)
            {
                var t = Channel.Text(m, "t");
                if (t == "status") lock (gate) Tell();
                else if (t == "unlock") Unlock(m);
                else if (t == "end") lock (gate) End("ended");
                else if (t == "mm" || t == "mr" || t == "md" || t == "mu" || t == "wh" || t == "key" || t == "text" || t == "release")
                {
                    lock (gate)
                    {
                        if (!granted || !secure || agent == null) continue;
                        if (t != "release") used = DateTime.UtcNow;
                        agent.Send(m);
                    }
                }
            }
        }

        // Whether the person at the keyboard of this PC is the one whose app is asking.
        bool AtConsole()
        {
            return clientSession == Native.WTSGetActiveConsoleSessionId();
        }

        void Tell()
        {
            if (client != null) client.Send(Channel.Message("t", "state", "secure", secure && AtConsole(), "granted", granted));
        }

        void Unlock(Dictionary<string, object> m)
        {
            lock (gate)
            {
                if (client == null) return;
                if (!secure || agent == null || !AtConsole()) { client.Send(Channel.Message("t", "denied", "reason", "not-locked")); return; }
                if (DateTime.UtcNow < blockedUntil)
                {
                    client.Send(Channel.Message("t", "denied", "reason", "wait", "seconds", (int)(blockedUntil - DateTime.UtcNow).TotalSeconds + 1));
                    return;
                }
                long counter = Totp.Match(secret, Channel.Text(m, "code"), lastCode);
                if (counter < 0)
                {
                    if (++failures >= 5)
                    {
                        failures = 0;
                        // 15 minutes, then half an hour, then an hour each time.
                        blockedUntil = DateTime.UtcNow.AddMinutes(15 * Math.Pow(2, Math.Min(blocks++, 2)));
                        Log("Five wrong codes; codes are refused for a while.");
                    }
                    Count.Save(lastCode, failures, blocks, blockedUntil);
                    client.Send(Channel.Message("t", "denied", "reason", "code"));
                    return;
                }
                lastCode = counter;
                failures = blocks = 0;
                Count.Save(lastCode, failures, blocks, blockedUntil);
                granted = true;
                used = since = DateTime.UtcNow;
                var name = Channel.Text(m, "name") ?? "";
                if (name.Length > 60) name = name.Substring(0, 60);
                Log("Lock screen control started by " + name);
                agent.Send(Channel.Message("t", "start", "name", name));
                Tell();
            }
        }

        // Called with the gate held.
        void End(string reason)
        {
            if (!granted) return;
            granted = false;
            if (agent != null) agent.Send(Channel.Message("t", "stop"));
            Log("Lock screen control ended: " + (reason ?? "the app left"));
            if (reason != null && client != null) client.Send(Channel.Message("t", "ended", "reason", reason));
        }

        // Keeps a helper running in the right session while the app is connected, and ends old permissions.
        void Watch()
        {
            while (!stopping)
            {
                Thread.Sleep(500);
                try
                {
                    int want;
                    lock (gate)
                    {
                        want = client != null && AtConsole() ? Native.WTSGetActiveConsoleSessionId() : -1;
                        if (granted && (DateTime.UtcNow - used).TotalSeconds > IdleSeconds) End("idle");
                        if (granted && (DateTime.UtcNow - since).TotalSeconds > LongestSeconds) End("time");
                        if (want != helperSession && client != null) End("ended");
                    }
                    if (want != helperSession || (helper != null && helper.HasExited))
                    {
                        EndHelper();
                        if (want >= 0) StartHelper(want);
                    }
                }
                catch (Exception error) { Log(error.ToString()); Thread.Sleep(3000); }
            }
        }

        void EndHelper()
        {
            Process old;
            lock (gate)
            {
                End("ended");
                old = helper;
                helper = null;
                agent = null;
                helperSession = -1;
                secure = false;
            }
            if (old == null) return;
            try { if (!old.WaitForExit(200)) old.Kill(); }
            catch (InvalidOperationException) { }
            catch (Win32Exception) { }
        }

        void StartHelper(int session)
        {
            // Only Windows itself may join this end.
            var name = Store.Name + "-" + Guid.NewGuid().ToString("N");
            var security = new PipeSecurity();
            security.AddAccessRule(new PipeAccessRule(WindowsIdentity.GetCurrent().User, PipeAccessRights.FullControl, AccessControlType.Allow));
            var pipe = new NamedPipeServerStream(name, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 65536, 1 << 20, security);
            var process = Launch(session, "\"" + Application.ExecutablePath + "\" --agent " + name);
            var connecting = pipe.BeginWaitForConnection(null, null);
            if (!connecting.AsyncWaitHandle.WaitOne(10000)) { pipe.Dispose(); process.Kill(); throw new System.TimeoutException("The helper did not start"); }
            pipe.EndWaitForConnection(connecting);
            var channel = new Channel(pipe);
            lock (gate) { helper = process; agent = channel; helperSession = session; }
            new Thread(() =>
            {
                Dictionary<string, object> m;
                while ((m = channel.Read(8 * 1024 * 1024)) != null)
                {
                    var t = Channel.Text(m, "t");
                    lock (gate)
                    {
                        if (agent != channel) break;
                        if (t == "desktop")
                        {
                            secure = Channel.Flag(m, "secure");
                            Log("Session " + session + " is showing " + Channel.Text(m, "name"));
                            if (!secure) End("unlocked");
                            Tell();
                        }
                        else if (t == "disconnect") End("closed-at-pc");
                        else if (t == "frame" && granted && secure && client != null) client.Show(m);
                        else if (t == "problem") Log(Channel.Text(m, "s"));
                    }
                }
                pipe.Dispose();
            }) { IsBackground = true }.Start();
        }

        // Starts this same program in the given session, still with the service's rights.
        static Process Launch(int session, string command)
        {
            IntPtr own = IntPtr.Zero, token = IntPtr.Zero;
            try
            {
                if (!Native.OpenProcessToken(Native.GetCurrentProcess(), 0x02000000, out own)) throw new Win32Exception();
                if (!Native.DuplicateTokenEx(own, 0x02000000, IntPtr.Zero, 2, 1, out token)) throw new Win32Exception();
                if (!Native.SetTokenInformation(token, 12, ref session, 4)) throw new Win32Exception();
                var startup = new Native.STARTUPINFO();
                startup.cb = Marshal.SizeOf(typeof(Native.STARTUPINFO));
                startup.lpDesktop = "winsta0\\default";
                Native.PROCESS_INFORMATION made;
                if (!Native.CreateProcessAsUser(token, null, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, false, 0x08000000, IntPtr.Zero, Store.Folder, ref startup, out made))
                    throw new Win32Exception();
                var process = Process.GetProcessById(made.dwProcessId);
                Native.CloseHandle(made.hThread);
                Native.CloseHandle(made.hProcess);
                return process;
            }
            finally
            {
                if (own != IntPtr.Zero) Native.CloseHandle(own);
                if (token != IntPtr.Zero) Native.CloseHandle(token);
            }
        }

        public static void Log(string text)
        {
            try
            {
                var file = Path.Combine(Store.Folder, "log.txt");
                if (File.Exists(file) && new FileInfo(file).Length > 200000) File.Delete(file);
                File.AppendAllText(file, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss ") + text.Replace("\r", " ").Replace("\n", " ") + "\r\n");
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
    }

    class Service : ServiceBase
    {
        Broker broker;
        public Service() { ServiceName = Store.Name; }
        protected override void OnStart(string[] args)
        {
            string account, secret;
            if (!Store.Load(out account, out secret)) throw new InvalidOperationException("Not set up");
            broker = new Broker(account, secret);
            broker.Start();
        }
        protected override void OnStop() { if (broker != null) broker.Stop(); }
    }

    // --- putting it on the PC and taking it off --------------------------------------------------------------
    static class Setup
    {
        static int Run(string program, string arguments)
        {
            var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, program), arguments) { UseShellExecute = false, CreateNoWindow = true };
            using (var process = System.Diagnostics.Process.Start(start))
            {
                process.WaitForExit(30000);
                return process.HasExited ? process.ExitCode : -1;
            }
        }

        public static bool Installed { get { string account, secret; return File.Exists(Store.Program) && Store.Load(out account, out secret); } }

        // The account signed in to this session, which is the one that runs Portal Remote.
        public static string SessionAccount()
        {
            int session = System.Diagnostics.Process.GetCurrentProcess().SessionId;
            string user = Ask(session, 5), domain = Ask(session, 7);
            if (string.IsNullOrEmpty(user)) return WindowsIdentity.GetCurrent().User.Value;
            return ((SecurityIdentifier)new NTAccount(domain, user).Translate(typeof(SecurityIdentifier))).Value;
        }
        static string Ask(int session, int kind)
        {
            IntPtr buffer;
            int bytes;
            if (!Native.WTSQuerySessionInformation(IntPtr.Zero, session, kind, out buffer, out bytes)) return "";
            var text = Marshal.PtrToStringUni(buffer);
            Native.WTSFreeMemory(buffer);
            return text;
        }

        static void StopService()
        {
            try
            {
                using (var service = new ServiceController(Store.Name))
                {
                    if (service.Status != ServiceControllerStatus.Stopped) service.Stop();
                    service.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(20));
                }
            }
            catch (InvalidOperationException) { }
            catch (System.ServiceProcess.TimeoutException) { }
            // The helper has the program open too.
            foreach (var process in System.Diagnostics.Process.GetProcessesByName("PortalRemoteUnlock"))
            {
                if (process.Id == System.Diagnostics.Process.GetCurrentProcess().Id) continue;
                try { if (string.Equals(process.MainModule.FileName, Store.Program, StringComparison.OrdinalIgnoreCase)) { process.Kill(); process.WaitForExit(5000); } }
                catch (Win32Exception) { }
                catch (InvalidOperationException) { }
            }
        }

        // Set from the moment a key is made until a code from it has been typed back.
        static string Waiting { get { return Path.Combine(Store.Folder, "unconfirmed"); } }
        public static bool Finished { get { return !File.Exists(Waiting); } }
        public static void Finish() { File.Delete(Waiting); }

        // Whether this copy of the program is a different one from the installed one.
        public static bool Newer
        {
            get
            {
                if (string.Equals(Application.ExecutablePath, Store.Program, StringComparison.OrdinalIgnoreCase)) return false;
                using (var hash = SHA256.Create())
                    return Convert.ToBase64String(hash.ComputeHash(File.ReadAllBytes(Application.ExecutablePath))) != Convert.ToBase64String(hash.ComputeHash(File.ReadAllBytes(Store.Program)));
            }
        }

        // Puts this copy in place of the installed one, keeping the key.
        public static void Update()
        {
            StopService();
            File.Copy(Application.ExecutablePath, Store.Program, true);
            Start();
        }

        static void Start()
        {
            using (var service = new ServiceController(Store.Name))
            {
                service.Start();
                service.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(20));
            }
        }

        public static string Install(string account)
        {
            StopService();
            Directory.CreateDirectory(Store.Folder);
            if (!string.Equals(Application.ExecutablePath, Store.Program, StringComparison.OrdinalIgnoreCase)) File.Copy(Application.ExecutablePath, Store.Program, true);
            var secret = Totp.NewSecret();
            Store.Save(account, secret);
            File.WriteAllText(Waiting, "");
            Run("sc.exe", "create " + Store.Name + " binPath= \"\\\"" + Store.Program + "\\\" --service\" start= auto obj= LocalSystem DisplayName= \"Portal Remote Unlock\"");
            Run("sc.exe", "config " + Store.Name + " binPath= \"\\\"" + Store.Program + "\\\" --service\" start= auto obj= LocalSystem");
            Run("sc.exe", "failure " + Store.Name + " reset= 3600 actions= restart/5000/restart/30000//");
            Start();
            return secret;
        }

        public static void Remove()
        {
            StopService();
            Run("sc.exe", "delete " + Store.Name);
            if (string.Equals(Application.ExecutablePath, Store.Program, StringComparison.OrdinalIgnoreCase))
            {
                // A running program cannot delete itself; Windows does it a moment after this one closes.
                System.Diagnostics.Process.Start(new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                    "/c ping -n 4 127.0.0.1 >nul & rmdir /s /q \"" + Store.Folder + "\"") { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Environment.SystemDirectory });
            }
            else if (Directory.Exists(Store.Folder)) Directory.Delete(Store.Folder, true);
        }
    }

    static class Look
    {
        public static readonly Color Red = Color.FromArgb(255, 70, 70);

        public static void Dress(Form form, int height)
        {
            form.Text = "Portal Remote Unlock";
            form.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            form.ClientSize = new Size(460, height);
            form.FormBorderStyle = FormBorderStyle.FixedSingle;
            form.MaximizeBox = false;
            form.MinimizeBox = false;
            form.StartPosition = FormStartPosition.CenterScreen;
            form.BackColor = Color.Black;
            form.ForeColor = Color.White;
            form.Font = new Font("Arial", 9, FontStyle.Bold);
            form.AutoScaleDimensions = new SizeF(96, 96);
            form.AutoScaleMode = AutoScaleMode.Dpi;
        }
        public static Label Line(Form form, string text, int y, float size, Color colour)
        {
            var label = new Label { Text = text, Bounds = new Rectangle(20, y, 420, 30), TextAlign = ContentAlignment.MiddleCenter, ForeColor = colour, Font = new Font("Arial", size, FontStyle.Bold) };
            form.Controls.Add(label);
            return label;
        }
        public static void Step(Form form, int number, int y)
        {
            Line(form, "STEP " + number + " OF 3", y, 8, Color.Gray).Height = 20;
        }
        public static void Heading(Form form, string text, int y) { Line(form, text, y, 13, Color.White); }
        public static Label Text(Form form, string text, int y, int height)
        {
            var label = new Label { Text = text, Bounds = new Rectangle(32, y, 396, height), TextAlign = ContentAlignment.TopCenter, ForeColor = Color.Silver, Font = new Font("Arial", 10), UseMnemonic = false };
            form.Controls.Add(label);
            return label;
        }
        // For the build's own check of these windows: saves a picture of the window, then closes it.
        public static void PictureAndClose(Form form, string file)
        {
            var timer = new System.Windows.Forms.Timer { Interval = 2500 };
            timer.Tick += (s, e) =>
            {
                timer.Stop();
                try
                {
                    using (var picture = new Bitmap(form.Width, form.Height))
                    {
                        using (var drawing = Graphics.FromImage(picture)) drawing.CopyFromScreen(form.Location, Point.Empty, form.Size);
                        picture.Save(file, ImageFormat.Png);
                    }
                }
                finally { form.Close(); }
            };
            form.Shown += (s, e) => timer.Start();
        }
        public static Button Press(Form form, string text, Rectangle bounds, Color colour, Action action)
        {
            var button = new Button { Text = text, Bounds = bounds, FlatStyle = FlatStyle.Flat, ForeColor = colour, BackColor = Color.Black };
            button.FlatAppearance.BorderColor = colour;
            button.Click += (s, e) =>
            {
                try { action(); }
                catch (Exception error) { MessageBox.Show(form, error.Message, form.Text); }
            };
            form.Controls.Add(button);
            return button;
        }
    }

    // Step 2 and 3, on a screen only administrators can open. Ordinary programs, Portal Remote among them,
    // can neither picture the key there nor read it.
    static class KeyScreen
    {
        // Whether a code from the new key was typed back.
        public static bool Show(string secret, string pictureTo)
        {
            var security = new Native.SECURITY_ATTRIBUTES();
            security.length = Marshal.SizeOf(typeof(Native.SECURITY_ATTRIBUTES));
            if (!Native.ConvertStringSecurityDescriptorToSecurityDescriptor("D:P(A;;GA;;;SY)(A;;GA;;;BA)", 1, out security.descriptor, IntPtr.Zero)) throw new Win32Exception();
            var before = Native.OpenInputDesktop(0, false, Native.DesktopAccess);
            if (before == IntPtr.Zero) throw new Win32Exception();
            var desktop = Native.CreateDesktop("PortalRemoteUnlock-" + Guid.NewGuid().ToString("N"), IntPtr.Zero, IntPtr.Zero, 0, Native.DesktopAccess, ref security);
            if (desktop == IntPtr.Zero) throw new Win32Exception();
            Exception failed = null;
            bool confirmed = false;
            var thread = new Thread(() =>
            {
                try
                {
                    if (!Native.SetThreadDesktop(desktop)) throw new Win32Exception();
                    using (var form = Make(secret, pictureTo, () => confirmed = true))
                    {
                        if (!Native.SwitchDesktop(desktop)) throw new Win32Exception();
                        Application.Run(form);
                    }
                }
                catch (Exception error) { failed = error; }
                finally { Native.SwitchDesktop(before); }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.Start();
            thread.Join();
            Native.CloseDesktop(desktop);
            Native.CloseDesktop(before);
            if (failed != null) throw failed;
            return confirmed;
        }

        static Form Make(string secret, string pictureTo, Action confirmed)
        {
            var form = new Form();
            Look.Dress(form, 640);
            form.TopMost = true;
            Look.Step(form, 2, 14);
            Look.Heading(form, "Scan with your authenticator app", 40);
            Look.Text(form, "On your phone, open the authenticator app you use, press +, then Scan a QR code.", 72, 40);
            var modules = Qr.Make("otpauth://totp/Portal%20Unlock?secret=" + secret);
            var picture = new Bitmap(246, 246);
            using (var drawing = Graphics.FromImage(picture))
            {
                drawing.Clear(Color.White);
                for (int r = 0; r < 33; r++)
                    for (int c = 0; c < 33; c++)
                        if (modules[r, c]) drawing.FillRectangle(Brushes.Black, 24 + c * 6, 24 + r * 6, 6, 6);
            }
            form.Controls.Add(new PictureBox { Image = picture, Bounds = new Rectangle(107, 122, 246, 246), SizeMode = PictureBoxSizeMode.StretchImage });
            // For an app without a camera. A label, which cannot be selected or copied.
            var groups = System.Text.RegularExpressions.Regex.Replace(secret, "(.{4})", "$1 ").Trim();
            Look.Text(form, "Can't scan? Choose Enter a setup key and type:", 378, 20);
            var key = Look.Text(form, groups, 400, 24);
            key.Font = new Font("Consolas", 11);
            key.ForeColor = Color.White;
            Look.Step(form, 3, 440);
            Look.Heading(form, "Type the 6 digits it shows", 466);
            var code = new TextBox { MaxLength = 6, BorderStyle = BorderStyle.FixedSingle, BackColor = Color.Black, ForeColor = Color.White, Font = new Font("Consolas", 18), TextAlign = HorizontalAlignment.Center, Bounds = new Rectangle(150, 504, 160, 36) };
            form.Controls.Add(code);
            var result = Look.Text(form, "", 546, 20);
            result.ForeColor = Look.Red;
            form.AcceptButton = Look.Press(form, "CONFIRM", new Rectangle(70, 578, 150, 42), Color.White, () =>
            {
                if (Totp.Match(secret, code.Text.Trim(), -1) < 0) { result.Text = "That code is not right. Type the newest one."; return; }
                confirmed();
                form.Close();
            });
            Look.Press(form, "CANCEL", new Rectangle(240, 578, 150, 42), Color.Gray, form.Close);
            form.Shown += (s, e) => code.Focus();
            if (pictureTo != null) Look.PictureAndClose(form, pictureTo);
            return form;
        }
    }

    class SetupWindow : Form
    {
        public SetupWindow()
        {
            Look.Dress(this, 480);
            if (!Setup.Installed) Welcome();
            else if (Setup.Newer) Older();
            else if (!Setup.Finished) Unfinished();
            else Done();
        }

        void Page()
        {
            Controls.Clear();
            Look.Line(this, "P O R T A L   R E M O T E   U N L O C K", 14, 10, Color.Gray);
        }

        public void Welcome()
        {
            Page();
            Look.Step(this, 1, 70);
            Look.Heading(this, "Control the lock screen from your phone", 100);
            Look.Text(this, "Adds a Windows service so Portal Remote can see and use the lock screen and admin pop-ups. Takes about a minute. Have your phone ready.", 150, 80);
            AcceptButton = Look.Press(this, "INSTALL", new Rectangle(130, 300, 200, 48), Color.White, NewKey);
        }

        void NewKey()
        {
            UseWaitCursor = true;
            var secret = Setup.Install(Setup.SessionAccount());
            UseWaitCursor = false;
            if (KeyScreen.Show(secret, null)) { Setup.Finish(); Done(); }
            else Unfinished();
        }

        public void Unfinished()
        {
            Page();
            Look.Step(this, 2, 70);
            Look.Heading(this, "Not finished yet", 100);
            Look.Text(this, "Your authenticator app still needs to be added.", 150, 40);
            AcceptButton = Look.Press(this, "SHOW QR CODE", new Rectangle(130, 300, 200, 48), Color.White, NewKey);
            Look.Press(this, "REMOVE", new Rectangle(160, 364, 140, 36), Look.Red, Remove);
        }

        void Older()
        {
            Page();
            Look.Heading(this, "Update", 100);
            Look.Text(this, "A different version is installed. Your authenticator entry stays the same.", 150, 60);
            AcceptButton = Look.Press(this, "UPDATE", new Rectangle(130, 300, 200, 48), Color.White, () =>
            {
                Setup.Update();
                if (Setup.Finished) Done(); else Unfinished();
            });
        }

        public void Done()
        {
            Page();
            Look.Heading(this, "Ready", 56);
            Look.Text(this, "How to use it", 96, 22).ForeColor = Color.White;
            string[] steps =
            {
                "Lock this PC (Windows key + L), or open something that asks for admin approval.",
                "On your phone, open Portal Remote and press Control screen.",
                "Type the code from Portal Unlock in your authenticator, then press Unlock.",
                "Tap the picture, press Keyboard, and type your Windows password or PIN."
            };
            for (int i = 0; i < steps.Length; i++)
            {
                Controls.Add(new Label { Text = (i + 1).ToString(), Bounds = new Rectangle(32, 134 + i * 56, 26, 26), TextAlign = ContentAlignment.MiddleCenter, BackColor = Color.White, ForeColor = Color.Black });
                Controls.Add(new Label { Text = steps[i], Bounds = new Rectangle(72, 134 + i * 56, 360, 48), Font = new Font("Arial", 10) });
            }
            AcceptButton = Look.Press(this, "FINISH", new Rectangle(130, 372, 200, 44), Color.White, Close);
            Look.Press(this, "NEW QR CODE", new Rectangle(70, 428, 150, 34), Color.Gray, NewKey);
            Look.Press(this, "REMOVE", new Rectangle(240, 428, 150, 34), Look.Red, Remove);
        }

        void Remove()
        {
            Setup.Remove();
            Close();
        }
    }

    static class Program
    {
        static bool Administrator
        {
            get { return new WindowsPrincipal(WindowsIdentity.GetCurrent()).IsInRole(WindowsBuiltInRole.Administrator); }
        }

        [STAThread]
        static int Main(string[] args)
        {
            var job = args.Length > 0 ? args[0] : "";
            try
            {
                if (job == "--service") { ServiceBase.Run(new Service()); return 0; }
                if (job == "--agent" && args.Length > 1) { new Agent().Run(args[1]); return 0; }
                if (job == "--selftest")
                {
                    // The published test values for these codes.
                    var secret = Totp.Encode(Encoding.ASCII.GetBytes("12345678901234567890"));
                    return Totp.At(secret, 1) == "287082" && Totp.At(secret, 37037036) == "081804" && Totp.Match(secret, "000000x", -1) < 0 ? 0 : 1;
                }
                if (!Administrator) return 2;
                // For the build's own check of the setup screen: a made-up key, pictured and closed.
                if (job == "--preview" && args.Length > 1)
                {
                    // Each window in turn, with a made-up key. Nothing is installed or changed.
                    Native.SetProcessDPIAware();
                    Application.EnableVisualStyles();
                    KeyScreen.Show(Totp.NewSecret(), Path.Combine(args[1], "setup-key.png"));
                    for (int page = 0; page < 2; page++)
                        using (var window = new SetupWindow())
                        {
                            if (page == 0) window.Welcome(); else window.Done();
                            window.TopMost = true;
                            Look.PictureAndClose(window, Path.Combine(args[1], page == 0 ? "setup-start.png" : "setup-done.png"));
                            Application.Run(window);
                        }
                    return 0;
                }
                if (job == "--install-quiet") { Console.WriteLine(Setup.Install(args.Length > 1 ? args[1] : Setup.SessionAccount())); return 0; }
                if (job == "--remove-quiet") { Setup.Remove(); return 0; }
                Application.EnableVisualStyles();
                Application.Run(new SetupWindow());
                return 0;
            }
            catch (Exception error)
            {
                Console.Error.WriteLine(error);
                return 1;
            }
        }
    }
}

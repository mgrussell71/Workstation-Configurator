// PowerApi.cs - thin wrapper over powrprof.dll for Workstation Configurator.
// Compiled at run time with Add-Type (Windows PowerShell 5.1 / C# 5). Keep this file ASCII-only.
using System;
using System.Runtime.InteropServices;
using System.Text;

namespace WcPower
{
    public static class Api
    {
        [DllImport("powrprof.dll")]
        static extern uint PowerGetActiveScheme(IntPtr userRootPowerKey, out IntPtr activePolicyGuid);

        [DllImport("powrprof.dll")]
        static extern uint PowerSetActiveScheme(IntPtr userRootPowerKey, ref Guid schemeGuid);

        [DllImport("powrprof.dll")]
        static extern uint PowerReadACValueIndex(IntPtr rootPowerKey, ref Guid schemeGuid, ref Guid subGroupGuid, ref Guid settingGuid, out uint value);

        [DllImport("powrprof.dll")]
        static extern uint PowerReadDCValueIndex(IntPtr rootPowerKey, ref Guid schemeGuid, ref Guid subGroupGuid, ref Guid settingGuid, out uint value);

        [DllImport("powrprof.dll")]
        static extern uint PowerWriteACValueIndex(IntPtr rootPowerKey, ref Guid schemeGuid, ref Guid subGroupGuid, ref Guid settingGuid, uint value);

        [DllImport("powrprof.dll")]
        static extern uint PowerWriteDCValueIndex(IntPtr rootPowerKey, ref Guid schemeGuid, ref Guid subGroupGuid, ref Guid settingGuid, uint value);

        [DllImport("kernel32.dll")]
        static extern IntPtr LocalFree(IntPtr mem);

        [DllImport("shlwapi.dll", CharSet = CharSet.Unicode)]
        static extern int SHLoadIndirectString(string source, StringBuilder outBuf, int outSize, IntPtr reserved);

        static void Check(uint rc, string what)
        {
            if (rc != 0) throw new System.ComponentModel.Win32Exception((int)rc, what + " failed: " + new System.ComponentModel.Win32Exception((int)rc).Message);
        }

        public static Guid GetActiveScheme()
        {
            IntPtr p;
            Check(PowerGetActiveScheme(IntPtr.Zero, out p), "PowerGetActiveScheme");
            try { return (Guid)Marshal.PtrToStructure(p, typeof(Guid)); }
            finally { LocalFree(p); }
        }

        public static void SetActiveScheme(Guid scheme)
        {
            Check(PowerSetActiveScheme(IntPtr.Zero, ref scheme), "PowerSetActiveScheme");
        }

        [DllImport("powrprof.dll")]
        static extern uint CallNtPowerInformation(int level, IntPtr input, uint inputSize, byte[] output, uint outputSize);

        // SYSTEM_POWER_CAPABILITIES: [6] = the PC can hibernate (S4), [8] = there is a hibernation file.
        public static byte[] Capabilities()
        {
            var b = new byte[76];
            Check(CallNtPowerInformation(4, IntPtr.Zero, 0, b, (uint)b.Length), "CallNtPowerInformation");
            return b;
        }

        // Returns the Win32 error code (0 = ok, 2 = setting not found) instead of throwing.
        public static uint TryRead(Guid scheme, Guid sub, Guid setting, bool ac, out uint value)
        {
            return ac ? PowerReadACValueIndex(IntPtr.Zero, ref scheme, ref sub, ref setting, out value)
                      : PowerReadDCValueIndex(IntPtr.Zero, ref scheme, ref sub, ref setting, out value);
        }

        public static void Write(Guid scheme, Guid sub, Guid setting, bool ac, uint value)
        {
            if (ac) Check(PowerWriteACValueIndex(IntPtr.Zero, ref scheme, ref sub, ref setting, value), "PowerWriteACValueIndex");
            else Check(PowerWriteDCValueIndex(IntPtr.Zero, ref scheme, ref sub, ref setting, value), "PowerWriteDCValueIndex");
        }

        // Power mode (Windows Settings > Power & battery), one for each power source. Windows keeps it in a key only
        // its power service may write, so it is changed through these functions, as Settings does.
        [DllImport("powrprof.dll")]
        static extern uint PowerGetUserConfiguredACPowerMode(out Guid mode);

        [DllImport("powrprof.dll")]
        static extern uint PowerGetUserConfiguredDCPowerMode(out Guid mode);

        [DllImport("powrprof.dll")]
        static extern uint PowerSetUserConfiguredACPowerMode(ref Guid mode);

        [DllImport("powrprof.dll")]
        static extern uint PowerSetUserConfiguredDCPowerMode(ref Guid mode);

        // False when this Windows has no such function or it fails.
        public static bool TryGetPowerMode(bool ac, out Guid mode)
        {
            mode = Guid.Empty;
            try { return (ac ? PowerGetUserConfiguredACPowerMode(out mode) : PowerGetUserConfiguredDCPowerMode(out mode)) == 0; }
            catch (EntryPointNotFoundException) { return false; }
        }

        public static void SetPowerMode(bool ac, Guid mode)
        {
            try
            {
                if (ac) Check(PowerSetUserConfiguredACPowerMode(ref mode), "PowerSetUserConfiguredACPowerMode");
                else Check(PowerSetUserConfiguredDCPowerMode(ref mode), "PowerSetUserConfiguredDCPowerMode");
            }
            catch (EntryPointNotFoundException) { throw new NotSupportedException("This version of Windows cannot set Power mode for each power source."); }
        }

        // Resolves "@%SystemRoot%\system32\powrprof.dll,-129,Fallback" style strings.
        public static string Indirect(string s)
        {
            if (string.IsNullOrEmpty(s) || s[0] != '@') return s;
            var sb = new StringBuilder(1024);
            if (SHLoadIndirectString(Environment.ExpandEnvironmentVariables(s), sb, sb.Capacity, IntPtr.Zero) == 0) return sb.ToString();
            int i = s.IndexOf(",-");
            if (i >= 0) { int j = s.IndexOf(',', i + 2); if (j >= 0) return s.Substring(j + 1); }
            return s;
        }
    }
}

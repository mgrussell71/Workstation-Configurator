// RegSnapshot.cs - fast registry snapshot + diff for Workstation Configurator "watch mode".
// Compiled at runtime by Add-Type (Windows PowerShell 5.1 / C# 5). Keep this file ASCII-only.
using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;

namespace WcSnap
{
    public class SnapChange
    {
        public string Type;     // added, changed, removed, keyAdded, keyRemoved
        public string Path;
        public string Name;
        public string Kind;
        public string Data;
        public string OldKind;
        public string OldData;
    }

    public class SnapResult
    {
        public Dictionary<string, string> Entries = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        public int KeyCount;
        public int ValueCount;
        public int Errors;
        public double Seconds;
    }

    public static class Snapshot
    {
        const char Sep = '\u0001';

        public static SnapResult Take(string[] hives, string[] subKeys, string[] displays, string[] excludes)
        {
            DateTime start = DateTime.UtcNow;
            SnapResult result = new SnapResult();
            List<string> ex = new List<string>();
            if (excludes != null)
            {
                foreach (string e in excludes) { if (!string.IsNullOrEmpty(e)) ex.Add(e.TrimEnd('\\')); }
            }
            for (int i = 0; i < hives.Length; i++)
            {
                RegistryHive hive = (RegistryHive)Enum.Parse(typeof(RegistryHive), hives[i]);
                using (RegistryKey baseKey = RegistryKey.OpenBaseKey(hive, RegistryView.Registry64))
                {
                    RegistryKey root = string.IsNullOrEmpty(subKeys[i]) ? baseKey : Open(baseKey, subKeys[i]);
                    if (root == null) continue;
                    try { Walk(root, displays[i], ex, result); }
                    finally { if (!object.ReferenceEquals(root, baseKey)) root.Close(); }
                }
            }
            result.Seconds = (DateTime.UtcNow - start).TotalSeconds;
            return result;
        }

        static RegistryKey Open(RegistryKey parent, string name)
        {
            try { return parent.OpenSubKey(name, false); } catch { return null; }
        }

        static bool IsExcluded(string path, List<string> ex)
        {
            foreach (string e in ex)
            {
                if (path.Length >= e.Length && path.StartsWith(e, StringComparison.OrdinalIgnoreCase)
                    && (path.Length == e.Length || path[e.Length] == '\\')) return true;
            }
            return false;
        }

        static void Walk(RegistryKey key, string display, List<string> ex, SnapResult result)
        {
            if (IsExcluded(display, ex)) return;
            result.KeyCount++;
            result.Entries["K\t" + display] = "";
            string[] names;
            try { names = key.GetValueNames(); } catch { result.Errors++; names = new string[0]; }
            foreach (string n in names)
            {
                try
                {
                    RegistryValueKind kind = key.GetValueKind(n);
                    object raw = key.GetValue(n, null, RegistryValueOptions.DoNotExpandEnvironmentNames);
                    result.Entries["V\t" + display + "\t" + n] = kind.ToString() + Sep + Serialize(kind, raw);
                    result.ValueCount++;
                }
                catch { result.Errors++; }
            }
            string[] subs;
            try { subs = key.GetSubKeyNames(); } catch { result.Errors++; return; }
            foreach (string s in subs)
            {
                RegistryKey child = Open(key, s);
                if (child == null) { result.Errors++; continue; }
                try { Walk(child, display + "\\" + s, ex, result); }
                finally { child.Close(); }
            }
        }

        static string Serialize(RegistryValueKind kind, object raw)
        {
            if (raw == null) return "";
            string s;
            if ((kind == RegistryValueKind.String || kind == RegistryValueKind.ExpandString) && raw is string)
                s = (string)raw;
            else if (kind == RegistryValueKind.MultiString && raw is string[])
                s = string.Join(" | ", (string[])raw);
            else if (kind == RegistryValueKind.DWord && raw is int)
                s = unchecked((uint)(int)raw).ToString();
            else if (kind == RegistryValueKind.QWord && raw is long)
                s = unchecked((ulong)(long)raw).ToString();
            else if (raw is byte[])
                s = BitConverter.ToString((byte[])raw).Replace("-", ",").ToLowerInvariant();
            else
                s = raw.ToString();
            if (s.Length > 400)
            {
                s = s.Substring(0, 160) + "... [" + s.Length + " chars, sha1 " + Sha1(s) + "]";
            }
            return s;
        }

        static string Sha1(string s)
        {
            using (SHA1 sha = SHA1.Create())
            {
                byte[] h = sha.ComputeHash(Encoding.UTF8.GetBytes(s));
                return BitConverter.ToString(h).Replace("-", "").Substring(0, 12).ToLowerInvariant();
            }
        }

        static SnapChange MakeValue(string type, string entryKey, string newVal, string oldVal)
        {
            // entryKey = "V\t<path>\t<name>"
            string rest = entryKey.Substring(2);
            int tab = rest.IndexOf('\t');
            SnapChange c = new SnapChange();
            c.Type = type;
            c.Path = rest.Substring(0, tab);
            c.Name = rest.Substring(tab + 1);
            if (newVal != null) { int i = newVal.IndexOf(Sep); c.Kind = newVal.Substring(0, i); c.Data = newVal.Substring(i + 1); }
            if (oldVal != null) { int i = oldVal.IndexOf(Sep); c.OldKind = oldVal.Substring(0, i); c.OldData = oldVal.Substring(i + 1); }
            return c;
        }

        static bool UnderAny(string path, HashSet<string> parents)
        {
            int i = path.LastIndexOf('\\');
            while (i > 0)
            {
                string p = path.Substring(0, i);
                if (parents.Contains(p)) return true;
                i = p.LastIndexOf('\\');
            }
            return false;
        }

        public static SnapChange[] Diff(SnapResult before, SnapResult after)
        {
            List<SnapChange> raw = new List<SnapChange>();
            HashSet<string> removedKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            HashSet<string> touchedKeys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (KeyValuePair<string, string> kv in after.Entries)
            {
                string old;
                if (before.Entries.TryGetValue(kv.Key, out old))
                {
                    if (!string.Equals(old, kv.Value, StringComparison.Ordinal)) raw.Add(MakeValue("changed", kv.Key, kv.Value, old));
                }
                else if (kv.Key.StartsWith("K\t"))
                {
                    SnapChange c = new SnapChange();
                    c.Type = "keyAdded"; c.Path = kv.Key.Substring(2);
                    raw.Add(c);
                }
                else
                {
                    raw.Add(MakeValue("added", kv.Key, kv.Value, null));
                }
            }
            foreach (KeyValuePair<string, string> kv in before.Entries)
            {
                if (after.Entries.ContainsKey(kv.Key)) continue;
                if (kv.Key.StartsWith("K\t"))
                {
                    SnapChange c = new SnapChange();
                    c.Type = "keyRemoved"; c.Path = kv.Key.Substring(2);
                    raw.Add(c);
                    removedKeys.Add(c.Path);
                }
                else
                {
                    raw.Add(MakeValue("removed", kv.Key, null, kv.Value));
                }
            }

            // Keys that will be created implicitly by an added value or a deeper added key.
            // An added value implies its key and all ancestors; an added key implies its ancestors.
            foreach (SnapChange c in raw)
            {
                if (c.Type != "added" && c.Type != "keyAdded") continue;
                if (c.Type == "added") touchedKeys.Add(c.Path);
                string p = c.Path;
                int i = p.LastIndexOf('\\');
                while (i > 0) { p = p.Substring(0, i); touchedKeys.Add(p); i = p.LastIndexOf('\\'); }
            }

            List<SnapChange> list = new List<SnapChange>();
            foreach (SnapChange c in raw)
            {
                if (c.Type == "removed" && removedKeys.Contains(c.Path)) continue;
                if (c.Type == "keyRemoved" && UnderAny(c.Path, removedKeys)) continue;
                if (c.Type == "keyAdded" && touchedKeys.Contains(c.Path)) continue;
                list.Add(c);
            }
            list.Sort(delegate (SnapChange a, SnapChange b)
            {
                int r = string.Compare(a.Path, b.Path, StringComparison.OrdinalIgnoreCase);
                if (r != 0) return r;
                return string.Compare(a.Name ?? "", b.Name ?? "", StringComparison.OrdinalIgnoreCase);
            });
            return list.ToArray();
        }
    }
}

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Management.Automation;
using System.Management.Automation.Runspaces;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Map = System.Collections.Generic.Dictionary<string, object>;

internal sealed partial class Bridge : Form
{
    readonly Button read = new Button { Text = "Прочитать сборку", AutoSize = true };
    readonly Button save = new Button { Text = "Сохранить JSON", AutoSize = true, Enabled = false };
    readonly Label status = new Label { Dock = DockStyle.Top, Height = 44, AutoEllipsis = true };
    readonly TreeView tree = new TreeView { Dock = DockStyle.Fill, ShowNodeToolTips = true };
    readonly TextBox errors = new TextBox { Dock = DockStyle.Bottom, Height = 95, Multiline = true,
        ReadOnly = true, ScrollBars = ScrollBars.Vertical };
    string json;
    bool reading;

    internal Bridge()
    {
        Text = "Abelle CAD Bridge v0.2.1";
        Width = 960;
        Height = 690;
        var buttons = new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true };
        buttons.Controls.AddRange(new Control[] { read, save });
        SetupImport(buttons);
        status.Text = "Откройте сборку в КОМПАС-3D и нажмите «Прочитать сборку».";
        read.Click += delegate { ReadAssembly(); };
        save.Click += delegate { SaveSnapshot(); };
    }

    static string CaptureAssembly()
    {
        var settings = InitialSessionState.CreateDefault();
        settings.ExecutionPolicy = Microsoft.PowerShell.ExecutionPolicy.Bypass;
        using (var runspace = RunspaceFactory.CreateRunspace(settings))
        {
            runspace.ApartmentState = ApartmentState.STA;
            runspace.ThreadOptions = PSThreadOptions.ReuseThread;
            runspace.Open();
            using (var shell = PowerShell.Create())
            {
                shell.Runspace = runspace;
                shell.AddCommand(Path.Combine(Path.GetDirectoryName(typeof(Bridge).Assembly.Location), "ReadAssembly.ps1"));
                var result = shell.Invoke();
                if (shell.HadErrors) throw new InvalidOperationException(shell.Streams.Error[0].ToString());
                if (result.Count != 1) throw new InvalidDataException("Коннектор не вернул снимок.");
                return result[0].ToString();
            }
        }
    }

    void ReadAssembly()
    {
        reading = true;
        read.Enabled = save.Enabled = false;
        tree.Nodes.Clear();
        errors.Clear();
        json = null;
        ClearPlan();
        status.Text = "Чтение активной сборки и вычисление SHA-256…";
        var worker = new BackgroundWorker();
        worker.DoWork += delegate(object sender, DoWorkEventArgs e) { e.Result = CaptureAssembly(); };
        worker.RunWorkerCompleted += delegate(object sender, RunWorkerCompletedEventArgs e) {
            worker.Dispose();
            if (IsDisposed) return;
            try {
                if (e.Error != null) throw e.Error;
                Display((string)e.Result);
            } catch (Exception ex) {
                status.Text = "Не удалось прочитать сборку.";
                errors.Text = ex.Message;
            } finally { reading = false; UpdateActions(); }
        };
        worker.RunWorkerAsync();
    }

    internal void Display(string data)
    {
        var parser = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
        var snapshot = parser.Deserialize<Map>(data);
        if ((string)snapshot["Schema"] != "abelle.cad-graph.snapshot/1")
            throw new InvalidDataException("Неизвестная схема снимка.");
        var nodes = new Dictionary<string, TreeNode>();
        var messages = new List<string>();
        tree.BeginUpdate();
        try {
            foreach (Map row in (System.Collections.IEnumerable)snapshot["Occurrences"]) {
                string pos = (string)row["Position"];
                var node = new TreeNode(String.Format("{0}  {1}  {2}  [исп. {3}]{4}", pos, row["Marking"],
                    row["Name"], row["EmbodimentIndex"], Equals(row["DocumentKind"], "Local") ? "  (локальный)" : ""));
                node.ToolTipText = Convert.ToString(row["FileName"]);
                nodes.Add(pos, node);
                string parent = Convert.ToString(row["ParentPosition"]);
                (parent.Length == 0 ? tree.Nodes : nodes[parent].Nodes).Add(node);
                if (!String.IsNullOrEmpty(Convert.ToString(row["EmbodimentError"])))
                    messages.Add(pos + " — " + row["EmbodimentError"]);
            }
            tree.Nodes[0].Expand();
        } finally { tree.EndUpdate(); }
        foreach (Map error in (System.Collections.IEnumerable)snapshot["TraversalErrors"])
            messages.Add(error["Position"] + " — " + error["Message"]);
        foreach (Map doc in (System.Collections.IEnumerable)snapshot["Documents"])
            if (Equals(doc["DocumentKind"], "Physical") && !Equals(doc["FileMetadataStatus"], "hashed"))
                messages.Add(doc["FileName"] + " — " + doc["FileMetadataStatus"] + " " + doc["FileMetadataError"]);
        var stats = (Map)snapshot["Statistics"];
        var flags = (Map)snapshot["Completeness"];
        if (Equals(flags["DepthLimitReached"], true)) messages.Add("Достигнут предел глубины.");
        if (Equals(flags["OccurrenceLimitReached"], true)) messages.Add("Достигнут предел числа вхождений.");
        status.Text = String.Format("{0}\r\nВхождений: {1}   Физических файлов: {2}   Локальных вхождений: {3}   Полнота дерева: {4}   Метаданных: {5}",
            ((Map)snapshot["Source"])["ActiveDocument"], stats["RecordedOccurrences"], stats["PhysicalDocumentGroups"],
            stats["LocalComponentOccurrences"], flags["TreeComplete"], flags["MetadataComplete"]);
        errors.Lines = messages.Count == 0 ? new string[] { "Ошибок чтения не зарегистрировано." } : messages.ToArray();
        json = data;
        save.Enabled = true;
        UpdateActions();
    }

    void SaveSnapshot()
    {
        using (var dialog = new SaveFileDialog { Filter = "Снимок JSON (*.json)|*.json", DefaultExt = "json",
            FileName = "Abelle-CAD-Snapshot.json" }) {
            if (dialog.ShowDialog(this) != DialogResult.OK) return;
            try { WriteSnapshot(dialog.FileName); }
            catch (Exception ex) { MessageBox.Show(this, ex.Message, "Ошибка сохранения"); }
        }
    }

    internal void WriteSnapshot(string path)
    {
        if (!String.Equals(Path.GetExtension(path), ".json", StringComparison.OrdinalIgnoreCase))
            throw new IOException("Выберите файл с расширением .json.");
        File.WriteAllText(path, json, new UTF8Encoding(false));
    }

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.Run(new Bridge());
    }
}

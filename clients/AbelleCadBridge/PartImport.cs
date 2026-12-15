using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Runtime.InteropServices;
using System.ComponentModel;
using System.Text;
using Map = System.Collections.Generic.Dictionary<string, object>;

internal static class PartImport
{
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern bool MoveFileEx(string source,string destination,int flags);

    internal static void Save(string path, Dictionary<string,Map> journal) {
        string temp=path+"."+Guid.NewGuid().ToString("N")+".tmp";
        try {
            byte[] bytes=Encoding.UTF8.GetBytes(Data.Json().Serialize(journal));
            using(var stream=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
                stream.Write(bytes,0,bytes.Length);
                stream.Flush(true);
            }
            const int replaceExisting=1, writeThrough=8;
            for(int attempt=0;!MoveFileEx(temp,path,replaceExisting | writeThrough);attempt++){
                int code=Marshal.GetLastWin32Error();
                if(attempt>=5 || (code!=5 && code!=32 && code!=33))
                    throw new IOException("Не удалось сохранить журнал "+path+" (Win32 "+code+")",new Win32Exception(code));
                System.Threading.Thread.Sleep(40*(attempt+1));
            }
        } finally {if(File.Exists(temp))File.Delete(temp);}
    }

    static bool ValidId(string value) {
        Guid id;
        return Guid.TryParse(value,out id) && id!=Guid.Empty;
    }

    internal static string JournalPath(Cascadia api) {
        if(api.Import==null)throw new IOException("Откройте сохранённый импорт или подготовьте новый план.");
        return api.Import.PathName;
    }

    internal static string Run(Cascadia api,List<Proposal> rows,IProgress<string> progress) {
        string path=JournalPath(api);
        using(var guard=new FileStream(path+".lock",FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None)) {
            var journal=api.Import.Read(api);
            Reuse.Check(api,rows,journal,path);
            var pending=new List<Proposal>();
            var seen=new HashSet<string>();
            foreach(var p in rows) {
                if(String.IsNullOrEmpty(p.Key) || !seen.Add(p.Key))throw new IOException("Неоднозначный ключ плана: "+p.Key);
                Map entry;
                if(journal.TryGetValue(p.Key,out entry)) {
                    if((entry.S("state")!="created" && entry.S("state")!="reused") || !ValidId(entry.S("partId")) || !ValidId(entry.S("masterId")))
                        throw new IOException("Сверьте результат предыдущего запроса с Cascadia: "+p.Key+"\nЖурнал: "+path);
                    if(entry.S("designId")!=p.TargetDesign || (!String.IsNullOrEmpty(p.ConfirmedPart) && entry.S("partId")!=p.ConfirmedPart))
                        throw new IOException("Назначение расходится с журналом: "+p.Key);
                    continue;
                }
                if(!String.IsNullOrEmpty(p.Reason) || !ValidId(p.TargetDesign))
                    throw new IOException("Проверьте строку "+p.Key+" "+p.Reason);
                if(String.IsNullOrEmpty(p.ConfirmedPart))pending.Add(p);
            }
            int created=0;
            foreach(var p in pending) {
                api.Import.Checkpoint();
                api.Import.ActiveKey=p.Key;
                progress.Report(String.Format("Создание {0}/{1} • {2}",created+1,pending.Count,p.Name));
                var entry=new Map {{"state","pending"},{"server",api.Server},{"designId",p.TargetDesign},{"name",p.Name},
                    {"marking",p.Marking},{"embodimentIndex",p.Embodiment},{"objectType",p.Type}};
                journal.Add(p.Key,entry);
                Save(path,journal);
                try {
                    var item=api.CreatePart(p);
                    if(!ValidId(item.S("id")) || !ValidId(item.S("masterId")))throw new IOException("Ответ без идентификаторов Part.");
                    entry["partId"]=item["id"]; entry["masterId"]=item["masterId"]; entry["state"]="created";
                    Save(path,journal);
                    created++;
                    api.Import.Completed("Part",p.Key,journal);
                } catch(Exception ex) {
                    if(ex is Cascadia.AccessRefused || ex is OperationCanceledException || ex is RequestPacing.Rejected){
                        journal.Remove(p.Key);Save(path,journal);throw;
                    }
                    throw new IOException(p.Key+" — "+ex.Message+"\nСоздано до ошибки: "+created+". Сверьте результат с сервером. Журнал: "+path,ex);
                }
            }
            return String.Format("Создано: {0}. Пропущено: {1}.\nЖурнал: {2}",created,rows.Count-created,path);
        }
    }
}

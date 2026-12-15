using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Threading;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed class AssemblyImport : IProgress<string>
{
    readonly Cascadia api;
    readonly Map plan;
    readonly List<Proposal> parts;
    readonly List<Map> docs,lines;
    readonly HashSet<string> done=new HashSet<string>();
    readonly IProgress<string> progress;
    readonly CancellationToken stop;
    readonly List<string> outcomes=new List<string>();
    int total;
    string stage="Проверка плана";
    internal long Bytes;
    internal List<Recovery.Operation> Verified {get;private set;}
    internal AssemblyImport(Cascadia api,Map plan,IProgress<string> progress,CancellationToken stop){
        this.api=api;this.plan=plan;this.progress=progress;this.stop=stop;
        parts=(List<Proposal>)plan["parts"];docs=(List<Map>)plan["physicalDocuments"];
        lines=Data.Json().Deserialize<List<Map>>(Data.Json().Serialize(plan["bom"]));
    }
    internal void Checkpoint(){stop.ThrowIfCancellationRequested();}
    internal void Completed(string step,string key){done.Add(step+"|"+key);Report("");}
    public void Report(string detail){
        progress.Report(String.Format("{0} • {1}/{2} операций • {3:N0} байт\n{4}",stage,done.Count,total,Bytes,detail));
    }
    void Inspect(bool final,string completedStep=null){
        Verified=api.Import.Inspect(api,plan);
        var rows=Verified.Where(r=>r.Step!="Последняя ошибка").ToList();
        total=rows.Count;
        done.Clear();
        foreach(var r in rows.Where(r=>r.State==Recovery.Done))done.Add(r.Step+"|"+r.ObjectKey);
        var issue=rows.FirstOrDefault(r=>r.Blocks || ((final || r.Step==completedStep) && r.State!=Recovery.Done));
        if(issue!=null)throw new IOException(issue.ObjectKey+" — "+issue.State+". "+issue.Detail);
    }
    internal string Preview(){
        if(parts.Count==0 || ((List<object>)plan["structuralConflicts"]).Count!=0)
            throw new IOException("План пуст или содержит структурные конфликты.");
        Inspect(false);
        var j=api.Import.Read(api);
        var designs=new HashSet<string>(api.Designs().Select(d=>d.S("id")));
        if(parts.Any(p=>!designs.Contains(p.TargetDesign)))throw new IOException("Назначьте каждой строке доступный Design.");
        Reuse.Check(api,parts,j,api.Import.PathName,false);
        BomImport.Preview(api,parts,lines,j);
        var groups=parts.ToLookup(p=>p.DocumentKey);
        if(!new HashSet<string>(docs.Select(d=>d.S("DocumentKey"))).SetEquals(groups.Select(g=>g.Key)) ||
            docs.Select(d=>d.S("DocumentKey")).Distinct().Count()!=docs.Count)throw new IOException("Список физических документов расходится со строками Parts.");
        long size=0;int upload=0,reused=0;
        foreach(var doc in docs){
            Checkpoint();
            string key=doc.S("DocumentKey");
            int index;
            if(groups[key].Any(p=>!Int32.TryParse(p.Embodiment,out index) || index<0))throw new IOException("Проверьте индекс исполнения: "+key);
            if(j.ContainsKey("vault:"+key))continue;
            if(j.ContainsKey("reuse:"+key)){reused++;continue;}
            using(var f=VaultImport.OpenVerified(doc)){size=checked(size+f.Length);}
            upload++;
        }
        int newParts=parts.Count(p=>!j.ContainsKey(p.Key));
        int reusedParts=parts.Count(p=>j.ContainsKey(p.Key) && j[p.Key].S("state")=="reused");
        return String.Format("Сервер {0}\nСоздать Parts: {1}. Повторно использовать Parts: {2}. Ранее создано: {3}. Строк BOM: {4}.\nЗагрузить документов: {5} ({6:N0} байт). Повторно использовать документов: {7}. Ранее загружено: {8}.",
            api.Server,newParts,reusedParts,parts.Count-newParts-reusedParts,lines.Count,upload,size,reused,docs.Count-upload-reused);
    }

    internal string Run(Dictionary<string,Proposal> owners){
        var session=api.Import;
        if(Interlocked.CompareExchange(ref session.Workflow,this,null)!=null)throw new IOException("Импорт уже выполняется.");
        try{
            session.ActiveKey=null;
            Checkpoint();Preview();
            var j=session.Read(api);
            foreach(var doc in docs){
                string key=doc.S("DocumentKey");
                Map saved;
                Proposal owner;
                if(j.TryGetValue("vault:"+key,out saved)){
                    if(owners.TryGetValue(key,out owner) && owner.Key!=saved.S("ownerKey"))throw new IOException("Другой владелец: "+key);
                    continue;
                }
                if(parts.Any(p=>p.DocumentKey==key && !String.IsNullOrEmpty(p.ConfirmedDocument))){
                    if(owners.ContainsKey(key))throw new IOException("Противоречивое решение по документу: "+key);
                }else if(!owners.TryGetValue(key,out owner) || !parts.Contains(owner) || owner.DocumentKey!=key || owner.Matches.Count!=0)
                    throw new IOException("Не выбран Part-владелец: "+key);
            }
            plan["uploadOwners"]=owners.ToDictionary(p=>p.Key,p=>(object)p.Value.Key);
            session.SavePlan(api,plan);
            SaveResult("Выполняется");
            Stage("Part",()=>PartImport.Run(api,parts,this));
            Stage("BOM",()=>BomImport.Run(api,parts,lines,this));
            Stage("Vault",()=>VaultImport.Run(api,docs,parts,owners,this));
            Stage("Привязка CAD",()=>CadBindings.Run(api,parts,docs,this));
            stage="Итоговая сверка";Checkpoint();Report("");
            Inspect(true);
            SaveResult("Завершён");Report("Сверка завершена");
            return String.Join(Environment.NewLine,outcomes)+Environment.NewLine+String.Format("Подтверждено операций: {0}/{1}. Передано за запуск: {2:N0} байт.",done.Count,total,Bytes);
        }catch(OperationCanceledException){SaveResult("Остановлен");throw;}
        catch(Exception ex){session.Failure(api,stage,ex);SaveResult("Ошибка");throw;}
        finally{Interlocked.Exchange(ref session.Workflow,null);}
    }
    void Stage(string name,Func<string> run){
        stage=name;api.Import.ActiveKey=null;Checkpoint();Report("");
        outcomes.Add(name+" — "+run());
        Checkpoint();Inspect(false,name);
    }
    void SaveResult(string state){
        var j=api.Import.Read(api);
        if(state=="Завершён")j.Remove("$error");
        var summary=api.Import.Progress.Measure(j);
        j["$run"]=new Map{{"state",state},{"stage",stage},{"completed",summary.Completed},{"total",summary.Total},{"bytesSent",Bytes},
            {"outcomes",outcomes.ToArray()},{"utc",DateTime.UtcNow.ToString("o")}};
        PartImport.Save(api.Import.PathName,j);
    }
}

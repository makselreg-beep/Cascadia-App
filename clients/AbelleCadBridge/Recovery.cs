using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using Map=System.Collections.Generic.Dictionary<string,object>;
using Journal=System.Collections.Generic.Dictionary<string,System.Collections.Generic.Dictionary<string,object>>;

internal sealed class Recovery : IDisposable
{
    internal static readonly string Folder=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Abelle","CadBridge","Imports");
    internal readonly string PathName,Id;
    readonly FileStream lease;
    internal string ActiveKey;
    internal AssemblyImport Workflow;
    internal void Checkpoint(){if(Workflow!=null)Workflow.Checkpoint();}
    internal ImportProgress Progress;
    internal IProgress<string> ProgressView;
    internal void Completed(string stage,string key,Journal journal){
        Progress.Observe(new Operation{Step=stage,ObjectKey=key,State=Done});
        if(ProgressView!=null)ProgressView.Report(Progress.Measure(journal).Text);
        if(Workflow!=null)Workflow.Completed(stage,key);
    }
    internal const string Waiting="Ожидает выполнения", Done="Выполнена", Unknown="Неопределённый результат", Conflict="Конфликт", Error="Ошибка";

    Recovery(string path){
        Directory.CreateDirectory(Folder);
        Id=ImportId(Path.GetFileNameWithoutExtension(path),"имя журнала");
        PathName=Path.Combine(Folder,Id+".json");
        if(!String.Equals(Path.GetFullPath(path),PathName,StringComparison.OrdinalIgnoreCase))
            throw new IOException("Откройте оригинал журнала в "+Folder);
        lease=new FileStream(PathName+".session",FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None);
    }
    public void Dispose(){lease.Dispose();}
    static string Hash(string text){
        using(var h=SHA256.Create())return BitConverter.ToString(h.ComputeHash(Encoding.UTF8.GetBytes(text)));
    }
    internal Journal Read(Cascadia api){
        var j=Data.Json().Deserialize<Journal>(File.ReadAllText(PathName));
        Map m;
        if(!j.TryGetValue("$import",out m) || m.S("schema")!="abelle.import/1" || m.S("id")!=Id ||
            m.S("server")!=api.Server || m.S("user")!=api.UserId || m.S("sha256")!=Hash(m.S("plan")))
            throw new IOException("Журнал не соответствует импорту, серверу, пользователю или сохранённому плану.");
        return j;
    }
    internal static Recovery Create(Cascadia api,Map plan){
        var r=new Recovery(Path.Combine(Folder,Guid.NewGuid().ToString("N")+".json"));
        try{
            plan["importId"]=r.Id;
            var m=new Map{{"schema","abelle.import/1"},{"id",r.Id},{"server",api.Server},{"user",api.UserId}};
            string data=Data.Json().Serialize(plan);
            m["plan"]=data;m["sha256"]=Hash(data);
            PartImport.Save(r.PathName,new Journal{{"$import",m}});
            r.Progress=new ImportProgress(plan);
            return r;
        }catch{r.Dispose();throw;}
    }
    static string ImportId(string value,string field){
        Guid id;
        if(!Guid.TryParseExact(value,"N",out id))
            throw new InvalidDataException("Открытие импорта: "+field+" = «"+value+"». Ожидался GUID из 32 шестнадцатеричных цифр.");
        return id.ToString("N");
    }
    internal static string JournalForSelection(string path){
        Guid filenameId;
        if(Guid.TryParseExact(Path.GetFileNameWithoutExtension(path),"N",out filenameId) &&
            String.Equals(Path.GetDirectoryName(Path.GetFullPath(path)),Folder,StringComparison.OrdinalIgnoreCase))
            return path;
        var selected=Data.Json().Deserialize<Map>(File.ReadAllText(path));
        if(selected==null)throw new InvalidDataException("Открытие импорта: выбран пустой документ.");
        string id=ImportId(selected.S("importId"),"importId экспортированного плана");
        string journal=Path.Combine(Folder,id+".json");
        if(!File.Exists(journal))throw new FileNotFoundException("Журнал импорта отсутствует: "+journal);
        return journal;
    }
    internal static Recovery Open(Cascadia api,string path,out Map plan){
        var r=new Recovery(path);
        try{
            var json=Data.Json();
            plan=json.Deserialize<Map>(r.Read(api)["$import"].S("plan"));
            if(plan.S("importId")!=r.Id)throw new IOException("Другой исходный план.");
            plan["parts"]=json.ConvertToType<List<Proposal>>(plan["parts"]);
            plan["physicalDocuments"]=plan.Rows("physicalDocuments").ToList();
            plan["structuralConflicts"]=((System.Collections.IEnumerable)plan["structuralConflicts"]).Cast<object>().ToList();
            r.Progress=new ImportProgress(plan);
            return r;
        }catch{r.Dispose();throw;}
    }
    internal void SavePlan(Cascadia api,Map plan){
        if(plan.S("importId")!=Id)throw new IOException("Другой исходный план.");
        var j=Read(api);
        string data=Data.Json().Serialize(plan);
        if(data==j["$import"].S("plan"))return;
        j["$import"]["plan"]=data;j["$import"]["sha256"]=Hash(data);
        PartImport.Save(PathName,j);
    }
    internal void Failure(Cascadia api,string stage,Exception ex){
        var j=Read(api);
        j["$error"]=new Map{{"key",ActiveKey??stage},{"message",ex.Message}};
        PartImport.Save(PathName,j);ActiveKey=null;
    }

    internal sealed class Operation {
        internal bool Blocks;
        public string Step {get;set;} public string ObjectKey {get;set;}
        public string State {get;set;} public string Detail {get;set;}
    }
    internal List<Operation> Inspect(Cascadia api,Map plan){
        var j=Read(api);
        var result=new List<Operation>();
        Map failure;j.TryGetValue("$error",out failure);
        Action<string,string,string,Func<string>> check=(step,label,key,verify)=>{
            var op=new Operation{Step=step,ObjectKey=label};
            try{op.State=verify();}
            catch(OperationCanceledException){throw;}
            catch(RequestPacing.Rejected){throw;}
            catch(FileNotFoundException ex){op.State=Conflict;op.Detail=ex.Message;}
            catch(InvalidDataException ex){op.State=Conflict;op.Detail=ex.Message;}
            catch(Exception ex){op.State=ex.Message.Contains("Конфликт")?Conflict:Error;op.Detail=ex.Message;}
            op.Blocks=op.State==Unknown || op.State==Conflict || op.State==Error;
            if(op.State==Unknown)op.Detail="Нет однозначного подтверждения. Требуется ручная сверка.";
            if(failure!=null && failure.S("key")==key && op.State!=Done && !(op.State==Waiting && BomImport.RejectedPending(j,key))){
                op.Detail=failure.S("message");if(op.State==Waiting)op.State=Error;
            }
            result.Add(op);
            if(Progress.Observe(op) && ProgressView!=null)ProgressView.Report(Progress.Measure(j).Text);
        };
        var parts=(List<Proposal>)plan["parts"];
        var lines=Data.Json().Deserialize<List<Map>>(Data.Json().Serialize(plan["bom"]));
        foreach(var p in parts){
            Map part;j.TryGetValue(p.Key,out part);
            check("Part",p.Key,p.Key,()=>{
                if(part==null)return Waiting;
                if(part.S("partId")=="")return Unknown;
                var item=api.Part(part.S("partId"));
                if(item.S("id")!=part.S("partId") || item.S("itemType")!="Part" || item.S("masterId")!=part.S("masterId") ||
                    item.S("designId")!=p.TargetDesign || !Equals(item["isCurrent"],true))throw new InvalidDataException("Изменилось сопоставление Part.");
                return Done;
            });
            var edges=lines.Where(l=>l.S("parent")==p.Key).ToList();
            if(edges.Count>0){
                string key="bom:"+(part==null?"":part.S("partId"));
                check("BOM",p.Key,key,()=>{
                    Map b;if(!j.TryGetValue(key,out b))return Waiting;
                    var actual=api.Bom(part.S("partId"));
                    if(actual.Count==0 && b.S("state")=="pending")
                        return BomImport.RejectedPending(j,key) && b.S("partKey")==p.Key && b.S("masterId")==part.S("masterId") &&
                            String.IsNullOrEmpty(p.ConfirmedPart)?Waiting:Unknown;
                    var expected=edges.ToDictionary(l=>j[l.S("child")].S("partId"),l=>Convert.ToDecimal(l["quantity"]));
                    var ids=b.S("state")=="verified"?b.Rows("relationships").ToDictionary(l=>l.S("targetId"),l=>l.S("id")):null;
                    if(actual.Count!=expected.Count || actual.Select(l=>l.S("targetId")).Distinct().Count()!=expected.Count ||
                        actual.Any(l=>!expected.ContainsKey(l.S("targetId")) || expected[l.S("targetId")]!=Convert.ToDecimal(l["quantity"],System.Globalization.CultureInfo.InvariantCulture) ||
                            l.S("option")!="" || l.S("referenceDesignator")!="" || l.S("targetMakeCode")!="" ||
                            (ids!=null && ids[l.S("targetId")]!=l.S("id"))))throw new InvalidDataException("Изменились состав или ID связей BOM.");
                    return Done;
                });
            }
            string bindingKey="binding:"+(part==null?"":part.S("partId"));
            check("Привязка CAD",p.Key,bindingKey,()=>{
                Map b;if(!j.TryGetValue(bindingKey,out b))return Waiting;
                Map file;
                if((!j.TryGetValue("vault:"+p.DocumentKey,out file) && !j.TryGetValue("reuse:"+p.DocumentKey,out file)) ||
                    b.S("documentId")!=file.S("documentId") || b.S("versionId")!=file.S("versionId") ||
                    b.S("partId")!=part.S("partId") || b.S("masterId")!=part.S("masterId") ||
                    Convert.ToInt32(b["embodimentIndex"])!=Int32.Parse(p.Embodiment))throw new InvalidDataException("Привязка расходится с планом.");
                var link=api.Binding(b.S("documentId"),b.S("versionId"),b.S("partId"),Convert.ToInt32(b["embodimentIndex"]),false);
                if(link!=null)return Done;
                if(b.S("state")=="pending")return Waiting; // strict, idempotent POST
                throw new InvalidDataException("Привязка отсутствует.");
            });
        }
        foreach(var doc in (List<Map>)plan["physicalDocuments"]){
            string key=doc.S("DocumentKey");
            check("Vault",key,"vault:"+key,()=>{
                Map receipt;
                if(j.TryGetValue("vault:"+key,out receipt)){
                    if(receipt.S("versionId")=="")return Unknown;
                    VaultImport.VerifyReceipt(api,doc,receipt);return Done;
                }
                if(j.TryGetValue("reuse:"+key,out receipt)){
                    var record=api.CadDocument(receipt.S("documentId"));
                    if(!record.Rows("versions").Any(v=>v.S("versionId")==receipt.S("versionId") &&
                        String.Equals(v.S("fileHash"),doc.S("FileSha256"),StringComparison.OrdinalIgnoreCase)))
                        throw new InvalidDataException("Выбранная версия Vault изменилась.");
                    return Done;
                }
                return Waiting;
            });
        }
        if(failure!=null && !result.Any(o=>o.Detail==failure.S("message")))
            result.Add(new Operation{Step="Последняя ошибка",ObjectKey=failure.S("key"),State=Error,Detail=failure.S("message")});
        return result;
    }
}

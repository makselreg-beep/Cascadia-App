using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal static class CadBindings
{
    sealed class Target {
        internal string Key,Part,Master,Document,Version;
        internal bool RequireExisting;
        internal int Index;

        internal Map Read(Cascadia api,bool create) {
            try {
                var binding=api.Binding(Document,Version,Part,Index,create);
                if(binding==null && !create)return null;
                if(binding==null || binding.S("partId")!=Part || binding.S("versionId")!=Version ||
                    !binding.ContainsKey("embodimentIndex") || Convert.ToInt32(binding["embodimentIndex"])!=Index)
                    throw new IOException("Ответ API расходится с планом.");
                return binding;
            }catch(OperationCanceledException){throw;}
            catch(Exception ex){throw new IOException(Key+" — "+ex.Message,ex);}
        }

        internal Map Receipt(string state){
            return new Map{{"state",state},{"partKey",Key},{"partId",Part},{"masterId",Master},
                {"documentId",Document},{"versionId",Version},{"embodimentIndex",Index}};
        }
    }

    internal static string Run(Cascadia api,List<Proposal> rows,List<Map> docs,IProgress<string> progress) {
        string path=PartImport.JournalPath(api);
        using(var guard=new FileStream(path+".lock",FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None)){
            if(!File.Exists(path))throw new IOException("Отсутствует журнал создания Parts и загрузки документов.");
            var journal=api.Import.Read(api);
            Reuse.Check(api,rows,journal,path);
            var targets=new List<Target>();
            var seen=new HashSet<string>();
            var verifiedDocs=new HashSet<string>();
            var files=docs.ToDictionary(d=>d.S("DocumentKey"));
            foreach(var p in rows){
                Map file,part;
                bool created=journal.TryGetValue(p.Key,out part);
                bool reuse=journal.TryGetValue("reuse:"+p.DocumentKey,out file);
                if(!reuse && !journal.TryGetValue("vault:"+p.DocumentKey,out file)){
                    throw new IOException("Сначала загрузите документ: "+p.DocumentKey);
                }
                if(!created && p.Key!=file.S("ownerKey")){
                    if(!String.IsNullOrEmpty(p.ConfirmedPart))continue;
                    throw new IOException("Отсутствует журнал создания Part: "+p.Key);
                }
                if(!reuse && verifiedDocs.Add(p.DocumentKey))VaultImport.VerifyReceipt(api,files[p.DocumentKey],file);
                if((!String.IsNullOrEmpty(p.ConfirmedDocument) && file.S("documentId")!=p.ConfirmedDocument) ||
                    (!String.IsNullOrEmpty(p.ConfirmedVersion) && file.S("versionId")!=p.ConfirmedVersion))
                    throw new IOException("Конфликт документа или версии: "+p.Key);
                string id=BomImport.ResolveOwner(api,p,journal);
                if(p.Key==file.S("ownerKey") && id!=file.S("ownerId"))throw new IOException("Конфликт владельца: "+p.Key);
                int index;
                if(!Int32.TryParse(p.Embodiment,out index) || index<0 || !seen.Add(id))throw new IOException("Неоднозначная строка: "+p.Key);
                var t=new Target{Key=p.Key,Part=id,Master=created?part.S("masterId"):api.Part(id).S("masterId"),
                    Document=file.S("documentId"),Version=file.S("versionId"),Index=index,
                    RequireExisting=reuse && part!=null && part.S("state")=="reused"};
                progress.Report("Проверка привязки: "+p.Name);
                var existing=t.Read(api,false);
                Map recorded;
                if(journal.TryGetValue("binding:"+t.Part,out recorded) &&
                    (recorded.S("versionId")!=t.Version || recorded.S("documentId")!=t.Document ||
                     Convert.ToInt32(recorded["embodimentIndex"])!=index || (recorded.S("state")=="verified" && existing==null)))
                    throw new IOException("Привязка расходится с журналом: "+p.Key);
                targets.Add(t);
            }
            int submitted=0,matched=0;
            foreach(var t in targets){
                api.Import.Checkpoint();
                progress.Report(String.Format("Привязка {0}/{1} • {2}",submitted+matched+1,targets.Count,t.Key));
                var binding=t.Read(api,false);
                string key="binding:"+t.Part;
                api.Import.ActiveKey=key;
                if(binding==null){
                    if(t.RequireExisting)
                        throw new IOException("Подтверждённая привязка исчезла: "+t.Key);
                    Map prior;
                    if(journal.TryGetValue(key,out prior) && prior.S("state")=="verified")
                        throw new IOException("Подтверждённая привязка исчезла: "+t.Key);
                    journal[key]=t.Receipt("pending");
                    PartImport.Save(path,journal);
                    binding=t.Read(api,true);
                    submitted++;
                } else matched++;
                var receipt=t.Receipt("verified");
                receipt["bindingId"]=new Map{{"versionId",binding["versionId"]},{"partId",binding["partId"]}};
                journal[key]=receipt;
                PartImport.Save(path,journal);
                api.Import.Completed("Привязка CAD",t.Key,journal);
            }
            return String.Format("Отправлено привязок: {0}. Уже совпадали: {1}.",submitted,matched);
        }
    }
}

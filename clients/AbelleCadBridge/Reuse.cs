using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal static class Reuse
{
    internal static string Conflict(IEnumerable<Proposal> rows) {
        return rows.Select(p=>(p.ConfirmedDocument??"")+"|"+(p.ConfirmedVersion??"")).Distinct().Count()>1
            ?"Разные решения по одному физическому файлу. Подтвердите один документ и версию для всех исполнений.":"";
    }

    // Called under the same journal lock as the operation, before any server writes.
    internal static void Check(Cascadia api,List<Proposal> rows,Dictionary<string,Map> journal,string path,bool persist=true) {
        bool changed=false;
        var completed=new List<KeyValuePair<string,string>>();
        var chosenParts=new HashSet<string>();
        foreach(var group in rows.GroupBy(p=>p.DocumentKey)){
            var first=group.First();
            string problem=Conflict(group);
            if(problem!="")throw new IOException(group.Key+" — "+problem);
            Map previous;
            string key="reuse:"+group.Key;
            bool saved=journal.TryGetValue(key,out previous);
            bool reuse=!String.IsNullOrEmpty(first.ConfirmedDocument);
            if(saved && (previous.S("documentId")!=first.ConfirmedDocument || previous.S("versionId")!=first.ConfirmedVersion))
                throw new IOException("Подтвердите сохранённый документ и версию: "+group.Key);
            Map version=null;
            if(reuse){
                var document=api.CadDocument(first.ConfirmedDocument);
                version=document.Rows("versions").SingleOrDefault(v=>v.S("versionId")==first.ConfirmedVersion);
                if(version==null || document.S("documentId")!=first.ConfirmedDocument ||
                    !String.Equals(first.Hash,version.S("fileHash"),StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Выбранная версия недоступна или отличается SHA-256: "+group.Key);
                using(var file=File.OpenRead(first.File))
                using(var sha=SHA256.Create()){
                    if(file.Length!=Convert.ToInt64(version["fileSize"]) ||
                        !String.Equals(BitConverter.ToString(sha.ComputeHash(file)).Replace("-",""),first.Hash,StringComparison.OrdinalIgnoreCase))
                        throw new IOException("Изменился исходный файл. Обновите план: "+first.File);
                }
                Map uploaded;
                if(journal.TryGetValue("vault:"+group.Key,out uploaded) &&
                    (uploaded.S("documentId")!=first.ConfirmedDocument || uploaded.S("versionId")!=first.ConfirmedVersion))
                    throw new IOException("Выбранная версия расходится с журналом загрузки: "+group.Key);
            }
            foreach(var p in group){
                Map part;
                journal.TryGetValue(p.Key,out part);
                bool own=part!=null && part.S("state")=="created";
                if(!String.IsNullOrEmpty(p.BaseReason) || (!own && !String.IsNullOrEmpty(p.Reason)))
                    throw new IOException(p.Key+" — "+p.Reason);
                if(reuse){
                    var match=p.Matches.FirstOrDefault(m=>m.S("versionId")==p.ConfirmedVersion && m.S("documentId")==p.ConfirmedDocument);
                    int index;
                    if(match==null || !Equals(match["isLatestVersion"],version["isLatestVersion"]) ||
                        !String.Equals(p.Hash,version.S("fileHash"),StringComparison.OrdinalIgnoreCase) ||
                        !Int32.TryParse(p.Embodiment,out index) || index<0 ||
                        (String.IsNullOrEmpty(p.ConfirmedPart) && !p.ExplicitNew))
                        throw new IOException("Повторно проверьте выбор версии и исполнения: "+p.Key);
                    if(!String.IsNullOrEmpty(p.ConfirmedPart) &&
                        api.Binding(p.ConfirmedDocument,p.ConfirmedVersion,p.ConfirmedPart,index,false)==null)
                        throw new IOException("Подтверждённая привязка отсутствует: "+p.Key);
                    if(own && String.IsNullOrEmpty(p.ConfirmedPart))
                        api.Binding(p.ConfirmedDocument,p.ConfirmedVersion,part.S("partId"),index,false);
                    Map decision;
                    if(journal.TryGetValue("choice:"+p.Key,out decision)){
                        if(decision.S("versionId")!=p.ConfirmedVersion || decision.S("partId")!=(p.ConfirmedPart??"") ||
                            decision.S("designId")!=p.TargetDesign || decision.S("embodimentIndex")!=p.Embodiment)
                            throw new IOException("Решение по строке расходится с журналом: "+p.Key);
                    }else{
                        journal.Add("choice:"+p.Key,new Map{{"partId",p.ConfirmedPart??""},{"designId",p.TargetDesign},
                            {"documentId",p.ConfirmedDocument},{"versionId",p.ConfirmedVersion},{"embodimentIndex",p.Embodiment},
                            {"latest",version["isLatestVersion"]}});
                        changed=true;
                    }
                } else if(!String.IsNullOrEmpty(p.ConfirmedVersion) || (p.Matches.Count>0 && !own))
                    throw new IOException("Подтвердите конкретный документ и версию: "+p.Key);
                if(String.IsNullOrEmpty(p.ConfirmedPart)){
                    if(part!=null && part.S("state")=="reused")throw new IOException("Подтвердите сохранённый Part: "+p.Key);
                    continue;
                }
                var item=api.Part(p.ConfirmedPart);
                object attributes,cad;
                if(!reuse && item.TryGetValue("attributes",out attributes) && attributes is Map &&
                    ((Map)attributes).TryGetValue("abelleCad",out cad) && cad is Map &&
                    ((Map)cad).ContainsKey("embodimentIndex") && ((Map)cad).S("embodimentIndex")!=p.Embodiment)
                    throw new IOException("Индекс исполнения существующего Part расходится с планом: "+p.Key);
                if(!chosenParts.Add(p.ConfirmedPart) || item.S("id")!=p.ConfirmedPart || item.S("itemType")!="Part" ||
                    !Equals(item["isCurrent"],true) || item.S("designId")!=p.TargetDesign ||
                    (part!=null && (part.S("partId")!=p.ConfirmedPart || part.S("masterId")!=item.S("masterId") ||
                       part.S("designId")!=p.TargetDesign || (!own && part.S("state")!="reused"))))
                    throw new IOException("Сопоставление Part устарело или неоднозначно: "+p.Key);
                if(part==null){
                    journal.Add(p.Key,new Map{{"state","reused"},{"partId",item["id"]},{"masterId",item["masterId"]},
                        {"designId",item["designId"]},{"embodimentIndex",p.Embodiment}});
                    changed=true;
                    completed.Add(new KeyValuePair<string,string>("Part",p.Key));
                }
            }
            if(reuse && !saved){
                journal.Add(key,new Map{{"state","reused"},{"documentId",first.ConfirmedDocument},{"versionId",first.ConfirmedVersion},
                    {"sha256",first.Hash},{"isLatestVersion",version["isLatestVersion"]}});
                changed=true;
                completed.Add(new KeyValuePair<string,string>("Vault",first.DocumentKey));
            }
        }
        if(changed && persist){
            PartImport.Save(path,journal);
            foreach(var operation in completed)api.Import.Completed(operation.Key,operation.Value,journal);
        }
    }
}

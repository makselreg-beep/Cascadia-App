using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal static class VaultImport
{
    internal static FileStream OpenVerified(Map doc) {
        string path=doc.S("FileName");
        if(!File.Exists(path))throw new IOException("Файл недоступен. Проверьте путь и обновите план: "+path);
        var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read);
        try {
            using(var sha=SHA256.Create()){
                if(stream.Length!=Convert.ToInt64(doc["FileLengthBytes"]) ||
                   !String.Equals(BitConverter.ToString(sha.ComputeHash(stream)).Replace("-",""),doc.S("FileSha256"),StringComparison.OrdinalIgnoreCase))
                    throw new IOException("Файл изменился. Обновите план: "+path);
            }
            stream.Position=0;
            return stream;
        } catch { stream.Dispose(); throw; }
    }

    internal static void VerifyReceipt(Cascadia api,Map doc,Map receipt) {
        if(receipt.S("state")=="pending" || receipt.S("versionId")=="")
            throw new IOException("Неизвестен результат загрузки. Сверьте журнал и Vault: "+doc.S("FileName"));
        var record=api.CadDocument(receipt.S("documentId"));
        var version=record.Rows("versions").SingleOrDefault(v=>v.S("versionId")==receipt.S("versionId"));
        if(record.S("documentId")!=receipt.S("documentId") || version==null ||
            receipt.S("vaultFileId")!=version.S("versionId") || version.S("itemId")!=receipt.S("ownerId") ||
            !String.Equals(version.S("fileHash"),receipt.S("sha256"),StringComparison.OrdinalIgnoreCase) ||
            !String.Equals(version.S("fileHash"),doc.S("FileSha256"),StringComparison.OrdinalIgnoreCase) ||
            Convert.ToInt64(version["fileSize"])!=Convert.ToInt64(doc["FileLengthBytes"]))
            throw new InvalidDataException("Журнал, план и версия Vault расходятся: "+doc.S("FileName"));
    }

    internal static string Run(Cascadia api,List<Map> documents,List<Proposal> parts,Dictionary<string,Proposal> owners,IProgress<string> progress) {
        string path=PartImport.JournalPath(api);
        using(var guard=new FileStream(path+".lock",FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None)){
            var journal=api.Import.Read(api);
            Reuse.Check(api,parts,journal,path);
            var queue=new List<Map>();
            var ids=new Dictionary<string,string>();
            var seen=new HashSet<string>();
            long total=0,sent=0;
            int verified=0;
            foreach(var doc in documents){
                string key=doc.S("DocumentKey");
                if(!seen.Add(key))throw new IOException("Повтор ключа документа: "+key);
                Map receipt;
                if(journal.TryGetValue("vault:"+key,out receipt)){
                    VerifyReceipt(api,doc,receipt);
                    Proposal selected;
                    if(owners.TryGetValue(key,out selected) && receipt.S("ownerKey")!=selected.Key)
                        throw new IOException("Выбран другой Part-владелец. Проверьте журнал: "+key);
                    if(receipt.S("state")=="received"){
                        receipt["state"]="verified";
                        PartImport.Save(path,journal);
                        api.Import.Completed("Vault",key,journal);
                    }
                    verified++;
                    continue;
                }
                Proposal owner;
                if(journal.ContainsKey("reuse:"+key)){
                    if(owners.ContainsKey(key))throw new IOException("Одновременно выбраны загрузка и использование документа: "+key);
                    continue;
                }
                if(!owners.TryGetValue(key,out owner))throw new IOException("Не выбран владелец: "+key);
                if(owner.DocumentKey!=key || !String.IsNullOrEmpty(owner.ConfirmedDocument) || owner.Matches.Count>0)
                    throw new IOException("Проверьте решение по документу: "+key);
                ids.Add(key,BomImport.ResolveOwner(api,owner,journal));
                using(var source=OpenVerified(doc))total=checked(total+source.Length);
                queue.Add(doc);
            }
            int completed=0;
            foreach(var doc in queue){
                api.Import.Checkpoint();
                string key=doc.S("DocumentKey");
                api.Import.ActiveKey="vault:"+key;
                var receipt=new Map{{"documentKey",key},{"sha256",doc["FileSha256"]},{"ownerId",ids[key]},
                    {"ownerKey",owners[key].Key},{"state","pending"}};
                try {
                    using(var source=OpenVerified(doc)){
                        journal.Add("vault:"+key,receipt);
                        PartImport.Save(path,journal);
                        long last=-1048576;
                        var file=api.Upload(ids[key],source,count=>{
                            sent+=count;
                            if(api.Import.Workflow!=null)api.Import.Workflow.Bytes=sent;
                            if(sent-last>=1048576 || source.Position==source.Length){
                                progress.Report(String.Format("Документ {0}/{1} • передано {2:N0} байт • объём файлов {3:N0} байт",completed+1,queue.Count,sent,total));
                                last=sent;
                            }
                        });
                        receipt["vaultFileId"]=receipt["versionId"]=Guid.Parse(file.S("id")).ToString();
                        receipt["documentId"]=file.S("documentRootId")==""?file["id"]:file["documentRootId"];
                        receipt["state"]="received";
                        PartImport.Save(path,journal);
                        VerifyReceipt(api,doc,receipt);
                        receipt["state"]="verified";
                        receipt["bytes"]=source.Length;
                        PartImport.Save(path,journal);
                        completed++;
                        api.Import.Completed("Vault",key,journal);
                        progress.Report(String.Format("Сохранено в журнале: {0}/{1} • {2:N0} байт",completed,queue.Count,sent));
                    }
                } catch(Exception ex){
                    if(receipt.S("state")=="pending" && (ex is Cascadia.AccessRefused || ex is RequestPacing.Rejected || ex is OperationCanceledException)){
                        journal.Remove("vault:"+key);PartImport.Save(path,journal);throw;
                    }
                    if(ex is OperationCanceledException)throw;
                    throw new IOException(doc.S("FileName")+" — "+ex.Message+"\nЖурнал: "+path,ex);
                }
            }
            return String.Format("Загружено документов: {0}, байт: {1:N0}. Проверено по журналу: {2}.",completed,sent,verified);
        }
    }
}

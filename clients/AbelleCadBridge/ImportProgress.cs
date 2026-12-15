using System;
using System.Collections.Generic;
using System.Linq;
using Map=System.Collections.Generic.Dictionary<string,object>;
using Journal=System.Collections.Generic.Dictionary<string,System.Collections.Generic.Dictionary<string,object>>;

// Each planned operation has one key, shared by receipt accounting and Inspect.
internal sealed class ImportProgress
{
    readonly List<Proposal> parts;
    readonly List<Map> documents;
    readonly Dictionary<string,int> bom;
    readonly Dictionary<string,Recovery.Operation> checkedRows=new Dictionary<string,Recovery.Operation>();
    internal ImportProgress(Map plan){
        parts=(List<Proposal>)plan["parts"];
        documents=(List<Map>)plan["physicalDocuments"];
        var lines=Data.Json().Deserialize<List<Map>>(Data.Json().Serialize(plan["bom"]));
        bom=lines.GroupBy(l=>l.S("parent")).ToDictionary(g=>g.Key,g=>g.Count());
    }
    internal bool Observe(Recovery.Operation op){
        string key=op.Step+"|"+op.ObjectKey;
        Recovery.Operation previous;
        checkedRows.TryGetValue(key,out previous);
        checkedRows[key]=op;
        return (previous!=null && previous.State!=op.State) || (previous==null && op.State!=Recovery.Waiting);
    }
    internal List<Recovery.Operation> Observations(){return checkedRows.Values.ToList();}
    internal sealed class Summary{
        internal int Total,Completed,Blocked,Confirmed;
        internal string Text;
    }
    internal Summary Measure(Journal journal){
        var s=new Summary();
        int created=0,reused=0,parents=0,lines=0,pending=0,uploaded=0,shared=0,bindings=0;
        long bytes=0;
        Action<string,string,bool,bool> count=(stage,key,saved,uncertain)=>{
            s.Total++;
            Recovery.Operation row;
            if(checkedRows.TryGetValue(stage+"|"+key,out row)){
                if(row.State==Recovery.Done){s.Confirmed++;s.Completed++;}
                else if(row.Blocks || uncertain)s.Blocked++;
            }else{
                if(saved)s.Completed++;
                if(uncertain)s.Blocked++;
            }
        };
        foreach(var p in parts){
            Map part;
            journal.TryGetValue(p.Key,out part);
            string state=part==null?"":part.S("state");
            if(state=="created")created++;
            if(state=="reused")reused++;
            count("Part",p.Key,state=="created" || state=="reused",state=="pending");
            string id=part==null?"":part.S("partId");
            Map receipt;
            if(bom.ContainsKey(p.Key)){
                journal.TryGetValue("bom:"+id,out receipt);
                bool saved=receipt!=null && receipt.S("state")=="verified";
                bool uncertain=receipt!=null && receipt.S("state")=="pending";
                if(saved){parents++;lines+=receipt.Rows("relationships").Count();}
                if(uncertain)pending++;
                count("BOM",p.Key,saved,uncertain && !BomImport.RejectedPending(journal,"bom:"+id));
            }
            journal.TryGetValue("binding:"+id,out receipt);
            bool bound=receipt!=null && receipt.S("state")=="verified";
            if(bound)bindings++;
            count("Привязка CAD",p.Key,bound,false);
        }
        foreach(var doc in documents){
            string key=doc.S("DocumentKey");
            Map file;
            journal.TryGetValue("vault:"+key,out file);
            bool saved=file!=null && file.S("state")=="verified";
            bool reuse=file==null && journal.ContainsKey("reuse:"+key);
            if(saved){
                uploaded++;
                bytes+=Convert.ToInt64(file.ContainsKey("bytes")?file["bytes"]:doc["FileLengthBytes"]);
            }
            if(reuse)shared++;
            count("Vault",key,saved || reuse,file!=null && file.S("state")=="pending");
        }
        s.Text=String.Format("По журналу: Parts {0}/{1} (создано {2}, использовано {3}); BOM {4}/{5} родителей, {6}/{7} строк, pending {8}.",created+reused,parts.Count,created,reused,parents,bom.Count,lines,bom.Values.Sum(),pending)
            +Environment.NewLine+String.Format("CAD-документы {0}/{1} (загружено {2}, использовано {3}); привязки {4}/{5}; объём подтверждённых загрузок {6:N0} байт.",uploaded+shared,documents.Count,uploaded,shared,bindings,parts.Count,bytes)
            +Environment.NewLine+String.Format("Выполнено {0}/{1}; осталось {2}; известных блокировок {3}. Подтверждено сервером в этом сеансе: {4}.",s.Completed,s.Total,s.Total-s.Completed,s.Blocked,s.Confirmed);
        Map run;
        if(journal.TryGetValue("$run",out run) && run.ContainsKey("bytesSent"))
            s.Text+=" Последний отчёт запуска: "+Convert.ToInt64(run["bytesSent"]).ToString("N0")+" байт передано.";
        return s;
    }
}

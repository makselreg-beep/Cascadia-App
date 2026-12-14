using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal static class BomImport
{
    sealed class Node {
        internal string Id, Master, Key;
        internal bool Reused;
        internal readonly Dictionary<string,int> Children=new Dictionary<string,int>();
    }

    internal static string ResolveOwner(Cascadia api,Proposal p,Dictionary<string,Map> journal) {
        return Resolve(api,p,journal).Id;
    }

    static Node Resolve(Cascadia api,Proposal p,Dictionary<string,Map> journal) {
        string id=p.ConfirmedPart;
        Map entry;
        if(journal.TryGetValue(p.Key,out entry)) {
            if((entry.S("state")!="created" && entry.S("state")!="reused") || entry.S("designId")!=p.TargetDesign ||
                (!String.IsNullOrEmpty(id) && id!=entry.S("partId")))
                throw new IOException("Сопоставление расходится с журналом: "+p.Key);
            id=entry.S("partId");
        } else if(!String.IsNullOrEmpty(p.Reason))throw new IOException(p.Key+" — "+p.Reason);
        Guid parsed;
        if(!Guid.TryParse(id,out parsed))throw new IOException("Отсутствует сопоставление Part: "+p.Key);
        var item=api.Part(id);
        if(item.S("itemType")!="Part" || item.S("id")!=id || item.S("designId")!=p.TargetDesign ||
            !Guid.TryParse(item.S("masterId"),out parsed) || (entry!=null && item.S("masterId")!=entry.S("masterId")))
            throw new IOException("Проверьте Part, Design и Item Master: "+p.Key);
        return new Node{Id=id,Master=item.S("masterId"),Key=p.Key,Reused=!String.IsNullOrEmpty(p.ConfirmedPart)};
    }

    // An empty, previously untouched parent may be populated. Any nonempty
    // structure must already match the entire immediate composition.
    static List<Map> Inspect(Cascadia api,Node parent,bool recorded) {
        var actual=api.Bom(parent.Id);
        if(actual.Count==0 && !recorded && !parent.Reused)return actual;
        var seen=new HashSet<string>();
        foreach(var line in actual) {
            int expected;
            decimal quantity;
            Guid id;
            string target=line.S("targetId");
            if(!parent.Children.TryGetValue(target,out expected) || !seen.Add(target) ||
                line.S("sourceId")!=parent.Id || !Guid.TryParse(line.S("id"),out id) ||
                !Decimal.TryParse(line.S("quantity"),NumberStyles.AllowDecimalPoint,CultureInfo.InvariantCulture,out quantity) ||
                quantity!=expected || line.S("option")!="" || line.S("targetMakeCode")!="" || line.S("referenceDesignator")!="")
                throw new IOException("Конфликт BOM: "+parent.Key+" → "+target+" (состав, количество или конфигурация).");
        }
        if(seen.Count!=parent.Children.Count)throw new IOException("Неполный или изменённый BOM: "+parent.Key);
        return actual;
    }

    static void AddLines(Dictionary<string,Node> nodes,List<Map> lines){
        foreach(var edge in lines){
            var parent=nodes[edge.S("parent")];
            var child=nodes[edge.S("child")];
            int quantity=Convert.ToInt32(edge["quantity"]);
            if(quantity<=0 || parent==child)throw new IOException("Некорректная строка BOM: "+parent.Key);
            parent.Children.Add(child.Id,quantity);
        }
    }
    internal static void Preview(Cascadia api,List<Proposal> parts,List<Map> lines,Dictionary<string,Map> journal){
        var nodes=parts.ToDictionary(p=>p.Key,p=>journal.ContainsKey(p.Key)?Resolve(api,p,journal):
            new Node{Key=p.Key,Id="new:"+p.Key});
        var mapped=nodes.Values.Where(n=>n.Master!=null).ToList();
        if(mapped.Select(n=>n.Master).Distinct().Count()!=mapped.Count)throw new IOException("Повторное назначение одного Item Master.");
        AddLines(nodes,lines);
        if(nodes.Values.Any(n=>n.Children.Count>500))throw new IOException("Лимит API: 500 строк на сборку.");
        foreach(var node in mapped)Inspect(api,node,journal.ContainsKey("bom:"+node.Id));
    }
    internal static string Run(Cascadia api,List<Proposal> parts,List<Map> planLines,IProgress<string> progress) {
        string path=PartImport.JournalPath(api);
        using(var guard=new FileStream(path+".lock",FileMode.OpenOrCreate,FileAccess.ReadWrite,FileShare.None)) {
            var journal=api.Import.Read(api);
            Reuse.Check(api,parts,journal,path);
            var nodes=new Dictionary<string,Node>();
            var masters=new HashSet<string>();
            foreach(var p in parts) {
                progress.Report("Проверка Part: "+p.Name);
                var node=Resolve(api,p,journal);
                if(!masters.Add(node.Master))throw new IOException("Несколько ключей плана указывают на один Item Master: "+p.Key);
                nodes.Add(p.Key,node);
            }
            AddLines(nodes,planLines);
            foreach(var parent in nodes.Values) {
                if(parent.Children.Count>500)throw new IOException("Лимит API: 500 строк на сборку. "+parent.Key);
                Inspect(api,parent,journal.ContainsKey("bom:"+parent.Id));
            }
            int added=0, matched=0, index=0;
            foreach(var parent in nodes.Values.Where(n=>n.Children.Count>0)) {
                api.Import.Checkpoint();
                progress.Report("BOM "+(++index)+" • "+parent.Key);
                string key="bom:"+parent.Id;
                api.Import.ActiveKey=key;
                var actual=Inspect(api,parent,journal.ContainsKey(key));
                bool empty=actual.Count==0;
                if(empty) {
                    journal[key]=new Map{{"state","pending"},{"partKey",parent.Key},{"masterId",parent.Master},{"expected",parent.Children}};
                    PartImport.Save(path,journal);
                    try {
                        api.AddBom(parent.Children.Select(c=>new Map{{"sourceId",parent.Id},{"targetId",c.Key},
                            {"relationshipType","BOM"},{"quantity",c.Value}}).ToList());
                    } catch(Cascadia.BomRejected) {
                        journal.Remove(key);
                        PartImport.Save(path,journal);
                        throw;
                    }
                    actual=Inspect(api,parent,true);
                }
                journal[key]=new Map{{"state","verified"},{"partKey",parent.Key},{"masterId",parent.Master},
                    {"relationships",actual.Select(r=>new Map{{"id",r["id"]},{"targetId",r["targetId"]},{"quantity",r["quantity"]}}).ToArray()}};
                PartImport.Save(path,journal);
                if(empty)added+=actual.Count; else matched+=actual.Count;
                api.Import.Completed("BOM",parent.Key);
            }
            return String.Format("Строк в обработанных пустых BOM: {0}. Совпали: {1}.",added,matched);
        }
    }
}

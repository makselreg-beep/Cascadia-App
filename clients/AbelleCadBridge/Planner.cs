using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Map = System.Collections.Generic.Dictionary<string, object>;

internal sealed class Proposal
{
    public string Key, Marking, Name, Type, Embodiment, File, Action, Status, Reason;
    public List<Map> Candidates = new List<Map>();
    public List<Map> Matches = new List<Map>();
    public string TargetDesign, ConfirmedPart, ConfirmedVersion, ConfirmedDocument, DocumentKey, Hash, BaseReason;
    public bool ExplicitNew;
    public string[] Positions;
}

internal static class Planner
{
    static bool Physical(Map row) { return row.S("DocumentKind") == "Physical"; }
    static string Variant(Map row) {
        string index = row.S("EmbodimentIndex");
        return row.S("DocumentKey") + "|" + (index.Length > 0 ? index : "unknown@" + row.S("Position"));
    }
    static bool Match(string a,string b) {
        return a.Length > 0 && String.Equals(a.Trim(),b.Trim(),StringComparison.OrdinalIgnoreCase);
    }

    // Local subtrees participate in structural comparison. Only physical descendants
    // enter the BOM, stopping as soon as another physical owner is reached.
    static string Visit(Map row, ILookup<string,Map> children,List<string> direct) {
        if (Physical(row)) { direct.Add(Variant(row)); return Variant(row); }
        var nested = children[row.S("Position")].Select(x => Visit(x,children,direct)).OrderBy(x=>x,StringComparer.Ordinal);
        return Data.Json().Serialize(new { component=Variant(row), children=nested.ToArray() });
    }

    internal static Map Create(Map snapshot, string address, Map design,List<Map> catalog) {
        var occurrences = snapshot.Rows("Occurrences").ToList();
        var children = occurrences.ToLookup(x=>x.S("ParentPosition"));
        var files = snapshot.Rows("Documents").Where(Physical).ToDictionary(x=>x.S("DocumentKey"));
        var parts = new List<Proposal>();
        var bom = new List<object>();
        var conflicts = new List<object>();
        var locals = new List<object>();
        var byPosition = occurrences.ToDictionary(x=>x.S("Position"));
        foreach (var row in occurrences.Where(x=>!Physical(x))) {
            Map owner = row;
            while (!Physical(owner) && byPosition.ContainsKey(owner.S("ParentPosition"))) owner = byPosition[owner.S("ParentPosition")];
            locals.Add(new { occurrence=row, ownerPosition=owner.S("Position"), ownerVariant=Physical(owner)?Variant(owner):null });
            if(row.S("DocumentKind")!="Local") conflicts.Add(new {position=row.S("Position"),reason="Неразрешённый документ"});
        }
        var flags=(Map)snapshot["Completeness"];
        if (!Equals(flags["TreeComplete"],true) || !Equals(flags["MetadataComplete"],true))
            conflicts.Add(new { reason="Неполный исходный снимок", completeness=flags });
        foreach (var group in occurrences.Where(Physical).GroupBy(Variant)) {
            var row=group.First();
            var file=files[row.S("DocumentKey")];
            var reasons=new List<string>();
            var proposal=new Proposal { Key=group.Key, Marking=row.S("Marking"), Name=row.S("Name"),
                Type=Path.GetExtension(row.S("FileName")).Equals(".a3d",StringComparison.OrdinalIgnoreCase)?"Сборка":"Деталь",
                Embodiment=row.S("EmbodimentIndex"), File=row.S("FileName"), Positions=group.Select(x=>x.S("Position")).ToArray() };
            parts.Add(proposal);
            if(proposal.Embodiment=="") reasons.Add("Не определено исполнение");
            if(group.Any(x=>x.S("Name")!=proposal.Name || x.S("Marking")!=proposal.Marking))
                reasons.Add("Различаются обозначения или наименования вхождений");
            if(file.S("FileMetadataStatus")!="hashed") reasons.Add("Файл недоступен или отсутствует SHA-256");
            var observations=group.Select(x=>{
                var direct=new List<string>();
                var signature=Data.Json().Serialize(children[x.S("Position")].Select(c=>Visit(c,children,direct))
                    .OrderBy(s=>s,StringComparer.Ordinal).ToArray());
                return new {position=x.S("Position"), signature, direct};
            }).ToList();
            if(observations.Select(x=>x.signature).Distinct().Count()>1) {
                reasons.Add("Разный состав одного исполнения");
                conflicts.Add(new {key=group.Key, reason=reasons.Last(), observations});
            } else {
                foreach(var edge in observations[0].direct.GroupBy(x=>x))
                    bom.Add(new {parent=group.Key, child=edge.Key, quantity=edge.Count()});
            }
            foreach(var part in catalog) {
                var hits=new HashSet<string>();
                if(Match(proposal.Marking,part.S("itemNumber"))) hits.Add("обозначение");
                if(Match(proposal.Name,part.S("name"))) hits.Add("наименование");
                foreach(var remote in part.Rows("files")) {
                    if(Match(Path.GetFileName(proposal.File),remote.S("originalFileName"))) hits.Add("имя файла");
                    if(Match(file.S("FileSha256"),remote.S("fileHash"))) hits.Add("SHA-256");
                }
                if(hits.Count>0) proposal.Candidates.Add(new Map {{"itemId",part["id"]},{"itemNumber",part["itemNumber"]},{"designId",part["designId"]},{"reasons",hits}});
            }
            proposal.TargetDesign=design.S("id");
            proposal.DocumentKey=row.S("DocumentKey");
            proposal.Hash=file.S("FileSha256");
            proposal.BaseReason=String.Join(", ",reasons);
            foreach(string reason in reasons.Where(x=>x!="Разный состав одного исполнения")) conflicts.Add(new {key=group.Key,reason});
            proposal.Reason=String.Join(", ",reasons);
            proposal.Status=proposal.Candidates.Count>0?"Кандидаты":"Без сопоставления";
            proposal.Action=reasons.Count>0?"Разрешить конфликт":proposal.Candidates.Count>0?"Подтвердить вручную":"Предложить Part";
        }
        var recordedLinks = from part in catalog
                            from file in part.Rows("files")
                            from node in file.Rows("nodes")
                            where node.S("resolution") == "manual" || node.S("resolution") == "excluded"
                            select new { assemblyItemId=part.S("id"), fileId=file.S("id"), node };
        return new Map { {"serverNodeDecisions",recordedLinks.ToList()},{"schema","abelle.cad-import.plan/1"},{"source",snapshot["Source"]},{"snapshotTime",snapshot["GeneratedAt"]},
            {"server",address},{"design",design},{"parts",parts},{"bom",bom},{"localContext",locals},{"filesForUpload",files.Values.ToList()},
            {"serverCatalog",catalog},{"conflicts",conflicts},{"completeness",flags},{"traversalErrors",snapshot["TraversalErrors"]},
            {"counts",new {parts=parts.Count,bom=bom.Count,files=files.Count,embodiments=parts.Count(x=>x.Embodiment!=""),
                local=snapshot.Rows("LocalEntries").Count(),conflicts=conflicts.Count}} };
    }
}

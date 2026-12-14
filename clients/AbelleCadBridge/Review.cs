using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using Map=System.Collections.Generic.Dictionary<string,object>;

internal sealed partial class Bridge
{
    static ComboBox Picker(){return new ComboBox{DropDownStyle=ComboBoxStyle.DropDownList,Width=165};}
    readonly ComboBox designFilter=Picker(), kindFilter=Picker(), bulk=Picker(), candidate=Picker();
    readonly DataGridViewComboBoxColumn designColumn=new DataGridViewComboBoxColumn{Name="Design",HeaderText="Design",DisplayStyle=DataGridViewComboBoxDisplayStyle.DropDownButton};
    bool rendering, descending;
    sealed class Pick {
        public string Id,Design,Version,Document,Label;
        public override string ToString(){return Label;}
    }
    IEnumerable<Proposal> Proposals {get{return (List<Proposal>)plan["parts"];}}
    void SetupReview(FlowLayoutPanel bar){
        grid.ReadOnly=false;grid.MultiSelect=true;grid.SelectionMode=DataGridViewSelectionMode.FullRowSelect;
        foreach(string name in new[]{"Обозначение","Наименование","Тип","Исполнение","Design","Имя файла","SHA-256","Существующий Part","Действие","Конфликт"}){
            if(name=="Design") grid.Columns.Add(designColumn);
            else grid.Columns[grid.Columns.Add(name,name)].ReadOnly=true;
        }
        designColumn.SortMode=DataGridViewColumnSortMode.Programmatic;
        kindFilter.Items.AddRange(new object[]{"Все строки","Новые Parts","Совпадения файлов","Конфликты"});
        kindFilter.SelectedIndex=0;
        var assign=new Button{Text="Назначить выделенным",AutoSize=true};
        var confirm=new Button{Text="Подтвердить выбор",AutoSize=true};
        bar.Controls.AddRange(new Control[]{export,designFilter,kindFilter,bulk,assign,candidate,confirm});
        grid.ColumnHeaderMouseClick+=delegate(object sender,DataGridViewCellMouseEventArgs e){
            if(e.ColumnIndex==designColumn.Index && plan!=null){descending=!descending;RenderRows();}
        };
        grid.CurrentCellDirtyStateChanged+=delegate{if(grid.IsCurrentCellDirty)grid.CommitEdit(DataGridViewDataErrorContexts.Commit);};
        grid.CellValueChanged+=delegate(object sender,DataGridViewCellEventArgs e){
            if(rendering || e.RowIndex<0 || e.ColumnIndex!=designColumn.Index)return;
            var r=grid.Rows[e.RowIndex];var part=r.Tag as Proposal;
            if(part!=null && String.IsNullOrEmpty(part.ConfirmedPart)){
                part.TargetDesign=Convert.ToString(r.Cells[e.ColumnIndex].Value);
                BeginInvoke(new Action(delegate{if(plan!=null)RenderRows();}));
            }
        };
        grid.SelectionChanged+=delegate{if(!rendering)ShowChoices();};
        designFilter.SelectedIndexChanged+=delegate{if(!rendering && plan!=null)RenderRows();};
        kindFilter.SelectedIndexChanged+=delegate{if(!rendering && plan!=null)RenderRows();};
        assign.Click+=delegate{
            var d=bulk.SelectedItem as Pick;
            if(d==null || plan==null)return;
            foreach(DataGridViewRow row in grid.SelectedRows){
                var part=row.Tag as Proposal;
                if(part!=null && String.IsNullOrEmpty(part.ConfirmedPart))part.TargetDesign=d.Id;
            }
            RenderRows();
        };
        confirm.Click+=delegate{
            var pick=candidate.SelectedItem as Pick;
            var part=grid.CurrentRow==null?null:grid.CurrentRow.Tag as Proposal;
            if(part==null || pick==null)return;
            part.ConfirmedPart=pick.Id;part.ConfirmedVersion=pick.Version;part.ConfirmedDocument=pick.Document;
            if(pick.Id!="")part.TargetDesign=pick.Design;
            part.ExplicitNew=pick.Id=="";
            RenderRows();
        };
    }
    IEnumerable<Pick> Picks(Proposal p){
        yield return new Pick{Id="",Label="Новый Part"};
        foreach(var c in p.Candidates)yield return new Pick{Id=c.S("itemId"),Design=c.S("designId"),
            Label=c.S("itemNumber")+" • "+DesignName(c.S("designId"))+" • только Part"};
        foreach(var m in p.Matches){
            var version=m.S("versionId");
            var document=m.S("documentId");
            var label=" • v"+m.S("fileVersion")+(Equals(m["isLatestVersion"],true)?" (актуальная)":" (историческая)")+" • "+version;
            if(document.Length>0){
                yield return new Pick{Id="",Version=version,Document=document,Label="Новый Part с этим CAD-документом"+label};
                foreach(var b in m.Rows("bindings").Where(x=>x.S("embodimentIndex")==p.Embodiment && Equals(x["currentItem"],true)))
                    if(designs.Items.Cast<Choice>().Any(x=>x.Design.S("id")==b.S("designId")))
                        yield return new Pick{Id=b.S("itemId"),Design=b.S("designId"),Version=version,Document=document,
                            Label=b.S("itemNumber")+" • "+b.S("designName")+" • исп. "+p.Embodiment+label};
            }else if(m.S("itemType")=="Part" && Equals(m["currentItem"],true)){
                yield return new Pick{Id=m.S("itemId"),Design=m.S("designId"),Version=version,
                    Label=m.S("itemNumber")+" • "+m.S("designName")+label+" (сервер без связей исполнений)"};
            }
        }
    }
    void ShowChoices(){
        candidate.Items.Clear(); detail.Clear();
        var p=grid.CurrentRow==null?null:grid.CurrentRow.Tag as Proposal;
        if(p==null)return;
        candidate.Items.AddRange(Picks(p).Cast<object>().ToArray());
        detail.Text=p.File+"  SHA-256: "+p.Hash+Environment.NewLine+Data.Json().Serialize(p.Matches);
    }
    string DesignName(string id){
        var d=designs.Items.Cast<Choice>().FirstOrDefault(x=>x.Design.S("id")==id);
        return d==null?id:d.ToString();
    }
    void RestoreAssignments(Map previous,List<Map> available){
        if(previous==null || previous.S("snapshotTime")!=plan.S("snapshotTime"))return;
        var old=((List<Proposal>)previous["parts"]).ToDictionary(x=>x.Key);
        foreach(var p in Proposals){
            Proposal last;
            if(!old.TryGetValue(p.Key,out last))continue;
            if(available.Any(d=>d.S("id")==last.TargetDesign))p.TargetDesign=last.TargetDesign;
            p.ExplicitNew=last.ExplicitNew;
            var choice=Picks(p).FirstOrDefault(x=>x.Id==last.ConfirmedPart && x.Version==last.ConfirmedVersion && x.Document==last.ConfirmedDocument && (x.Id!="" || x.Document!=null));
            if(choice!=null && !String.IsNullOrEmpty(choice.Version)){
                var before=last.Matches.FirstOrDefault(m=>m.S("versionId")==choice.Version);
                var after=p.Matches.FirstOrDefault(m=>m.S("versionId")==choice.Version);
                if(before==null || after==null || !Equals(before["isLatestVersion"],after["isLatestVersion"]))choice=null;
            }
            if(choice!=null){if(choice.Id!="")p.TargetDesign=choice.Design;p.ConfirmedPart=choice.Id;p.ConfirmedVersion=choice.Version;p.ConfirmedDocument=choice.Document;}
        }
    }
    void RefreshReview(){
        rendering=true;
        grid.Rows.Clear();
        var choices=designs.Items.Cast<Choice>().Select(x=>new KeyValuePair<string,string>(x.Design.S("id"),x.ToString())).ToList();
        designColumn.DisplayMember="Value";designColumn.ValueMember="Key";designColumn.DataSource=choices;
        bulk.Items.Clear();designFilter.Items.Clear();
        designFilter.Items.Add(new Pick{Id="",Label="Все Designs"});
        foreach(var pair in choices){var d=new Pick{Id=pair.Key,Label=pair.Value};bulk.Items.Add(d);designFilter.Items.Add(d);}
        if(bulk.Items.Count>0)bulk.SelectedIndex=0;
        designFilter.SelectedIndex=0;rendering=false;RenderRows();
    }
    void RestoreRecordedChoices(){
        string path=PartImport.JournalPath(api);
        if(!File.Exists(path))return;
        var journal=api.Import.Read(api);
        foreach(var p in Proposals){
            Map choice;
            if(!String.IsNullOrEmpty(p.ConfirmedDocument) || !String.IsNullOrEmpty(p.ConfirmedPart) || p.ExplicitNew)continue;
            if(journal.TryGetValue("choice:"+p.Key,out choice)){
                if(p.Embodiment!=choice.S("embodimentIndex") || !designs.Items.Cast<Choice>().Any(d=>d.Design.S("id")==choice.S("designId")) ||
                    !p.Matches.Any(m=>m.S("documentId")==choice.S("documentId") && m.S("versionId")==choice.S("versionId") &&
                        Equals(m["isLatestVersion"],choice["latest"])) ||
                    !Picks(p).Any(x=>x.Id==choice.S("partId") && x.Document==choice.S("documentId") && x.Version==choice.S("versionId")))continue;
                p.ConfirmedVersion=choice.S("versionId");p.ConfirmedDocument=choice.S("documentId");
                p.ConfirmedPart=choice.S("partId");p.ExplicitNew=p.ConfirmedPart=="";
                p.TargetDesign=choice.S("designId");
            }else if(journal.TryGetValue(p.Key,out choice) && choice.S("state")=="reused" &&
                Picks(p).Any(x=>x.Id==choice.S("partId") && x.Design==choice.S("designId"))){
                p.ConfirmedPart=choice.S("partId");p.TargetDesign=choice.S("designId");
            }
        }
    }
    void RenderRows(){
        rendering=true;
        try{
            var parts=Proposals.ToList();
            var matchedDocs=new HashSet<string>(parts.Where(x=>x.Matches.Count>0).Select(x=>x.DocumentKey));
            var upload=((List<Map>)plan["physicalDocuments"]).Where(x=>!matchedDocs.Contains(x.S("DocumentKey")) && x.S("FileMetadataStatus")=="hashed").ToList();
            plan["filesForUpload"]=upload;
            var baseline=(List<object>)plan["structuralConflicts"];
            var conflicts=new List<object>(baseline);
            var groupIssues=parts.GroupBy(p=>p.DocumentKey).ToDictionary(g=>g.Key,g=>Reuse.Conflict(g));
            grid.Rows.Clear();
            var filter=designFilter.SelectedItem as Pick;
            foreach(var p in descending?parts.OrderByDescending(x=>DesignName(x.TargetDesign)):parts.OrderBy(x=>DesignName(x.TargetDesign))){
                bool existing=!String.IsNullOrEmpty(p.ConfirmedPart), hit=p.Matches.Count>0;
                string issue="";
                if(!existing && !p.ExplicitNew && (p.Candidates.Count>0 || hit))issue=p.Matches.Any(x=>x.ContainsKey("bindings") && x.Rows("bindings").Any()) ? "Проверьте соответствие версии и исполнения" : "Подтвердите Part или выберите новый";
                else if(hit && String.IsNullOrEmpty(p.ConfirmedVersion))issue=p.Matches.Any(x=>x.S("documentId")!="") ? "Выберите документ и версию для исполнения" : "Требуется сервер с поддержкой общих документов";
                if(groupIssues[p.DocumentKey]!="")issue=groupIssues[p.DocumentKey];
                if(issue!="")conflicts.Add(new {key=p.Key,reason=issue});
                p.Reason=String.Join("; ",new[]{p.BaseReason,issue}.Where(x=>!String.IsNullOrEmpty(x)));
                p.Action=p.BaseReason!=""?"Разрешить конфликт":hit && p.ExplicitNew?"Новый Part с существующим документом":issue!=""?"Разрешить конфликт":
                    existing?(hit?"Использовать Part и файл":"Использовать Part, загрузить файл"):"Создать Part и новый CAD-документ";
                p.Status=existing?"Подтверждено пользователем":p.ExplicitNew?"Выбран новый Part":"Предложение";
                if(filter!=null && filter.Id!="" && p.TargetDesign!=filter.Id)continue;
                if(kindFilter.SelectedIndex==1 && existing || kindFilter.SelectedIndex==2 && !hit || kindFilter.SelectedIndex==3 && p.Reason=="")continue;
                var row=grid.Rows[grid.Rows.Add(p.Marking,p.Name,p.Type,p.Embodiment,p.TargetDesign,Path.GetFileName(p.File),
                    hit?"Совпадений: "+p.Matches.Count:p.Hash==""?"Нет SHA-256":"Не найдено в области поиска",p.ConfirmedPart,p.Action,p.Reason)];
                row.Tag=p;row.Cells[designColumn.Index].ReadOnly=existing;
            }
            int reused=parts.Count(x=>!String.IsNullOrEmpty(x.ConfirmedPart));
            plan["conflicts"]=conflicts;
            plan["reviewCounts"]=new {newParts=parts.Count-reused,reusedParts=reused,newFiles=upload.Count,identicalFiles=matchedDocs.Count,unresolved=conflicts.Count};
            var oldCounts=(Map)plan["counts"];oldCounts["conflicts"]=conflicts.Count;
            totals.Text=String.Format("Новые Parts: {0}   Используемые: {1}   Новые файлы: {2}   Идентичные: {3}   Конфликты: {4}",parts.Count-reused,reused,upload.Count,matchedDocs.Count,conflicts.Count)+Environment.NewLine+plan.S("hashCoverage");
        }finally{rendering=false;}
        ShowChoices();
        if(!busy && api!=null && api.Import!=null){
            try{api.Import.SavePlan(api,plan);}
            catch(Exception ex){MessageBox.Show(this,ex.Message,"Не удалось сохранить план");}
        }
    }
}

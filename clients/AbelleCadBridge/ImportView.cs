using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using System.Threading.Tasks;
using System.Threading;
using Map = System.Collections.Generic.Dictionary<string, object>;

internal sealed partial class Bridge
{
    readonly TextBox address=new TextBox {Text="http://localhost:3100",Width=160};
    readonly TextBox username=new TextBox {Width=110};
    readonly TextBox password=new TextBox {Width=105,UseSystemPasswordChar=true};
    readonly Button login=new Button {Text="Подключиться",AutoSize=true};
    readonly ComboBox designs=new ComboBox {DropDownStyle=ComboBoxStyle.DropDownList,Width=210};
    readonly Button prepare=new Button {Text="Подготовить импорт",AutoSize=true};
    readonly Button export=new Button {Text="Сохранить план JSON",AutoSize=true};
    readonly Label connection=new Label {Text="Нет подключения",AutoSize=true};
    readonly TextBox detail=new TextBox {Dock=DockStyle.Bottom,Height=80,Multiline=true,ReadOnly=true,ScrollBars=ScrollBars.Vertical};
    readonly Label totals=new Label {Dock=DockStyle.Top,Height=45};
    readonly Label results=new Label {Dock=DockStyle.Bottom,AutoSize=true};
    readonly TabControl tabs=new TabControl {Dock=DockStyle.Fill};
    readonly DataGridView grid=new DataGridView {Dock=DockStyle.Fill,ReadOnly=true,AllowUserToAddRows=false,RowHeadersVisible=false};
    Cascadia api;
    Map plan;
    bool busy;
    readonly Button createParts=new Button {Text="Создать Parts",AutoSize=true};
    readonly Button createBom=new Button {Text="Создать BOM",AutoSize=true};
    readonly Button uploadFiles=new Button {Text="Загрузить файлы",AutoSize=true};
    readonly Button bindCad=new Button {Text="Привязать CAD",AutoSize=true};
    readonly Button openImport=new Button {Text="Открыть импорт",AutoSize=true};
    readonly Button importAll=new Button {Text="Импортировать сборку",AutoSize=true};
    readonly Button stopImport=new Button {Text="Остановить после операции",AutoSize=true,Visible=false};
    readonly Label runStatus=new Label {Dock=DockStyle.Bottom,AutoSize=true};
    CancellationTokenSource stopping;
    readonly DataGridView operations=new DataGridView{Dock=DockStyle.Fill,ReadOnly=true,AllowUserToAddRows=false,AutoSizeColumnsMode=DataGridViewAutoSizeColumnsMode.Fill};
    readonly Label remaining=new Label{Dock=DockStyle.Top,AutoSize=true};

    async Task ShowOperations(){
        ShowJournalProgress();
        try{var rows=await Task.Run(()=>api.Import.Inspect(api,plan));DisplayOperations(rows);}
        catch{DisplayOperations(api.Import.Progress.Observations());throw;}
        finally{ShowJournalProgress();}
    }
    void ShowJournalProgress(){
        var session=api.Import;
        remaining.Text=session.Progress.Measure(session.Read(api)).Text;
        session.ProgressView=new Progress<string>(s=>{if(api!=null && api.Import==session)remaining.Text=s;});
    }
    void DisplayOperations(List<Recovery.Operation> rows){
        operations.DataSource=rows;
        string[] headers={"Этап","Ключ объекта","Состояние","Причина"};
        for(int i=0;i<Math.Min(headers.Length,operations.Columns.Count);i++)operations.Columns[i].HeaderText=headers[i];
    }
    async Task<string> ExecuteStage(string stage,Func<string> run){
        var session=api.Import;
        session.SavePlan(api,plan);
        session.ActiveKey=null;
        Exception failure=null;
        string outcome=null;
        try{
            outcome=await Task.Run(()=>{
                var blocked=session.Inspect(api,plan).FirstOrDefault(o=>o.Blocks);
                if(blocked!=null)throw new IOException(blocked.ObjectKey+" — "+blocked.State+". "+blocked.Detail);
                string result=run();
                var j=session.Read(api);
                if(j.Remove("$error"))PartImport.Save(session.PathName,j);
                return result;
            });
        }catch(Exception ex){session.Failure(api,stage,ex);failure=ex;}
        await ShowOperations();
        if(failure!=null)throw new IOException(failure.Message,failure);
        return outcome;
    }

    async Task ImportAssembly(){
        if(busy || reading || plan==null)return;
        grid.EndEdit();RenderRows();SetBusy(true);
        try{
            var progress=new Progress<string>(s=>runStatus.Text=s);
            var workflow=new AssemblyImport(api,plan,progress,stopping.Token);
            connection.Text="Проверка плана…";
            string summary=await Task.Run(()=>workflow.Preview());
            stopping.Token.ThrowIfCancellationRequested();
            var owners=ConfirmOwners("Подтверждение импорта сборки","Импортировать сборку",summary);
            if(owners==null)return;
            tabs.SelectedIndex=2;stopImport.Visible=stopImport.Enabled=true;
            string result=await Task.Run(()=>workflow.Run(owners));
            DisplayOperations(workflow.Verified.Where(r=>r.Step!="Последняя ошибка").ToList());
            MessageBox.Show(this,result,"Импорт завершён");
        }catch(OperationCanceledException){
            runStatus.Text="Импорт остановлен. Для продолжения нажмите «Импортировать сборку».";
        }catch(Exception ex){
            runStatus.Text="Импорт остановлен: "+ex.Message;
            ShowJournalProgress();
            MessageBox.Show(this,ex.Message,"Импорт остановлен");
        }finally{
            DisplayOperations(api.Import.Progress.Observations());
            ShowJournalProgress();
            SetBusy(false);connection.Text="Подключено • "+api.Server;
        }
    }

    async Task UploadFiles(FlowLayoutPanel tools){
        grid.EndEdit();
        RenderRows();
        if(((List<object>)plan["structuralConflicts"]).Count!=0){
            MessageBox.Show(this,"Устраните структурные конфликты плана.");return;
        }
        var docs=(List<Map>)plan["physicalDocuments"];
        var parts=Proposals.ToList();
        var owners=ConfirmOwners("Подтверждение загрузки","Подтвердить загрузку","Сервер "+api.Server);
        if(owners==null)return;
        plan["uploadOwners"]=owners.ToDictionary(pair=>pair.Key,pair=>(object)pair.Value.Key);
        SetBusy(true); grid.Enabled=tools.Enabled=false;
        try {
            var progress=new Progress<string>(s=>connection.Text=s);
            string result=await ExecuteStage("Vault",()=>VaultImport.Run(api,docs,parts,owners,progress));
            MessageBox.Show(this,result);
        }catch(Exception ex){MessageBox.Show(this,ex.Message,"Загрузка остановлена");}
        finally{grid.Enabled=tools.Enabled=true;SetBusy(false);connection.Text="Подключено • "+api.Server;}
    }

    Dictionary<string,Proposal> ConfirmOwners(string title,string accept,string summary){
        var owners=new Dictionary<string,Proposal>();
        using(var dialog=new Form{Text=title,Width=900,Height=460,StartPosition=FormStartPosition.CenterParent}){
            var table=new DataGridView{Dock=DockStyle.Fill,AllowUserToAddRows=false,AllowUserToDeleteRows=false,RowHeadersVisible=false};
            table.Columns.Add(new DataGridViewTextBoxColumn{HeaderText="Физический файл",ReadOnly=true,AutoSizeMode=DataGridViewAutoSizeColumnMode.Fill});
            table.Columns.Add(new DataGridViewComboBoxColumn{HeaderText="Part-владелец • исполнение • Design",Width=420});
            foreach(var doc in (List<Map>)plan["filesForUpload"]){
                var row=table.Rows[table.Rows.Add()]; row.Tag=doc;
                row.Cells[0].Value=doc.S("FileName");
                var cell=(DataGridViewComboBoxCell)row.Cells[1];
                cell.DisplayMember="Value"; cell.ValueMember="Key";
                var choices=Proposals.Where(p=>p.DocumentKey==doc.S("DocumentKey")).Select(p=>
                    new KeyValuePair<string,string>(p.Key,p.Marking+" "+p.Name+" • "+p.Embodiment+" • "+DesignName(p.TargetDesign))).ToList();
                cell.DataSource=choices;
                if(choices.Count==1)cell.Value=choices[0].Key;
                var saved=plan.ContainsKey("uploadOwners")?(Map)plan["uploadOwners"]:null;
                if(saved!=null && choices.Any(x=>x.Key==saved.S(doc.S("DocumentKey"))))cell.Value=saved.S(doc.S("DocumentKey"));
            }
            var confirm=new Button{Text=accept,Dock=DockStyle.Bottom,AutoSize=true};
            confirm.Click+=delegate{
                table.EndEdit();owners.Clear();
                foreach(DataGridViewRow row in table.Rows){
                    var owner=Proposals.FirstOrDefault(p=>p.Key==Convert.ToString(row.Cells[1].Value));
                    if(owner==null){MessageBox.Show(dialog,"Выберите Part-владельца для "+row.Cells[0].Value);return;}
                    owners.Add(((Map)row.Tag).S("DocumentKey"),owner);
                }
                dialog.DialogResult=DialogResult.OK;
            };
            dialog.Controls.Add(table); dialog.Controls.Add(confirm); dialog.Controls.Add(new Label{Text=summary,Dock=DockStyle.Top,AutoSize=true});
            if(dialog.ShowDialog(this)!=DialogResult.OK)return null;
        }
        return owners;
    }
    sealed class Choice {
        internal Map Design;
        public override string ToString(){return Design.S("name");}
    }
    void SetupImport(FlowLayoutPanel buttons) {
        var auth=new FlowLayoutPanel {Dock=DockStyle.Top,AutoSize=true};
        auth.Controls.AddRange(new Control[]{new Label{Text="PLM",AutoSize=true},address,new Label{Text="Пользователь",AutoSize=true},
            username,new Label{Text="Пароль",AutoSize=true},password,login,connection});
        buttons.Controls.AddRange(new Control[]{new Label{Text="Design по умолчанию",AutoSize=true},designs,prepare});
        var cad=new TabPage("Дерево CAD");
        cad.Controls.AddRange(new Control[]{tree,errors,status});
        var page=new TabPage("План импорта");
        var tools=new FlowLayoutPanel{Dock=DockStyle.Top,AutoSize=true};
        SetupReview(tools);
        tools.Controls.Add(createParts);
        tools.Controls.Add(createBom);
        tools.Controls.Add(uploadFiles);
        tools.Controls.Add(bindCad);
        buttons.Controls.Add(openImport);
        buttons.Controls.AddRange(new Control[]{importAll,stopImport});
        importAll.Click+=async delegate{await ImportAssembly();};
        stopImport.Click+=delegate{if(stopping!=null){stopping.Cancel();stopImport.Enabled=false;connection.Text="Остановка запрошена";}};
        FormClosing+=delegate(object sender,FormClosingEventArgs e){
            if(stopping!=null){stopping.Cancel();e.Cancel=true;}
        };
        openImport.Click+=async delegate{
            Directory.CreateDirectory(Recovery.Folder);
            using(var d=new OpenFileDialog{InitialDirectory=Recovery.Folder,Filter="Журнал или экспортированный план (*.json)|*.json"}){
                if(d.ShowDialog(this)!=DialogResult.OK)return;
                SetBusy(true);
                try{
                    string path=Recovery.JournalForSelection(d.FileName);
                    if(api.Import==null || !String.Equals(api.Import.PathName,path,StringComparison.OrdinalIgnoreCase)){
                        Map restored;
                        var session=Recovery.Open(api,path,out restored);
                        if(api.Import!=null)api.Import.Dispose();
                        api.Import=session;plan=restored;
                    }
                    RefreshReview();tabs.SelectedIndex=2;runStatus.Text="";await ShowOperations();
                }catch(Exception ex){MessageBox.Show(this,ex.Message,"Открытие импорта");}
                finally{SetBusy(false);}
            }
        };
        bindCad.Click+=async delegate{
            grid.EndEdit(); RenderRows();
            if(((List<object>)plan["structuralConflicts"]).Count!=0){MessageBox.Show(this,"Устраните структурные конфликты плана.");return;}
            if(MessageBox.Show(this,"Привязать Parts всего плана к загруженным версиям CAD и исполнениям на "+api.Server+"?",
                "Привязка CAD",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            var parts=Proposals.ToList();
            var documents=(List<Map>)plan["physicalDocuments"];
            SetBusy(true); tools.Enabled=grid.Enabled=false;
            try {
                var progress=new Progress<string>(s=>connection.Text=s);
                MessageBox.Show(this,await ExecuteStage("Привязка CAD",()=>CadBindings.Run(api,parts,documents,progress)));
            }catch(Exception ex){MessageBox.Show(this,ex.Message,"Привязка CAD остановлена");}
            finally{tools.Enabled=grid.Enabled=true;SetBusy(false);connection.Text="Подключено • "+api.Server;}
        };
        uploadFiles.Click+=async delegate{await UploadFiles(tools);};
        createBom.Click+=async delegate {
            grid.EndEdit();
            RenderRows();
            if(((List<object>)plan["structuralConflicts"]).Count>0) {
                MessageBox.Show(this,"Устраните структурные конфликты плана."); return;
            }
            var rows=Proposals.ToList();
            var lines=Data.Json().Deserialize<List<Map>>(Data.Json().Serialize(plan["bom"]));
            if(MessageBox.Show(this,"Создать BOM на "+api.Server+" по всему плану, включая подтверждённые существующие Parts? Строк: "+
                lines.Count+". При расхождении состава операция остановится.","Подтверждение BOM",
                MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            SetBusy(true); grid.Enabled=tools.Enabled=false;
            try {
                var progress=new Progress<string>(s=>connection.Text=s);
                string result=await ExecuteStage("BOM",()=>BomImport.Run(api,rows,lines,progress));
                MessageBox.Show(this,result);
            } catch(Exception ex){MessageBox.Show(this,ex.Message,"Создание BOM остановлено");}
            finally {grid.Enabled=tools.Enabled=true; SetBusy(false);connection.Text="Подключено • "+api.Server;}
        };
        createParts.Click+=async delegate {
            grid.EndEdit();
            RenderRows();
            var rows=Proposals.ToList();
            if(((List<object>)plan["structuralConflicts"]).Count>0) {
                MessageBox.Show(this,"Устраните структурные конфликты плана."); return;
            }
            if(MessageBox.Show(this,"Создать новые Parts по всем строкам плана в назначенных Designs на "+api.Server+
                "? Всего строк: "+rows.Count+". Уже созданные и подтверждённые Parts будут пропущены.",
                "Подтверждение создания Parts",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
            SetBusy(true); grid.Enabled=tools.Enabled=false;
            try {
                var progress=new Progress<string>(s=>connection.Text=s);
                string result=await ExecuteStage("Part",()=>PartImport.Run(api,rows,progress));
                MessageBox.Show(this,result);
            } catch(Exception ex){MessageBox.Show(this,ex.Message,"Создание остановлено");}
            finally {grid.Enabled=tools.Enabled=true; SetBusy(false);connection.Text="Подключено • "+api.Server;}
        };
        page.Controls.AddRange(new Control[]{grid,detail,results,totals,tools});
        tabs.TabPages.Add(cad);
        tabs.TabPages.Add(page);
        var recovery=new TabPage("Ход импорта");
        recovery.Controls.AddRange(new Control[]{operations,remaining,runStatus});
        tabs.TabPages.Add(recovery);
        Controls.AddRange(new Control[]{tabs,buttons,auth});
        address.TextChanged+=delegate{Disconnect();};
        username.TextChanged+=delegate{Disconnect();};
        designs.SelectedIndexChanged+=delegate{UpdateActions();};
        login.Click+=async delegate{await Connect();};
        prepare.Click+=async delegate{await Prepare();};
        export.Click+=delegate{ExportPlan();};
        UpdateActions();
    }
    void Disconnect(){
        if(api!=null && api.Import!=null)api.Import.Dispose();
        api=null; designs.Items.Clear(); connection.Text="Нет подключения"; ClearPlan();
    }
    void ClearPlan(){
        if(api!=null && api.Import!=null){api.Import.Dispose();api.Import=null;}
        plan=null; operations.DataSource=null;remaining.Text="";grid.Rows.Clear(); detail.Clear(); totals.Text=results.Text=""; UpdateActions();
    }
    void UpdateActions(){
        read.Enabled=!busy && !reading;
        prepare.Enabled=!reading && !busy && json!=null && api!=null && designs.SelectedItem!=null;
        export.Enabled=!busy && plan!=null;
        createParts.Enabled=!busy && !reading && plan!=null && api!=null;
        createBom.Enabled=createParts.Enabled;
        uploadFiles.Enabled=createParts.Enabled;
        bindCad.Enabled=createParts.Enabled;
        importAll.Enabled=createParts.Enabled;
        openImport.Enabled=!busy && !reading && api!=null;
    }
    void SetBusy(bool value){
        if(value && stopping==null){
            stopping=new CancellationTokenSource();
            if(api!=null)api.Pacing.Stop=stopping.Token;
        }else if(!value && stopping!=null){
            if(api!=null)api.Pacing.Stop=CancellationToken.None;
            stopping.Dispose();stopping=null;
        }
        stopImport.Visible=stopImport.Enabled=value;
        busy=value; address.Enabled=username.Enabled=password.Enabled=login.Enabled=designs.Enabled=!busy;
        grid.Enabled=!busy;
        if(export.Parent!=null)export.Parent.Enabled=!busy;
        UpdateActions();
        if(!busy && api!=null && plan!=null){
            try{
                string path=PartImport.JournalPath(api);
                var j=api.Import.Read(api);
                var parts=Proposals.Where(p=>j.ContainsKey(p.Key)).Select(p=>j[p.Key]).ToList();
                var docs=(List<Map>)plan["physicalDocuments"];
                var uploaded=docs.Where(d=>j.ContainsKey("vault:"+d.S("DocumentKey")) && j["vault:"+d.S("DocumentKey")].S("state")=="verified").ToList();
                int reused=docs.Count(d=>j.ContainsKey("reuse:"+d.S("DocumentKey")) && !j.ContainsKey("vault:"+d.S("DocumentKey")));
                long bytes=uploaded.Sum(d=>{var v=j["vault:"+d.S("DocumentKey")];return Convert.ToInt64(v.ContainsKey("bytes")?v["bytes"]:d["FileLengthBytes"]);});
                int created=parts.Count(p=>p.S("state")=="created"), used=parts.Count(p=>p.S("state")=="reused");
                plan["importCounts"]=new {createdParts=created,reusedParts=used,uploadedDocuments=uploaded.Count,reusedDocuments=reused,uploadedBytes=bytes};
                results.Text=String.Format("По журналу: Parts создано {0}, использовано {1}; документов загружено {2}, использовано {3}; передано {4:N0} байт",created,used,uploaded.Count,reused,bytes);
            }catch(Exception ex){results.Text="Не удалось прочитать итоги: "+ex.Message;}
        }
    }
    async Task Connect(){
        Disconnect(); SetBusy(true);
        string user=username.Text, secret=password.Text;
        password.Clear();
        connection.Text="Подключение…";
        try{
            var session=new Cascadia(address.Text);
            session.Pacing.Stop=stopping.Token;
            session.Pacing.Status=new Progress<string>(s=>connection.Text=s);
            var list=await Task.Run(()=>{session.Login(user,secret);return session.Designs();});
            api=session;
            foreach(var design in list) designs.Items.Add(new Choice{Design=design});
            if(designs.Items.Count==1) designs.SelectedIndex=0;
            connection.Text="Подключено • Designs: "+list.Count;
        }catch(Exception ex){connection.Text="Ошибка подключения";MessageBox.Show(this,ex.Message);}
        finally{secret=null;SetBusy(false);}
    }
    async Task Prepare(){
        var previous=plan;
        if(previous!=null && MessageBox.Show(this,"Подготовить отдельный новый импорт? Для продолжения текущего используйте его уже сохранённый план.",
            "Новый импорт",MessageBoxButtons.YesNo,MessageBoxIcon.Question,MessageBoxDefaultButton.Button2)!=DialogResult.Yes)return;
        SetBusy(true);
        var choice=(Choice)designs.SelectedItem;
        string url=address.Text, snapshot=json;
        connection.Text="Чтение каталога…";
        try {
            var available=designs.Items.Cast<Choice>().Select(x=>x.Design).ToList();
            var next=await Task.Run(()=>{
                var cad=Data.Json().Deserialize<Map>(snapshot);
                var catalog=new List<Map>();
                foreach(var d in available) {
                    var batch=api.Catalog(d.S("id"));
                    foreach(var part in batch){part["designId"]=d["id"];part["designName"]=d["name"];}
                    catalog.AddRange(batch);
                }
                var hashes=cad.Rows("Documents").Select(x=>x.S("FileSha256")).Where(x=>x.Length==64)
                    .Distinct(StringComparer.OrdinalIgnoreCase).ToList();
                string coverage;
                var matches=api.HashMatches(hashes,catalog,out coverage);
                var result=Planner.Create(cad,url,choice.Design,catalog);
                result["schema"]="abelle.cad-import.plan/2";
                result["availableDesigns"]=available;
                result["hashCoverage"]=coverage+" Записи без сохранённого хеша не сопоставляются.";
                result["hashMatches"]=matches;
                result["physicalDocuments"]=result["filesForUpload"];
                result["structuralConflicts"]=result["conflicts"];
                result["counts"]=Data.Json().Deserialize<Map>(Data.Json().Serialize(result["counts"]));
                var lookup=matches.ToLookup(x=>x.S("fileHash"),StringComparer.OrdinalIgnoreCase);
                foreach(var part in (List<Proposal>)result["parts"])part.Matches=lookup[part.Hash].ToList();
                return result;
            });
            var newSession=Recovery.Create(api,next);
            if(api.Import!=null)api.Import.Dispose();
            api.Import=newSession;plan=next;
            RestoreAssignments(previous,available);
            RestoreRecordedChoices();
            RefreshReview();
            api.Import.SavePlan(api,plan);
            await ShowOperations();
            tabs.SelectedIndex=1;
            connection.Text="Подключено • "+choice;
        } catch(Exception ex){connection.Text="Ошибка подготовки плана";MessageBox.Show(this,ex.Message);}
        finally{SetBusy(false);}
    }
    void ExportPlan(){
        using(var dialog=new SaveFileDialog{Filter="JSON (*.json)|*.json",DefaultExt="json",FileName="Abelle-Import-Plan.json"}){
            if(dialog.ShowDialog(this)!=DialogResult.OK)return;
            try{
                if(!String.Equals(Path.GetExtension(dialog.FileName),".json",StringComparison.OrdinalIgnoreCase))throw new IOException("Выберите файл .json");
                File.WriteAllText(dialog.FileName,Data.Json().Serialize(plan));
            }catch(Exception ex){MessageBox.Show(this,ex.Message);}
        }
    }
}

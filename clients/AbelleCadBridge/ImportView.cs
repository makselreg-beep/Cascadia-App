using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using System.Threading.Tasks;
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
    readonly TabControl tabs=new TabControl {Dock=DockStyle.Fill};
    readonly DataGridView grid=new DataGridView {Dock=DockStyle.Fill,ReadOnly=true,AllowUserToAddRows=false,RowHeadersVisible=false};
    Cascadia api;
    Map plan;
    bool busy;
    readonly Button createParts=new Button {Text="Создать Parts",AutoSize=true};
    readonly Button createBom=new Button {Text="Создать BOM",AutoSize=true};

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
                string result=await Task.Run(()=>BomImport.Run(api,rows,lines,progress));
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
                string result=await Task.Run(()=>PartImport.Run(api,rows,progress));
                MessageBox.Show(this,result);
            } catch(Exception ex){MessageBox.Show(this,ex.Message,"Создание остановлено");}
            finally {grid.Enabled=tools.Enabled=true; SetBusy(false);connection.Text="Подключено • "+api.Server;}
        };
        page.Controls.AddRange(new Control[]{grid,detail,totals,tools});
        tabs.TabPages.Add(cad);
        tabs.TabPages.Add(page);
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
        api=null; designs.Items.Clear(); connection.Text="Нет подключения"; ClearPlan();
    }
    void ClearPlan(){plan=null; grid.Rows.Clear(); detail.Clear(); totals.Text=""; UpdateActions();}
    void UpdateActions(){
        read.Enabled=!busy && !reading;
        prepare.Enabled=!reading && !busy && json!=null && api!=null && designs.SelectedItem!=null;
        export.Enabled=!busy && plan!=null;
        createParts.Enabled=!busy && !reading && plan!=null && api!=null;
        createBom.Enabled=createParts.Enabled;
    }
    void SetBusy(bool value){
        busy=value; address.Enabled=username.Enabled=password.Enabled=login.Enabled=designs.Enabled=!busy;
        UpdateActions();
    }
    async Task Connect(){
        Disconnect(); SetBusy(true);
        string user=username.Text, secret=password.Text;
        password.Clear();
        connection.Text="Подключение…";
        try{
            var session=new Cascadia(address.Text);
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
            plan=next;
            RestoreAssignments(previous,available);
            RefreshReview();
            tabs.SelectedIndex=1;
            connection.Text="Подключено • "+choice;
        } catch(Exception ex){plan=previous;connection.Text="Ошибка обновления каталога";MessageBox.Show(this,ex.Message);}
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

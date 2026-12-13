using System;
using System.Collections.Generic;
using System.IO;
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

    sealed class Choice {
        internal Map Design;
        public override string ToString(){return Design.S("name");}
    }
    void SetupImport(FlowLayoutPanel buttons) {
        var auth=new FlowLayoutPanel {Dock=DockStyle.Top,AutoSize=true};
        auth.Controls.AddRange(new Control[]{new Label{Text="PLM",AutoSize=true},address,new Label{Text="Пользователь",AutoSize=true},
            username,new Label{Text="Пароль",AutoSize=true},password,login,connection});
        buttons.Controls.AddRange(new Control[]{new Label{Text="Design",AutoSize=true},designs,prepare});
        var cad=new TabPage("Дерево CAD");
        cad.Controls.AddRange(new Control[]{tree,errors,status});
        var page=new TabPage("План импорта");
        var tools=new FlowLayoutPanel{Dock=DockStyle.Top,AutoSize=true};
        tools.Controls.Add(export);
        foreach(string title in new[]{"Обозначение","Наименование","Тип","Исполнение","Физический файл","Действие","Сопоставление","Конфликт / причина"})
            grid.Columns.Add(title,title);
        page.Controls.AddRange(new Control[]{grid,detail,totals,tools});
        grid.SelectionChanged+=delegate{
            detail.Clear();
            if(grid.CurrentRow==null)return;
            var proposal=grid.CurrentRow.Tag as Proposal;
            if(proposal!=null) detail.Text=proposal.Reason + Environment.NewLine + "Кандидаты PLM: " + Data.Json().Serialize(proposal.Candidates);
        };
        tabs.TabPages.Add(cad);
        tabs.TabPages.Add(page);
        Controls.AddRange(new Control[]{tabs,buttons,auth});
        address.TextChanged+=delegate{Disconnect();};
        username.TextChanged+=delegate{Disconnect();};
        designs.SelectedIndexChanged+=delegate{ClearPlan();};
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
        ClearPlan();SetBusy(true);
        var choice=(Choice)designs.SelectedItem;
        string url=address.Text, snapshot=json;
        connection.Text="Чтение каталога…";
        try {
            plan=await Task.Run(()=>Planner.Create(Data.Json().Deserialize<Map>(snapshot),url,choice.Design,api.Catalog(choice.Design.S("id"))));
            foreach(var row in (List<Proposal>)plan["parts"])
                grid.Rows[grid.Rows.Add(row.Marking,row.Name,row.Type,row.Embodiment,row.File,row.Action,row.Status,row.Reason)].Tag=row;
            foreach(var context in (List<object>)plan["localContext"]) {
                var entry=Data.Json().Deserialize<Map>(Data.Json().Serialize(context));
                var component=(Map)entry["occurrence"];
                grid.Rows.Add(component.S("Marking"),component.S("Name"),component.S("DocumentKind"),component.S("EmbodimentIndex"),
                    component.S("FileName"),"Сохранить в контексте","Хозяин: " + entry.S("ownerPosition"),component.S("PartsReadError"));
            }
            var counts=Data.Json().Deserialize<Map>(Data.Json().Serialize(plan["counts"]));
            totals.Text=String.Format("Parts: {0}   Связей BOM: {1}   Файлов: {2}   Исполнений: {3}   Локальных вхождений: {4}   Конфликтов: {5}",
                counts["parts"],counts["bom"],counts["files"],counts["embodiments"],counts["local"],counts["conflicts"]);
            tabs.SelectedIndex=1;
            connection.Text="Подключено • "+choice;
        } catch(Exception ex){ClearPlan();connection.Text="Ошибка чтения каталога";MessageBox.Show(this,ex.Message);}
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

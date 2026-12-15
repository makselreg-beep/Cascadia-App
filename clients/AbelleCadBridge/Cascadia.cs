using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net;
using System.Text;
using System.Web.Script.Serialization;
using Map = System.Collections.Generic.Dictionary<string, object>;

internal static class Data
{
    internal static JavaScriptSerializer Json() { return new JavaScriptSerializer { MaxJsonLength = int.MaxValue }; }
    internal static string S(this Map m, string k) { object v; return m.TryGetValue(k,out v) ? Convert.ToString(v) : ""; }
    internal static IEnumerable<Map> Rows(this Map m, string k) { return ((IEnumerable)m[k]).Cast<Map>(); }
}

internal sealed class Cascadia
{
    internal sealed class BomRejected : IOException {
        internal BomRejected(string message):base(message){}
    }
    readonly Uri origin;
    readonly CookieContainer cookies = new CookieContainer();
    internal readonly RequestPacing Pacing=new RequestPacing();
    public Cascadia(string address)
    {
        origin = new Uri(address, UriKind.Absolute);
        if ((origin.Scheme != "https" && !(origin.Scheme == "http" && origin.IsLoopback)) ||
            origin.UserInfo != "" || origin.AbsolutePath != "/" || origin.Query != "" || origin.Fragment != "")
            throw new ArgumentException("Введите адрес HTTPS или локальный адрес HTTP.");
    }

    internal string Server { get { return origin.AbsoluteUri; } }
    internal string UserId {get; private set;}
    internal Recovery Import;
    static Guid Identifier(string operation,string field,string value){
        Guid id;
        if(!Guid.TryParse(value,out id))
            throw new InvalidDataException(operation+": "+field+" = «"+value+"». Ожидался GUID.");
        return id;
    }
    internal sealed class AccessRefused : IOException {
        internal AccessRefused(string message):base(message){}
    }
    internal Map Binding(string document,string version,string part,int index,bool create) {
        string path="files/cad-documents/"+Identifier("Привязка CAD","documentId",document)+"/bindings";
        var body=new Map{{"versionId",Identifier("Привязка CAD","versionId",version).ToString()},{"partId",Identifier("Привязка CAD","partId",part).ToString()},
            {"embodimentIndex",index},{"singleVersion",true}};
        var data=create?Request(path,body):Request(path+"?versionId="+body["versionId"]+"&partId="+body["partId"]+"&embodimentIndex="+index);
        return (Map)data["binding"];
    }
    internal Map CadDocument(string id) {return Request("files/cad-documents/"+Identifier("Чтение CAD","documentId",id));}

    internal Map Upload(string owner,FileStream source,Action<long> transferred) {
        string route="items/"+Identifier("Загрузка","ownerId",owner)+"/files/upload";
        return Pacing.Send(route,false,()=>{source.Position=0;return UploadOnce(route,source,transferred);});
    }
    Map UploadOnce(string route,FileStream source,Action<long> transferred) {
        string boundary="abelle-"+Guid.NewGuid().ToString("N");
        string name=Path.GetFileName(source.Name);
        if(name.IndexOfAny(new[]{'"','\r','\n'})>=0)throw new IOException("Недопустимое имя файла.");
        byte[] header=Encoding.UTF8.GetBytes("--"+boundary+"\r\nContent-Disposition: form-data; name=\"file\"; filename=\""+name+"\"\r\nContent-Type: application/octet-stream\r\n\r\n");
        byte[] trailer=Encoding.ASCII.GetBytes("\r\n--"+boundary+"--\r\n");
        var request=(HttpWebRequest)WebRequest.Create(new Uri(origin,"/api/v1/"+route));
        request.CookieContainer=cookies; request.AllowAutoRedirect=false;
        request.Proxy=origin.IsLoopback?null:WebRequest.DefaultWebProxy;
        request.Method="POST"; request.AllowWriteStreamBuffering=false;
        request.ContentType="multipart/form-data; boundary="+boundary;
        request.ContentLength=checked(source.Length+header.Length+trailer.Length);
        using(var output=request.GetRequestStream()){
            output.Write(header,0,header.Length);
            var buffer=new byte[131072];
            int count;
            while((count=source.Read(buffer,0,buffer.Length))>0){
                output.Write(buffer,0,count);
                transferred(source.Position);
            }
            output.Write(trailer,0,trailer.Length);
        }
        using(var response=GetResponse(request,false))
        using(var reader=new StreamReader(response.GetResponseStream())){
            if(response.StatusCode!=HttpStatusCode.Created)throw new IOException("HTTP "+(int)response.StatusCode);
            var data=(Map)Data.Json().Deserialize<Map>(reader.ReadToEnd())["data"];
            return data.Rows("files").Single();
        }
    }
    internal Map CreatePart(Proposal part) {
        var metadata = new Map { {"marking",part.Marking},{"objectType",part.Type},{"embodimentIndex",part.Embodiment} };
        var data = Request("items", new Map { {"itemType","Part"},{"designId",part.TargetDesign},{"name",part.Name},
            {"attributes",new Map { {"abelleCad",metadata} }} });
        return (Map)data["item"];
    }

    internal Map Part(string id) {return (Map)Request("parts/"+Identifier("Чтение Part","partId",id))["part"];}
    internal List<Map> Bom(string id) {
        return Request("items/"+Identifier("Чтение BOM","parentPartId",id)+"/relationships?type=BOM").Rows("relationships").ToList();
    }
    internal void AddBom(List<Map> lines) {
        var result=Request("relationships/batch-create",new Map{{"relationships",lines},{"replaceExisting",false}});
        if(result.Rows("errors").Any() || Convert.ToInt32(result["created"])+Convert.ToInt32(result["skipped"])!=lines.Count)
            throw new IOException("Сервер не подтвердил все строки BOM.");
    }

    Map Request(string path, Map body = null)
    {
        return Pacing.Send(path,body==null || path=="files/search-by-sha256",()=>RequestOnce(path,body));
    }
    Map RequestOnce(string path, Map body)
    {
        var request = (HttpWebRequest)WebRequest.Create(new Uri(origin,"/api/v1/" + path));
        request.CookieContainer = cookies;
        request.AllowAutoRedirect = false;
        request.Proxy = origin.IsLoopback ? null : WebRequest.DefaultWebProxy;
        if (body != null) {
            request.Method = "POST";
            request.ContentType = "application/json";
            byte[] bytes = Encoding.UTF8.GetBytes(Data.Json().Serialize(body));
            using (var stream = request.GetRequestStream()) stream.Write(bytes,0,bytes.Length);
        }
        using (var response = GetResponse(request, path == "auth/login"))
        using (var reader = new StreamReader(response.GetResponseStream())) {
            if (response.StatusCode != (path=="items" || path=="relationships/batch-create" ? HttpStatusCode.Created : HttpStatusCode.OK)) throw new IOException("HTTP " + (int)response.StatusCode);
            if (path == "auth/login" && origin.Scheme == "http" && origin.IsLoopback) {
                // Framework omits Secure cookies on HTTP localhost. Match browser
                // loopback behavior within this fixed-origin, redirect-free session.
                var session = response.Cookies["session"];
                if (session != null && session.Secure && cookies.GetCookies(request.RequestUri)["session"] == null)
                    cookies.Add(origin, new Cookie("session", session.Value, "/") { HttpOnly = true });
            }
            return (Map)Data.Json().Deserialize<Map>(reader.ReadToEnd())["data"];
        }
    }

    static HttpWebResponse GetResponse(HttpWebRequest request, bool signingIn) {
        try { return (HttpWebResponse)request.GetResponse(); }
        catch (WebException ex) {
            using (var response = ex.Response as HttpWebResponse) {
                if (response == null) throw;
                int status=(int)response.StatusCode;
                if(status==429)throw Limit(response);
                if(request.Method=="POST" && (status==401 || status==403) &&
                    (request.RequestUri.AbsolutePath=="/api/v1/items" || request.RequestUri.AbsolutePath.EndsWith("/files/upload")))
                    throw new AccessRefused("Запрос отклонён до записи (HTTP "+status+"). Проверьте сеанс и права доступа.");
                if(request.RequestUri.AbsolutePath.EndsWith("/bindings") && status==409)
                    throw new IOException("Конфликт CAD: Part связан с другим документом, версией или исполнением.");
                if(request.RequestUri.AbsolutePath=="/api/v1/relationships/batch-create" &&
                    new[]{400,401,403,404,409,422,423}.Contains(status)) {
                    string reason=response.StatusDescription;
                    using(var reader=new StreamReader(response.GetResponseStream())) {
                        try {
                            var body=Data.Json().Deserialize<Map>(reader.ReadToEnd());
                            object error;
                            if(body!=null && body.TryGetValue("error",out error) && error is Map && ((Map)error).S("message")!="")
                                reason=((Map)error).S("message");
                        } catch(ArgumentException) { }
                    }
                    throw new BomRejected("Cascadia отклонила создание BOM (HTTP "+status+"): "+reason);
                }
                if (response.StatusCode == HttpStatusCode.NotFound) throw new FileNotFoundException(request.RequestUri.AbsolutePath);
                if (response.StatusCode == HttpStatusCode.Unauthorized)
                    throw new IOException(signingIn
                        ? "Вход отклонён (401). Проверьте email учётной записи и пароль в Cascadia."
                        : "Сервер не принял сеанс при чтении " + request.RequestUri.AbsolutePath + " (401). Подключитесь снова.");
                throw new IOException(request.Method + " " + request.RequestUri.AbsolutePath + " — HTTP " + (int)response.StatusCode);
            }
        }
    }

    internal static RequestPacing.Limited Limit(HttpWebResponse response){
        var error=new RequestPacing.Limited{Header=response.Headers["Retry-After"]};
        try{
            using(var reader=new StreamReader(response.GetResponseStream())){
                var body=Data.Json().Deserialize<Map>(reader.ReadToEnd());
                object value;
                error.BeforeHandler=body!=null && body.TryGetValue("error",out value) &&
                    value is Map && ((Map)value).S("code")=="RATE_LIMITED";
            }
        }catch(ArgumentException){}catch(InvalidOperationException){}
        return error;
    }

    internal void Login(string username,string password) {
        Request("auth/login",new Map { {"username",username.Trim()},{"password",password} });
        UserId=Guid.Parse(((Map)Request("auth/session")["user"]).S("id")).ToString();
    }

    List<Map> Pages(string route,string field) {
        var rows = new List<Map>();
        do {
            var page = Request(route + "limit=100&offset=" + rows.Count);
            var batch = page.Rows(field).ToList();
            rows.AddRange(batch);
            if (rows.Count >= Convert.ToInt32(page["total"])) return rows;
            if (batch.Count == 0) throw new IOException("Пагинация каталога прервана.");
        } while (true);
    }

    internal List<Map> Designs() { return Pages("designs?","designs"); }

    internal List<Map> Catalog(string designId) {
        var parts = Pages("designs/" + Guid.Parse(designId) + "/items?type=Part&","items");
        foreach (var part in parts) {
            var files = Request("items/" + Guid.Parse(part.S("id")) + "/files").Rows("files")
                .Select(file => new Map {
                    {"id",file["id"]},{"originalFileName",file["originalFileName"]},{"fileHash",file["fileHash"]},
                    {"itemId",part["id"]},{"fileVersion",file["fileVersion"]},{"fileSize",file["fileSize"]},
                    {"fileName",file["fileName"]},{"isLatestVersion",file["isLatestVersion"]},{"branchId",file["branchId"]}
                }).ToList();
            part["files"] = files;
            foreach (var file in files) {
                var nodes = Request("files/" + Guid.Parse(file.S("id")) + "/cad-nodes").Rows("nodes");
                file["nodes"] = nodes.ToList();
            }
        }
        return parts;
    }
    internal List<Map> HashMatches(List<string> hashes,List<Map> catalog,out string coverage) {
        var matches=new List<Map>();
        coverage="Пакетный поиск по сохранённым SHA-256 всех доступных версий";
        try {
            for(int i=0;i<hashes.Count;i+=1000)
                matches.AddRange(Request("files/search-by-sha256",new Map{{"hashes",hashes.Skip(i).Take(1000).ToArray()}}).Rows("matches"));
            return matches;
        } catch(FileNotFoundException) {
            coverage="Ограниченный поиск: версии доступных файлов текущих Parts перечисленных Designs. Для полного охвата обновите сервер.";
        }
        var wanted=new HashSet<string>(hashes,StringComparer.OrdinalIgnoreCase);
        var seen=new HashSet<string>();
        foreach(var part in catalog) foreach(var file in part.Rows("files")) {
            foreach(var version in Request("files/"+Guid.Parse(file.S("id"))+"/versions").Rows("versions")) {
                if(!seen.Add(version.S("id")))continue;
                var record=version.S("id")==file.S("id") ? file :
                    (Map)Request("files/"+Guid.Parse(version.S("id"))+"/metadata")["file"];
                if(!wanted.Contains(record.S("fileHash")))continue;
                matches.Add(new Map {{"versionId",record["id"]},{"fileName",record["fileName"]},
                    {"originalFileName",record["originalFileName"]},{"fileHash",record["fileHash"]},
                    {"fileSize",record["fileSize"]},{"fileVersion",version["fileVersion"]},{"isLatestVersion",version["isLatestVersion"]},
                    {"branchId",record["branchId"]},{"itemId",part["id"]},{"itemNumber",part["itemNumber"]},{"itemType","Part"},
                    {"name",part["name"]},{"currentItem",true},{"designId",part["designId"]},{"designName",part["designName"]}});
            }
        }
        return matches;
    }}

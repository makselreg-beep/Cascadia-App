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
    readonly Uri origin;
    readonly CookieContainer cookies = new CookieContainer();
    public Cascadia(string address)
    {
        origin = new Uri(address, UriKind.Absolute);
        if ((origin.Scheme != "https" && !(origin.Scheme == "http" && origin.IsLoopback)) ||
            origin.UserInfo != "" || origin.AbsolutePath != "/" || origin.Query != "" || origin.Fragment != "")
            throw new ArgumentException("Введите адрес HTTPS или локальный адрес HTTP.");
    }

    Map Request(string path, Map login = null)
    {
        var request = (HttpWebRequest)WebRequest.Create(new Uri(origin,"/api/v1/" + path));
        request.CookieContainer = cookies;
        request.AllowAutoRedirect = false;
        request.Proxy = origin.IsLoopback ? null : WebRequest.DefaultWebProxy;
        if (login != null) {
            request.Method = "POST";
            request.ContentType = "application/json";
            byte[] bytes = Encoding.UTF8.GetBytes(Data.Json().Serialize(login));
            using (var stream = request.GetRequestStream()) stream.Write(bytes,0,bytes.Length);
        }
        using (var response = (HttpWebResponse)request.GetResponse())
        using (var reader = new StreamReader(response.GetResponseStream())) {
            if (response.StatusCode != HttpStatusCode.OK) throw new IOException("HTTP " + (int)response.StatusCode);
            return (Map)Data.Json().Deserialize<Map>(reader.ReadToEnd())["data"];
        }
    }

    internal void Login(string username,string password) {
        Request("auth/login",new Map { {"username",username},{"password",password} });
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
                    {"itemId",part["id"]},{"fileVersion",file["fileVersion"]}
                }).ToList();
            part["files"] = files;
            foreach (var file in files) {
                var nodes = Request("files/" + Guid.Parse(file.S("id")) + "/cad-nodes").Rows("nodes");
                file["nodes"] = nodes.ToList();
            }
        }
        return parts;
    }
}

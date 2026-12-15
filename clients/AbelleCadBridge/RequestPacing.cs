using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Threading;

// One instance per Cascadia session. UI operations are serialized by SetBusy.
internal sealed class RequestPacing
{
    readonly Stopwatch clock=Stopwatch.StartNew();
    readonly Dictionary<string,long> next=new Dictionary<string,long>();
    long cooldown;
    internal CancellationToken Stop;
    internal IProgress<string> Status;

    internal sealed class Rejected : IOException {
        internal Rejected():base("Исчерпан лимит повторов HTTP 429. Операция остановлена."){}
    }
    internal sealed class Limited : IOException {
        internal string Header;
        internal bool BeforeHandler;
    }

    internal T Send<T>(string route,bool readOnly,Func<T> send){
        string bucket=route=="auth/login"?"login":route.EndsWith("/files/upload")?"upload":"api";
        int spacing=bucket=="login"?6100:bucket=="upload"?650:70;
        for(int attempt=0;;attempt++){
            long slot;
            next.TryGetValue(bucket,out slot);
            long until=Math.Max(slot,cooldown);
            long left;
            while((left=until-clock.ElapsedMilliseconds)>0){
                if(Status!=null && (until==cooldown || left>=1000))
                    Status.Report((until==cooldown?"HTTP 429":"Лимит "+bucket)+" • ожидание "+((left+999)/1000)+" с");
                Stop.WaitHandle.WaitOne((int)Math.Min(left,1000));
                Stop.ThrowIfCancellationRequested();
            }
            Stop.ThrowIfCancellationRequested();
            next[bucket]=clock.ElapsedMilliseconds+spacing;
            try{
                try{return send();}
                catch(WebException ex){
                    using(var response=ex.Response as HttpWebResponse){
                        if(response==null || (int)response.StatusCode!=429)throw;
                        throw Cascadia.Limit(response);
                    }
                }
            }
            catch(Limited ex){
                double seconds=Delay(ex.Header,attempt);
                cooldown=clock.ElapsedMilliseconds+(long)Math.Ceiling(seconds*1000);
                if(!readOnly && !ex.BeforeHandler)
                    throw new IOException("HTTP 429: источник отказа не подтверждён. Требуется сверка записи.");
                if(attempt>=5)throw new Rejected();
            }
        }
    }
    static double Delay(string header,int attempt){
        uint seconds;
        if(uint.TryParse(header,NumberStyles.None,CultureInfo.InvariantCulture,out seconds))return Math.Max(1d,seconds);
        DateTimeOffset date;
        if(DateTimeOffset.TryParse(header,CultureInfo.InvariantCulture,DateTimeStyles.AssumeUniversal,out date))
            return Math.Max(1,(date-DateTimeOffset.UtcNow).TotalSeconds);
        return Math.Min(32,1<<attempt);
    }
}

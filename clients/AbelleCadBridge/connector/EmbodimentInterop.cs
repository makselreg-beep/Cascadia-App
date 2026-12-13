using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

// Read only IEmbodimentsManager using the GUID from the installed v21 type library.
// This avoids guessing a GUID or relying on the default IPart7 IDispatch interface.
public static class AbelleEmbodimentInterop {
    [DllImport("oleaut32.dll", CharSet=CharSet.Unicode, PreserveSig=true)]
    private static extern int LoadTypeLibEx(string file, int regkind, out ITypeLib lib);
    [DllImport("oleaut32.dll")] private static extern int VariantClear(IntPtr variant);
    private static Guid iid;
    private static bool initialized;
    public static void Initialize(string path) {
        if(initialized) return;
        ITypeLib lib;
        Marshal.ThrowExceptionForHR(LoadTypeLibEx(path, 2, out lib)); // REGKIND_NONE
        try {
            for(int i=0;i<lib.GetTypeInfoCount();i++) {
                string name, doc, help; int context;
                lib.GetDocumentation(i,out name,out doc,out context,out help);
                if(!String.Equals(name,"IEmbodimentsManager",StringComparison.OrdinalIgnoreCase)) continue;
                ITypeInfo info; lib.GetTypeInfo(i,out info);
                try {
                    IntPtr attr; info.GetTypeAttr(out attr);
                    try {
                        var ta=(System.Runtime.InteropServices.ComTypes.TYPEATTR)Marshal.PtrToStructure(attr,typeof(System.Runtime.InteropServices.ComTypes.TYPEATTR));
                        if(ta.typekind!=System.Runtime.InteropServices.ComTypes.TYPEKIND.TKIND_DISPATCH && (ta.wTypeFlags & System.Runtime.InteropServices.ComTypes.TYPEFLAGS.TYPEFLAG_FDUAL)==0)
                            throw new InvalidOperationException("IEmbodimentsManager is not a dispatch interface");
                        iid=ta.guid;
                    }
                    finally { info.ReleaseTypeAttr(attr); }
                } finally { Marshal.ReleaseComObject(info); }
                initialized=true; return;
            }
            throw new InvalidOperationException("IEmbodimentsManager not found in " + path);
        } finally { Marshal.ReleaseComObject(lib); }
    }
    [StructLayout(LayoutKind.Sequential)] private struct Params {
        public IntPtr args, named; public int count, namedCount;
    }
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int Names(IntPtr self, ref Guid riid, IntPtr names, uint count, uint lcid, out int id);
    [UnmanagedFunctionPointer(CallingConvention.StdCall)]
    private delegate int Invoke(IntPtr self, int id, ref Guid riid, uint lcid, ushort flags, ref Params args, IntPtr result, IntPtr exception, IntPtr argError);
    private static object Read(IntPtr p, string name, ushort flags) {
        IntPtr table=Marshal.ReadIntPtr(p);
        Names names=(Names)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(table,5*IntPtr.Size),typeof(Names));
        Invoke call=(Invoke)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(table,6*IntPtr.Size),typeof(Invoke));
        IntPtr str=Marshal.StringToCoTaskMemUni(name), list=IntPtr.Zero, result=IntPtr.Zero;
        try {
            list=Marshal.AllocCoTaskMem(IntPtr.Size); Marshal.WriteIntPtr(list,str);
            Guid zero=Guid.Empty; int id;
            Marshal.ThrowExceptionForHR(names(p,ref zero,list,1,0,out id));
            Params args=new Params(); result=Marshal.AllocCoTaskMem(32);
            for(int i=0;i<32;i++) Marshal.WriteByte(result,i,0);
            Marshal.ThrowExceptionForHR(call(p,id,ref zero,0,flags,ref args,result,IntPtr.Zero,IntPtr.Zero));
            return Marshal.GetObjectForNativeVariant(result);
        } finally {
            if(result!=IntPtr.Zero){VariantClear(result);Marshal.FreeCoTaskMem(result);}
            if(list!=IntPtr.Zero)Marshal.FreeCoTaskMem(list);
            Marshal.FreeCoTaskMem(str);
        }
    }
    // Explicit one-argument IDispatch call for documented SetCurrentEmbodiment(VARIANT).
    public static bool SetCurrent(object obj, int index) {
        if(!initialized) throw new InvalidOperationException("Embodiment SDK not initialized");
        IntPtr unk=Marshal.GetIUnknownForObject(obj), p=IntPtr.Zero, str=IntPtr.Zero, namesPtr=IntPtr.Zero, arg=IntPtr.Zero, result=IntPtr.Zero;
        try {
            Marshal.ThrowExceptionForHR(Marshal.QueryInterface(unk,ref iid,out p));
            IntPtr table=Marshal.ReadIntPtr(p);
            Names names=(Names)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(table,5*IntPtr.Size),typeof(Names));
            Invoke call=(Invoke)Marshal.GetDelegateForFunctionPointer(Marshal.ReadIntPtr(table,6*IntPtr.Size),typeof(Invoke));
            str=Marshal.StringToCoTaskMemUni("SetCurrentEmbodiment"); namesPtr=Marshal.AllocCoTaskMem(IntPtr.Size); Marshal.WriteIntPtr(namesPtr,str);
            Guid zero=Guid.Empty; int id; Marshal.ThrowExceptionForHR(names(p,ref zero,namesPtr,1,0,out id));
            arg=Marshal.AllocCoTaskMem(32); result=Marshal.AllocCoTaskMem(32);
            for(int i=0;i<32;i++){Marshal.WriteByte(arg,i,0);Marshal.WriteByte(result,i,0);}
            Marshal.GetNativeVariantForObject(index,arg);
            Params args=new Params(); args.args=arg; args.count=1;
            Marshal.ThrowExceptionForHR(call(p,id,ref zero,0,1,ref args,result,IntPtr.Zero,IntPtr.Zero));
            object value=Marshal.GetObjectForNativeVariant(result);
            if(!(value is bool)) throw new InvalidOperationException("SetCurrentEmbodiment did not return Boolean");
            return (bool)value;
        } finally {
            if(result!=IntPtr.Zero){VariantClear(result);Marshal.FreeCoTaskMem(result);}
            if(arg!=IntPtr.Zero){VariantClear(arg);Marshal.FreeCoTaskMem(arg);}
            if(namesPtr!=IntPtr.Zero)Marshal.FreeCoTaskMem(namesPtr);if(str!=IntPtr.Zero)Marshal.FreeCoTaskMem(str);
            if(p!=IntPtr.Zero)Marshal.Release(p);Marshal.Release(unk);
        }
    }
    public static object Get(object obj,string name) {
        if(!initialized)throw new InvalidOperationException("Embodiment SDK not initialized");
        IntPtr unk=Marshal.GetIUnknownForObject(obj), p=IntPtr.Zero;
        try {
            Marshal.ThrowExceptionForHR(Marshal.QueryInterface(unk,ref iid,out p));
            try{return Read(p,name,2);}catch(COMException){return Read(p,"Get"+name,1);}
        } finally {if(p!=IntPtr.Zero)Marshal.Release(p);Marshal.Release(unk);}
    }
}

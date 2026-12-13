using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

// Read-only COM/type-library inspection. It describes callable members but never invokes them.
public static class AbelleKOMPASApiInspector
{
    [ComImport]
    [Guid("00020400-0000-0000-C000-000000000046")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IDispatchNative
    {
        [PreserveSig]
        int GetTypeInfoCount(out uint count);

        [PreserveSig]
        int GetTypeInfo(uint index, int lcid, out ITypeInfo typeInfo);
    }

    private static string SafeEnumName(object value)
    {
        try { return Enum.GetName(value.GetType(), value) ?? Convert.ToString(value); }
        catch { return Convert.ToString(value); }
    }

    private static Dictionary<string, object> DescribeTypeInfo(ITypeInfo info)
    {
        string typeName, typeDoc, helpFile;
        int helpContext;
        info.GetDocumentation(-1, out typeName, out typeDoc, out helpContext, out helpFile);

        IntPtr attrPtr = IntPtr.Zero;
        System.Runtime.InteropServices.ComTypes.TYPEATTR attr;
        info.GetTypeAttr(out attrPtr);
        try { attr = (System.Runtime.InteropServices.ComTypes.TYPEATTR)Marshal.PtrToStructure(attrPtr, typeof(System.Runtime.InteropServices.ComTypes.TYPEATTR)); }
        finally { info.ReleaseTypeAttr(attrPtr); }

        var members = new List<Dictionary<string, object>>();
        for (int i = 0; i < attr.cFuncs; i++)
        {
            IntPtr funcPtr = IntPtr.Zero;
            try
            {
                info.GetFuncDesc(i, out funcPtr);
                System.Runtime.InteropServices.ComTypes.FUNCDESC fd = (System.Runtime.InteropServices.ComTypes.FUNCDESC)Marshal.PtrToStructure(funcPtr, typeof(System.Runtime.InteropServices.ComTypes.FUNCDESC));
                string[] names = new string[32];
                int nameCount = 0;
                try { info.GetNames(fd.memid, names, names.Length, out nameCount); }
                catch { nameCount = 0; }

                var parameters = new List<string>();
                for (int n = 1; n < nameCount && n < names.Length; n++)
                    if (!String.IsNullOrEmpty(names[n])) parameters.Add(names[n]);

                var parameterTypes = new List<string>();
                int elemSize = Marshal.SizeOf(typeof(System.Runtime.InteropServices.ComTypes.ELEMDESC));
                for (int n = 0; n < fd.cParams; n++)
                {
                    IntPtr elemPtr = new IntPtr(fd.lprgelemdescParam.ToInt64() + (long)n * elemSize);
                    System.Runtime.InteropServices.ComTypes.ELEMDESC elem = (System.Runtime.InteropServices.ComTypes.ELEMDESC)Marshal.PtrToStructure(elemPtr, typeof(System.Runtime.InteropServices.ComTypes.ELEMDESC));
                    parameterTypes.Add(SafeEnumName((VarEnum)elem.tdesc.vt));
                }

                members.Add(new Dictionary<string, object>
                {
                    { "Name", nameCount > 0 ? names[0] : ("DISPID_" + fd.memid) },
                    { "DispId", fd.memid },
                    { "InvokeKind", SafeEnumName(fd.invkind) },
                    { "FunctionKind", SafeEnumName(fd.funckind) },
                    { "ParameterCount", (int)fd.cParams },
                    { "OptionalParameterCount", (int)fd.cParamsOpt },
                    { "ReturnVarType", SafeEnumName((VarEnum)fd.elemdescFunc.tdesc.vt) },
                    { "ParameterNames", parameters.ToArray() },
                    { "ParameterVarTypes", parameterTypes.ToArray() }
                });
            }
            finally
            {
                if (funcPtr != IntPtr.Zero) info.ReleaseFuncDesc(funcPtr);
            }
        }

        return new Dictionary<string, object>
        {
            { "Name", typeName },
            { "Guid", attr.guid.ToString("B") },
            { "TypeKind", SafeEnumName(attr.typekind) },
            { "Members", members.ToArray() }
        };
    }

    public static object DescribeTypeLibrary(string path, string targetInterface)
    {
        ITypeLib lib = null;
        int hr = LoadTypeLibEx(path, 2, out lib);
        Marshal.ThrowExceptionForHR(hr);
        try
        {
            var names = new List<string>();
            Dictionary<string, object> target = null;
            for (int i = 0; i < lib.GetTypeInfoCount(); i++)
            {
                string name, doc, help;
                int context;
                lib.GetDocumentation(i, out name, out doc, out context, out help);
                System.Runtime.InteropServices.ComTypes.TYPEKIND kind;
                lib.GetTypeInfoType(i, out kind);
                if (kind == System.Runtime.InteropServices.ComTypes.TYPEKIND.TKIND_INTERFACE ||
                    kind == System.Runtime.InteropServices.ComTypes.TYPEKIND.TKIND_DISPATCH ||
                    kind == System.Runtime.InteropServices.ComTypes.TYPEKIND.TKIND_COCLASS)
                    names.Add(name);

                if (String.Equals(name, targetInterface, StringComparison.OrdinalIgnoreCase))
                {
                    ITypeInfo info;
                    lib.GetTypeInfo(i, out info);
                    try { target = DescribeTypeInfo(info); }
                    finally { if (Marshal.IsComObject(info)) Marshal.ReleaseComObject(info); }
                }
            }

            return new Dictionary<string, object>
            {
                { "Path", path },
                { "InterfaceNames", names.ToArray() },
                { "TargetInterface", target ?? (object)new Dictionary<string, object> {
                    { "Name", targetInterface }, { "Available", false }, { "Members", new object[0] }
                } }
            };
        }
        finally
        {
            if (lib != null && Marshal.IsComObject(lib)) Marshal.ReleaseComObject(lib);
        }
    }

    public static object DescribeDispatch(object instance)
    {
        if (instance == null)
            return new Dictionary<string, object> { { "Available", false }, { "Reason", "Object is null" } };

        IntPtr pDispatch = IntPtr.Zero;
        IDispatchNative dispatch = null;
        ITypeInfo info = null;
        try
        {
            pDispatch = Marshal.GetIDispatchForObject(instance);
            dispatch = (IDispatchNative)Marshal.GetTypedObjectForIUnknown(pDispatch, typeof(IDispatchNative));
            uint count;
            Marshal.ThrowExceptionForHR(dispatch.GetTypeInfoCount(out count));
            if (count == 0)
                return new Dictionary<string, object> { { "Available", false }, { "Reason", "IDispatch exposes no type information" } };

            Marshal.ThrowExceptionForHR(dispatch.GetTypeInfo(0, 0, out info));
            var result = DescribeTypeInfo(info);
            result["Available"] = true;
            return result;
        }
        catch (Exception ex)
        {
            return new Dictionary<string, object>
            {
                { "Available", false },
                { "Reason", ex.GetType().FullName + ": " + ex.Message }
            };
        }
        finally
        {
            if (info != null && Marshal.IsComObject(info)) Marshal.ReleaseComObject(info);
            if (dispatch != null && Marshal.IsComObject(dispatch)) Marshal.ReleaseComObject(dispatch);
            if (pDispatch != IntPtr.Zero) Marshal.Release(pDispatch);
        }
    }

    [DllImport("oleaut32.dll", CharSet = CharSet.Unicode, PreserveSig = true)]
    private static extern int LoadTypeLibEx(string file, int regkind, out ITypeLib lib);
}

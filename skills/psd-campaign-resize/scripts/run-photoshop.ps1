param([Parameter(Mandatory=$true)][string] $JobScript)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
$source = [IO.File]::ReadAllText($JobScript, [Text.Encoding]::UTF8)

# Explicit IDispatch invocation also works when Photoshop's COM type library cannot load.
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Threading;
using DISPPARAMS = System.Runtime.InteropServices.ComTypes.DISPPARAMS;
using EXCEPINFO = System.Runtime.InteropServices.ComTypes.EXCEPINFO;

[ComImport, Guid("00020400-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface Dispatch {
    [PreserveSig] int GetTypeInfoCount(out uint count);
    [PreserveSig] int GetTypeInfo(uint index, uint lcid, out IntPtr info);
    [PreserveSig] int GetIDsOfNames(ref Guid iid, [MarshalAs(UnmanagedType.LPArray, ArraySubType=UnmanagedType.LPWStr, SizeParamIndex=2)] string[] names,
        uint count, uint lcid, [Out, MarshalAs(UnmanagedType.LPArray, SizeParamIndex=2)] int[] ids);
    [PreserveSig] int Invoke(int member, ref Guid iid, uint lcid, ushort flags, ref DISPPARAMS args,
        IntPtr result, out EXCEPINFO exception, out uint badArgument);
}

public static class PhotoshopDispatch {
    [DllImport("oleaut32.dll")] static extern int VariantClear(IntPtr variant);
    static readonly int VariantSize = IntPtr.Size == 8 ? 24 : 16;
    public static void Run(string script) {
        Type registered = Type.GetTypeFromProgID("Photoshop.Application");
        if (registered == null) throw new InvalidOperationException("Photoshop.Application is not registered. Open Photoshop once and retry.");
        object photoshop = Activator.CreateInstance(registered);
        IntPtr input = IntPtr.Zero, result = IntPtr.Zero;
        try {
            var dispatch = (Dispatch)photoshop;
            Guid iid = Guid.Empty;
            var ids = new int[1];
            Marshal.ThrowExceptionForHR(dispatch.GetIDsOfNames(ref iid, new[]{"DoJavaScript"}, 1, 0, ids));
            input = Marshal.AllocCoTaskMem(VariantSize * 3);
            for (int i = 0; i < VariantSize * 3; i++) Marshal.WriteByte(input, i, 0);
            result = Marshal.AllocCoTaskMem(VariantSize);
            for (int i = 0; i < VariantSize; i++) Marshal.WriteByte(result, i, 0);
            // Automation arguments are stored in reverse order.
            Marshal.GetNativeVariantForObject(1, input);
            Marshal.GetNativeVariantForObject(new object[0], IntPtr.Add(input, VariantSize));
            Marshal.GetNativeVariantForObject(script, IntPtr.Add(input, VariantSize * 2));
            var args = new DISPPARAMS { rgvarg=input, cArgs=3 };
            EXCEPINFO exception;
            uint badArgument;
            int hr;
            int attempt = 0;
            do {
                if (attempt > 0) Thread.Sleep(800);
                hr = dispatch.Invoke(ids[0], ref iid, 0, 1, ref args, result, out exception, out badArgument);
                attempt++;
            } while (attempt < 4 &&
                (hr == unchecked((int)0x80010001) || hr == unchecked((int)0x8001010A)));
            if (hr < 0 && !String.IsNullOrEmpty(exception.bstrDescription)) {
                throw new COMException(exception.bstrDescription, hr);
            }
            Marshal.ThrowExceptionForHR(hr);
        } finally {
            if (result != IntPtr.Zero) { VariantClear(result); Marshal.FreeCoTaskMem(result); }
            if (input != IntPtr.Zero) {
                for (int i = 0; i < 3; i++) VariantClear(IntPtr.Add(input, VariantSize * i));
                Marshal.FreeCoTaskMem(input);
            }
            Marshal.FinalReleaseComObject(photoshop);
        }
    }
}
'@
[PhotoshopDispatch]::Run($source)

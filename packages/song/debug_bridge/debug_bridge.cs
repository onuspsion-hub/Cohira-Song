using System;
using System.Collections.Generic;
using System.CodeDom.Compiler;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Threading;
using System.Threading.Tasks;
using System.Reflection;

/// <summary>
/// C# Debug Bridge - A drop-in module for peeking inside C# applications.
/// Uses the built-in CSharpCodeProvider for code evaluation (no external dependencies).
/// </summary>
public class DebugBridge
{
    private Dictionary<string, object> _namespace;
    private int _port;
    private bool _running;
    private TcpListener _listener;

    public DebugBridge(Dictionary<string, object> ns, int port = 7333)
    {
        _namespace = ns;
        _port = port;
        _running = false;
    }

    public void Start()
    {
        _running = true;
        _listener = new TcpListener(IPAddress.Loopback, _port);
        _listener.Start();
        Console.WriteLine($"[DebugBridge] Listening on port {_port}...");

        while (_running)
        {
            if (_listener.Pending())
            {
                var client = _listener.AcceptTcpClient();
                Task.Run(() => HandleClient(client));
            }
            Thread.Sleep(10);
        }
    }

    private void HandleClient(TcpClient client)
    {
        try
        {
            using var stream = client.GetStream();
            byte[] buffer = new byte[4096];
            int bytesRead = stream.Read(buffer, 0, buffer.Length);
            
            if (bytesRead == 0) return;

            string data = System.Text.Encoding.UTF8.GetString(buffer, 0, bytesRead);
            var request = Newtonsoft.Json.JsonConvert.DeserializeObject<Dictionary<string, object>>(data);

            string code = request.ContainsKey("code") ? request["code"].ToString() : "";
            object id = request.ContainsKey("id") ? request["id"] : null;

            string result = null;
            string error = null;
            string stdout = "";

            try
            {
                // Build the code to execute inside a generated method
                string codeToRun = GenerateCode(code);

                var provider = new Microsoft.CSharp.CSharpCodeProvider();
                var options = new CompilerParameters
                {
                    GenerateInMemory = true,
                    ReferencedAssemblies = { "System.dll", "System.Core.dll" }
                };

                var resultCompiler = provider.CompileAssemblyFromSource(options, codeToRun);

                if (resultCompiler.Errors.HasErrors)
                {
                    error = "Compilation Error: " + string.Join("\n", resultCompiler.Errors);
                }
                else
                {
                    var assembly = resultCompiler.CompiledAssembly;
                    var type = assembly.GetType("DebugBridgeScript");
                    var instance = Activator.CreateInstance(type);
                    
                    using var sw = new StringWriter();
                    Console.SetOut(sw);

                    var method = type.GetMethod("Execute");
                    result = method.Invoke(instance, null)?.ToString();

                    Console.SetOut(Console.Out);
                    stdout = sw.ToString();
                }
            }
            catch (Exception ex)
            {
                error = ex.Message;
            }

            var response = new Dictionary<string, object>
            {
                { "id", id },
                { "result", result },
                { "stdout", stdout },
                { "error", error }
            };

            string responseJson = Newtonsoft.Json.JsonConvert.SerializeObject(response);
            byte[] responseBytes = System.Text.Encoding.UTF8.GetBytes(responseJson);
            stream.Write(responseBytes, 0, responseBytes.Length);
        }
        catch (Exception ex)
        {
            Console.WriteLine($"[DebugBridge] Client error: {ex.Message}");
        }
        finally
        {
            client.Close();
        }
    }

    // Generates a C# class with the provided code inside an Execute method
    private string GenerateCode(string code)
    {
        // Build namespace variable assignments
        string nsAssignments = "";
        foreach (var entry in _namespace)
        {
            // Basic type inference for simplicity (in a real app, you'd need a robust type mapper)
            string type = "var";
            if (entry.Value is int) type = "int";
            else if (entry.Value is string) type = "string";
            else if (entry.Value is bool) type = "bool";

            string value = entry.Value.ToString();
            if (type == "string") value = $"\"{value.Replace("\\", "\\\\").Replace("\"", "\\\"")}\"";

            nsAssignments += $"            {type} {entry.Key} = {value};\n";
        }

        return $@"
using System;
using System.IO;

public class DebugBridgeScript
{{
    public string Execute()
    {{
        // Injected namespace variables
{nsAssignments}
        // User code
        return ({code}).ToString();
    }}
}}";
    }

    public void Stop()
    {
        _running = false;
        _listener?.Stop();
    }
}

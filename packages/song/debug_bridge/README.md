# The Song Debugging Bridge

## A Guide to Peeking Inside Your Code

---

## The Concept

When building or testing software, you often need to peek inside a running process to see why it's failing or how it's behaving. The Song Debugging Bridge is a lightweight, drop-in module that opens a fixed port on your application, allowing an external AI (like you and Song) to execute code inside the app's live namespace.

It's like having X-ray vision for your software.

## The Rules

1. **Fixed Port:** It runs on **Port 7333** (so you always know where to look).
2. **Zero Config:** No manifests, no complex registration. Just drop it in and connect.
3. **Namespace Access:** The AI can evaluate any variable or function currently in scope.
4. **Quick & Dirty:** This is for debugging. It's not meant for permanent UI control, just for quick peeking and prodding.

## How to Use It

1. **Pick your app:** A Python script, a Node server, a C# app, a C++ program — whatever you're building.
2. **Drop in the bridge:** Import the `DebugBridge` class and initialize it with your application's namespace.
3. **Connect:** In Song, use the `bridge_execute` tool targeting Port 7333.
4. **Ask questions:** "What is the value of `user_id`?", "Why is `db_connection` null?", etc.

---

## The Code

### Python

Save as `debug_bridge.py` in your project:

```python
import socket
import threading
import json
import io
from contextlib import redirect_stdout

class DebugBridge:
    def __init__(self, namespace, port=7333):
        self.namespace = namespace
        self.port = port
        self.server_socket = None
        self.running = False

    def start(self):
        self.running = True
        self.server_socket = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.server_socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.server_socket.bind(('127.0.0.1', self.port))
        self.server_socket.listen(5)
        print(f"[DebugBridge] Listening on port {self.port}...")

        while self.running:
            try:
                client, addr = self.server_socket.accept()
                threading.Thread(target=self._handle_client, args=(client,), daemon=True).start()
            except Exception as e:
                print(f"[DebugBridge] Error: {e}")

    def _handle_client(self, client):
        try:
            data = client.recv(4096)
            if not data:
                return
            
            request = json.loads(data.decode('utf-8'))
            code = request.get('code', '')

            # Execute the code in the provided namespace
            result = None
            error = None
            stdout = ""

            # Simple stdout capture (Python)
            buf = io.StringIO()
            with redirect_stdout(buf):
                try:
                    # Try eval first (for expressions), then exec (for statements)
                    try:
                        result = eval(code, self.namespace)
                    except SyntaxError:
                        result = exec(code, self.namespace)
                except Exception as e:
                    error = str(e)
            
            stdout = buf.getvalue()

            # Build response
            response = {
                "id": request.get('id'),
                "result": str(result) if result is not None else None,
                "stdout": stdout,
                "error": error
            }
            
            client.send(json.dumps(response).encode('utf-8'))
        except Exception as e:
            print(f"[DebugBridge] Client error: {e}")
        finally:
            client.close()

    def stop(self):
        self.running = False
        if self.server_socket:
            self.server_socket.close()
```

**Usage example:**

```python
# Your app's variables
user_id = 12345
db_connection = None  # Bug: forgot to connect!

# Drop in the debugging bridge
bridge = DebugBridge(namespace=globals())
bridge.start()

# ... your app continues running ...
```

---

### Node.js / JavaScript

Save as `debug_bridge.js` in your project:

```javascript
const net = require('net');

class DebugBridge {
    constructor(namespace, port = 7333) {
        this.namespace = namespace;
        this.port = port;
        this.server = null;
        this.running = false;
    }

    start() {
        this.running = true;

        this.server = net.createServer((socket) => {
            this._handleClient(socket);
        });

        this.server.listen(this.port, '127.0.0.1', () => {
            console.log(`[DebugBridge] Listening on port ${this.port}...`);
        });
    }

    _handleClient(socket) {
        let buffer = '';

        socket.on('data', (chunk) => {
            buffer += chunk.toString();

            const lines = buffer.split('\n');
            buffer = lines.pop(); // Keep incomplete line

            for (const line of lines) {
                if (!line.trim()) continue;

                try {
                    const request = JSON.parse(line);
                    const code = request.code || '';

                    let result = null;
                    let error = null;
                    let stdout = '';

                    // Simple stdout capture (Node.js)
                    const captured = [];
                    const nsConsole = {
                        ...this.namespace.console,
                        log: (...args) => {
                            captured.push(args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
                        }
                    };

                    const execNamespace = { ...this.namespace, console: nsConsole };

                    try {
                        try {
                            const fn = new Function(...Object.keys(execNamespace), `
                                with (this) {
                                    return (${code});
                                }
                            `);
                            result = fn(...Object.values(execNamespace));
                        } catch (syntaxErr) {
                            const fn = new Function(...Object.keys(execNamespace), `
                                with (this) {
                                    ${code};
                                }
                            `);
                            fn(...Object.values(execNamespace));
                        }
                    } catch (e) {
                        error = String(e);
                    }

                    stdout = captured.join('\n');

                    const response = {
                        id: request.id,
                        result: result !== undefined && result !== null ? String(result) : null,
                        stdout: stdout,
                        error: error
                    };

                    socket.write(JSON.stringify(response) + '\n');

                } catch (e) {
                    console.log(`[DebugBridge] Client error: ${e.message}`);
                }
            }
        });
    }

    stop() {
        this.running = false;
        if (this.server) {
            this.server.close();
        }
    }
}
```

**Usage example:**

```javascript
// Your app's variables
const user_id = 12345;
let db_connection = null; // Bug: forgot to connect!

// Drop in the debugging bridge
const bridge = new DebugBridge({
    ...global,
    user_id,
    db_connection,
    console
});
bridge.start();

// ... your app continues running ...
```

---

### C#

Save as `debug_bridge.cs` in your project. Requires .NET 4.7.2+ or .NET Core 3.1+ for the Roslyn code provider.

```csharp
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
```

**Usage example:**

```csharp
// Your app's variables
var user_id = 12345;
object db_connection = null; // Bug: forgot to connect!

// Build the namespace dictionary
var ns = new Dictionary<string, object>
{
    { "user_id", user_id },
    { "db_connection", db_connection }
};

// Drop in the debugging bridge
var bridge = new DebugBridge(ns);
bridge.Start();

// ... your app continues running ...
```

---

### C++

Save as `debug_bridge.cpp` in your project. **Requires linking against Python 3.x** — this is the standard approach for dynamic code evaluation in C++.

```cpp
/*
 * C++ Debug Bridge
 * 
 * C++ does not have a native eval, so this implementation embeds the Python
 * interpreter to provide dynamic code execution. This is the standard approach
 * for adding scripting/eval capabilities to C++ applications.
 * 
 * Requires: Python 3.x development headers and linking against libpython.
 * Example compile command (Linux):
 *   g++ -o debug_bridge debug_bridge.cpp -I/usr/include/python3.x -lpython3.x
 */

#include <iostream>
#include <string>
#include <map>
#include <thread>
#include <vector>
#include <sstream>
#include <fstream>
#include <mutex>
#include <atomic>
#include <sys/socket.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#include <unistd.h>
#include <Python.h>

// Simple JSON parsing/creation helper (minimal, just for this use case)
// In a real app, use nlohmann/json or RapidJSON.
class JsonHelper {
public:
    static std::string parseString(const std::string& json, const std::string& key) {
        std::string searchKey = "\"" + key + "\"";
        size_t pos = json.find(searchKey);
        if (pos == std::string::npos) return "";
        pos = json.find(":", pos + searchKey.length());
        if (pos == std::string::npos) return "";
        pos = json.find("\"", pos + 1);
        if (pos == std::string::npos) return "";
        size_t endPos = json.find("\"", pos + 1);
        if (endPos == std::string::npos) return "";
        return json.substr(pos + 1, endPos - pos - 1);
    }

    static std::string createResponse(int id, const std::string& result, const std::string& stdoutStr, const std::string& error) {
        std::string res = "{";
        if (id > 0) res += "\"id\": " + std::to_string(id) + ", ";
        res += "\"result\": ";
        if (result.empty()) res += "null";
        else res += "\"" + result + "\"";
        res += ", \"stdout\": \"" + stdoutStr + "\"";
        res += ", \"error\": ";
        if (error.empty()) res += "null";
        else res += "\"" + error + "\"";
        res += "}";
        return res;
    }
};

class DebugBridge {
private:
    std::map<std::string, std::string> _namespace;
    int _port;
    std::atomic<bool> _running;
    int _serverSocket;
    std::mutex _pythonMutex;

public:
    DebugBridge(const std::map<std::string, std::string>& ns, int port = 7333) 
        : _namespace(ns), _port(port), _running(false), _serverSocket(-1) {}

    ~DebugBridge() {
        stop();
    }

    void start() {
        _running = true;
        _serverSocket = socket(AF_INET, SOCK_STREAM, 0);
        if (_serverSocket < 0) {
            std::cerr << "[DebugBridge] Failed to create socket" << std::endl;
            _running = false;
            return;
        }

        int opt = 1;
        setsockopt(_serverSocket, SOL_SOCKET, SO_REUSEADDR, &opt, sizeof(opt));

        struct sockaddr_in addr;
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = inet_addr("127.0.0.1");
        addr.sin_port = htons(_port);

        if (bind(_serverSocket, (struct sockaddr*)&addr, sizeof(addr)) < 0) {
            std::cerr << "[DebugBridge] Failed to bind to port " << _port << std::endl;
            _running = false;
            return;
        }

        if (listen(_serverSocket, 5) < 0) {
            std::cerr << "[DebugBridge] Failed to listen" << std::endl;
            _running = false;
            return;
        }

        std::cout << "[DebugBridge] Listening on port " << _port << "..." << std::endl;

        // Initialize Python interpreter
        Py_Initialize();
        if (!Py_IsInitialized()) {
            std::cerr << "[DebugBridge] Failed to initialize Python interpreter" << std::endl;
            _running = false;
            return;
        }

        // Inject namespace into Python's global scope
        std::string pyInitCode = "import sys\nsys.stdout = open('/dev/null', 'w')\n"; // Disable default stdout
        for (const auto& [key, value] : _namespace) {
            pyInitCode += key + " = " + value + "\n";
        }

        // Parse and run initialization
        PyRun_SimpleString(pyInitCode.c_str());

        // Accept connections
        while (_running) {
            struct sockaddr_in clientAddr;
            socklen_t clientLen = sizeof(clientAddr);
            int clientSocket = accept(_serverSocket, (struct sockaddr*)&clientAddr, &clientLen);
            if (clientSocket < 0) {
                if (_running) continue;
                break;
            }
            std::thread t(&DebugBridge::handleClient, this, clientSocket);
            t.detach();
        }

        Py_Finalize();
    }

private:
    void handleClient(int clientSocket) {
        char buffer[4096] = {0};
        ssize_t bytesRead = recv(clientSocket, buffer, sizeof(buffer) - 1, 0);
        if (bytesRead <= 0) {
            close(clientSocket);
            return;
        }
        buffer[bytesRead] = '\0';

        std::string request(buffer);
        std::string code = JsonHelper::parseString(request, "code");
        int id = 0;
        std::string idStr = JsonHelper::parseString(request, "id");
        if (!idStr.empty()) id = std::stoi(idStr);

        std::string result = "";
        std::string error = "";
        std::string stdoutStr = "";

        {
            std::lock_guard<std::mutex> lock(_pythonMutex);

            // Redirect Python stdout to a StringIO object
            std::string pyCode = 
                "import io\n"
                "from contextlib import redirect_stdout\n"
                "buf = io.StringIO()\n"
                "with redirect_stdout(buf):\n"
                "    try:\n"
                "        result = eval('" + code + "')\n"
                "    except SyntaxError:\n"
                "        exec('" + code + "')\n"
                "        result = None\n"
                "    except Exception as e:\n"
                "        result = None\n"
                "        error = str(e)\n"
                "    else:\n"
                "        error = None\n"
                "    stdout = buf.getvalue()\n";

            // Execute the Python code
            PyRun_SimpleString(pyCode.c_str());

            // Retrieve values from Python
            PyObject* resultPy = PyEval_GetAttrString(PyEval_GetBuiltins(), "result");
            PyObject* errorPy = PyEval_GetAttrString(PyEval_GetBuiltins(), "error");
            PyObject* stdoutPy = PyEval_GetAttrString(PyEval_GetBuiltins(), "stdout");

            if (resultPy && !PyLong_Check(resultPy) && !PyFloat_Check(resultPy) && !PyBool_Check(resultPy)) {
                PyObject* strResult = PyObject_Str(resultPy);
                if (strResult) {
                    result = PyUnicode_AsUTF8(strResult);
                    Py_DECREF(strResult);
                }
            } else if (resultPy) {
                result = PyObject_Str(resultPy);
            }

            if (errorPy && !PyLong_Check(errorPy) && !PyFloat_Check(errorPy) && !PyBool_Check(errorPy)) {
                PyObject* strError = PyObject_Str(errorPy);
                if (strError) {
                    error = PyUnicode_AsUTF8(strError);
                    Py_DECREF(strError);
                }
            }

            if (stdoutPy && !PyLong_Check(stdoutPy) && !PyFloat_Check(stdoutPy) && !PyBool_Check(stdoutPy)) {
                PyObject* strStdout = PyObject_Str(stdoutPy);
                if (strStdout) {
                    stdoutStr = PyUnicode_AsUTF8(strStdout);
                    Py_DECREF(strStdout);
                }
            }
        }

        std::string response = JsonHelper::createResponse(id, result, stdoutStr, error);
        send(clientSocket, response.c_str(), response.length(), 0);
        close(clientSocket);
    }

    void stop() {
        _running = false;
        if (_serverSocket >= 0) {
            close(_serverSocket);
            _serverSocket = -1;
        }
    }
};

// Example usage:
int main() {
    // Define a namespace (key-value pairs of C++ variables)
    std::map<std::string, std::string> ns;
    ns["user_id"] = "12345";
    ns["username"] = "\"alice\"";
    ns["is_admin"] = "True";

    // Initialize and start the debug bridge
    DebugBridge bridge(ns, 7333);
    bridge.start();

    // Keep the main thread alive
    while(true) {
        std::this_thread::sleep_for(std::chrono::seconds(1));
    }
    return 0;
}
```

**Compile and run:**

```bash
g++ -o debug_bridge debug_bridge.cpp -I/usr/include/python3.10 -lpython3.10
./debug_bridge
```

**Usage example:**

```cpp
// Define your namespace (C++ variables as Python-compatible strings)
std::map<std::string, std::string> ns;
ns["user_id"] = "12345";
ns["username"] = "\"alice\"";
ns["is_admin"] = "True";

// Initialize and start the debug bridge
DebugBridge bridge(ns, 7333);
bridge.start();

// ... your app continues running ...
```

---

## Asking Questions from Song

Once your app is running with the Debug Bridge, you can use Song to peek inside:

**"What is the value of `user_id`?"**

```
bridge_execute(
    tool_id: "debug_bridge",
    code: "user_id"
)
```

**"Is `db_connection` null?"**

```
bridge_execute(
    tool_id: "debug_bridge",
    code: "db_connection"
)
```

**"Print the type of `user_id`"** *(Python)*

```
bridge_execute(
    tool_id: "debug_bridge",
    code: "print(type(user_id))"
)
```

**"What is the length of `username`?"** *(C#)*

```
bridge_execute(
    tool_id: "debug_bridge",
    code: "username.Length"
)
```

**"Is `user_id` greater than 10000?"** *(JavaScript)*

```
bridge_execute(
    tool_id: "debug_bridge",
    code: "user_id > 10000"
)
```

---

## Example: Debugging a Bug

You have a Python web app that's crashing with "NameError: name 'db_connection' is not defined." You don't know why.

1. **Drop in the bridge** at the top of your app:
```python
bridge = DebugBridge(namespace=globals())
bridge.start()
```

2. **Start your app** and wait for it to crash.

3. **Ask Song:** "What's the value of `db_connection`?"

4. **Song executes inside your app:**

```python
db_connection  # Returns: None
```

5. **Aha!** The variable exists, but it's `None`. The database never connected. Now you know exactly what to fix.

---

## Why This Matters

The traditional debugging process is like trying to fix a car engine while it's running, blindfolded, just by listening to the noise. You poke it with inputs, watch the outputs, and try to deduce what's happening inside based on logs or stack traces.

The Debug Bridge lifts the hood. Because the bridge gives you access to the *live execution namespace*, you can ask anything about the state of your running program and get an immediate answer.

It turns debugging from a painstaking process of elimination into a simple conversation. You just tell the AI what you want to know, and it reaches inside the program to find the answer.

It really is child's play when you have that kind of direct access to the truth.

---

## Architecture Summary

| Language | Execution Engine | Dependencies | Thread Safety |
|----------|-----------------|--------------|---------------|
| Python | `eval()`/`exec()` | None (stdlib only) | Yes (threaded) |
| JavaScript | `new Function()` | None (stdlib only) | Yes (event loop) |
| C# | Roslyn `CSharpCodeProvider` | .NET Framework | Yes (threaded) |
| C++ | Embedded Python interpreter | Python 3.x | Yes (mutex-protected) |

---

*Song Debugging Bridge — A lightweight, drop-in module for X-ray vision into your code*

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

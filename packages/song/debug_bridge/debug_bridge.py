"""
Song Debugging Bridge - Python
A lightweight, drop-in module that opens a fixed port on your application,
allowing an external AI (like Song) to execute code inside the app's live namespace.
"""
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

# --- Usage Example ---
if __name__ == "__main__":
    # Imagine this is your app's main loop
    user_id = 12345
    db_connection = None # Bug: forgot to connect!

    # Drop in the debugging bridge
    # We pass 'globals()' to give the bridge access to our variables
    bridge = DebugBridge(namespace=globals())
    bridge.start()

    # ... your app continues running ...
    try:
        while True:
            pass # Keep the main thread alive
    except KeyboardInterrupt:
        bridge.stop()

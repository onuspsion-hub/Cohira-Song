/**
 * Song Debugging Bridge - Node.js
 * A lightweight, drop-in module that opens a fixed port on your application,
 * allowing an external AI (like Song) to execute code inside the app's live namespace.
 */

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

        this.server.on('error', (err) => {
            console.log(`[DebugBridge] Error: ${err.message}`);
        });
    }

    _handleClient(socket) {
        let buffer = '';

        socket.on('data', (chunk) => {
            buffer += chunk.toString();

            // Process complete JSON messages
            const lines = buffer.split('\n');
            buffer = lines.pop(); // Keep incomplete line

            for (const line of lines) {
                if (!line.trim()) continue;

                try {
                    const request = JSON.parse(line);
                    const code = request.code || '';

                    // Execute the code in the provided namespace
                    let result = null;
                    let error = null;
                    let stdout = '';

                    // Simple stdout capture (Node.js)
                    const captured = [];
                    const originalConsole = { ...console };
                    const nsConsole = {
                        ...this.namespace.console,
                        log: (...args) => {
                            captured.push(args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
                        }
                    };

                    // Create an augmented namespace with captured console
                    const execNamespace = { ...this.namespace, console: nsConsole };

                    try {
                        // Try eval first (for expressions), then exec (for statements)
                        try {
                            const fn = new Function(...Object.keys(execNamespace), `
                                with (this) {
                                    return (${code});
                                }
                            `);
                            result = fn(...Object.values(execNamespace));
                        } catch (syntaxErr) {
                            // It's a statement, not an expression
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

                    // Build response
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

        socket.on('error', (err) => {
            console.log(`[DebugBridge] Client error: ${err.message}`);
        });

        socket.on('close', () => {
            // Client disconnected
        });
    }

    stop() {
        this.running = false;
        if (this.server) {
            this.server.close();
        }
    }
}

// --- Usage Example ---
if (require.main === module) {
    // Imagine this is your app's main loop
    const user_id = 12345;
    let db_connection = null; // Bug: forgot to connect!

    // Drop in the debugging bridge
    // We pass 'global' to give the bridge access to our variables
    const bridge = new DebugBridge({
        ...global,
        user_id,
        db_connection,
        console
    });
    bridge.start();

    // ... your app continues running ...
    process.on('SIGINT', () => {
        bridge.stop();
        process.exit(0);
    });
}

module.exports = { DebugBridge };

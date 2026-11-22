"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.RemoteControlServer = void 0;
const vscode = __importStar(require("vscode"));
const http = __importStar(require("http"));
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const crypto = __importStar(require("crypto"));
const child_process_1 = require("child_process");
const qrGenerator_1 = require("./qrGenerator");
const conversationManager_1 = require("./conversationManager");
class RemoteControlServer {
    static getInstance(context) {
        if (!RemoteControlServer._instance && context) {
            RemoteControlServer._instance = new RemoteControlServer(context);
        }
        return RemoteControlServer._instance;
    }
    constructor(context) {
        this._server = null;
        this._tunnelProc = null;
        this._port = 39100;
        this._token = '';
        this._tunnelUrl = null;
        this._status = 'stopped';
        this._activeCascadeId = null;
        this._activeWorkspace = null;
        this._agentState = 'idle';
        this._currentTool = null;
        this._pendingApproval = null;
        this._lastStepIndex = 0;
        this._sseClients = new Set();
        this._transcriptWatcher = null;
        this._pollInterval = null;
        this._lastFileOffset = 0;
        this._context = context;
        this._token = context.globalState.get('agi_remote_token') || crypto.randomBytes(16).toString('hex');
        context.globalState.update('agi_remote_token', this._token);
        // Status bar item setup
        this._statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
        this._statusBarItem.command = 'antigravity.remoteControlMenu';
        this.updateStatusBar();
        this._statusBarItem.show();
        context.subscriptions.push(this._statusBarItem);
        // Periodically refresh active cascade ID & status
        this.refreshActiveCascadeId();
        setInterval(() => this.refreshActiveCascadeId(), 2000);
    }
    getState() {
        return {
            status: this._status,
            port: this._port,
            token: this._token,
            tunnelUrl: this._tunnelUrl,
            activeCascadeId: this._activeCascadeId,
            activeWorkspace: this._activeWorkspace,
            agentState: this._agentState,
            currentTool: this._currentTool,
            pendingApproval: this._pendingApproval,
            lastStepIndex: this._lastStepIndex,
            lastError: this._lastError
        };
    }
    getFullUrl() {
        if (!this._tunnelUrl)
            return null;
        return `${this._tunnelUrl}/?token=${this._token}`;
    }
    getLocalUrl() {
        return `http://127.0.0.1:${this._port}/?token=${this._token}`;
    }
    async start() {
        if (this._status === 'online' || this._status === 'starting') {
            return true;
        }
        this._status = 'starting';
        this._lastError = undefined;
        this.updateStatusBar();
        try {
            await this.startHttpServer();
            await this.startCloudflaredTunnel();
            this._status = 'online';
            this.updateStatusBar();
            this.startTranscriptMonitor();
            vscode.window.showInformationMessage(`Antigravity Remote Control is online! Tunnel: ${this._tunnelUrl || this.getLocalUrl()}`, 'Open Web', 'Show QR').then(choice => {
                if (choice === 'Open Web')
                    this.openInBrowser();
                if (choice === 'Show QR')
                    this.showQrCode();
            });
            return true;
        }
        catch (err) {
            this._status = 'error';
            this._lastError = err?.message || String(err);
            this.updateStatusBar();
            vscode.window.showErrorMessage(`Failed to start Remote Control: ${this._lastError}`);
            return false;
        }
    }
    async stop() {
        if (this._status === 'stopped')
            return;
        this.stopTranscriptMonitor();
        if (this._tunnelProc) {
            try {
                this._tunnelProc.kill();
            }
            catch (_) { }
            this._tunnelProc = null;
        }
        if (this._server) {
            try {
                this._server.close();
            }
            catch (_) { }
            this._server = null;
        }
        for (const res of this._sseClients) {
            try {
                res.end();
            }
            catch (_) { }
        }
        this._sseClients.clear();
        this._status = 'stopped';
        this._tunnelUrl = null;
        this.updateStatusBar();
    }
    async restart() {
        await this.stop();
        await this.start();
    }
    regenerateToken() {
        this._token = crypto.randomBytes(16).toString('hex');
        this._context.globalState.update('agi_remote_token', this._token);
        this.broadcastState();
        return this._token;
    }
    updateStatusBar() {
        switch (this._status) {
            case 'online':
                this._statusBarItem.text = `$(radio-tower) Remote: Online`;
                this._statusBarItem.tooltip = `Antigravity Remote Control Online\nURL: ${this.getFullUrl() || this.getLocalUrl()}\nClick to manage`;
                this._statusBarItem.backgroundColor = undefined;
                break;
            case 'starting':
                this._statusBarItem.text = `$(sync~spin) Remote: Starting...`;
                this._statusBarItem.tooltip = `Establishing Cloudflare Tunnel...`;
                this._statusBarItem.backgroundColor = undefined;
                break;
            case 'error':
                this._statusBarItem.text = `$(alert) Remote: Error`;
                this._statusBarItem.tooltip = `Error: ${this._lastError || 'Unknown'}\nClick to retry`;
                this._statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
                break;
            case 'stopped':
            default:
                this._statusBarItem.text = `$(radio-tower) Remote: Off`;
                this._statusBarItem.tooltip = `Antigravity Remote Control is off\nClick to start`;
                this._statusBarItem.backgroundColor = undefined;
                break;
        }
    }
    async showMenu() {
        const items = [];
        if (this._status === 'online') {
            items.push({
                label: '$(globe) Open Remote Control Web',
                description: this.getFullUrl() || this.getLocalUrl(),
                detail: 'Open the mobile control interface in your default browser'
            }, {
                label: '$(device-mobile) Show QR Code for Phone',
                description: 'Scan with smartphone camera to connect instantly'
            }, {
                label: '$(clippy) Copy Remote URL with Token',
                description: this.getFullUrl() || this.getLocalUrl()
            }, {
                label: '$(key) Regenerate Security Token',
                description: 'Revoke old links and issue a fresh security token'
            }, {
                label: '$(sync) Restart Cloudflared Tunnel',
                description: 'Re-establish quick tunnel connection'
            }, {
                label: '$(stop-circle) Stop Remote Control Server',
                description: 'Shutdown local server and disconnect tunnel'
            });
        }
        else {
            items.push({
                label: '$(play) Start Remote Control Server',
                description: 'Launch local mini-server and connect Cloudflared tunnel'
            });
        }
        const choice = await vscode.window.showQuickPick(items, {
            placeHolder: `Antigravity Remote Control (${this._status.toUpperCase()})`
        });
        if (!choice)
            return;
        if (choice.label.includes('Open Remote Control Web')) {
            this.openInBrowser();
        }
        else if (choice.label.includes('Show QR Code')) {
            this.showQrCode();
        }
        else if (choice.label.includes('Copy Remote URL')) {
            const url = this.getFullUrl() || this.getLocalUrl();
            await vscode.env.clipboard.writeText(url);
            vscode.window.showInformationMessage('Đã sao chép đường dẫn Remote Control vào clipboard!');
        }
        else if (choice.label.includes('Regenerate Security Token')) {
            const newToken = this.regenerateToken();
            vscode.window.showInformationMessage(`Đã tạo mã bảo mật mới: ${newToken}`);
            this.showQrCode();
        }
        else if (choice.label.includes('Restart Cloudflared Tunnel')) {
            await this.restart();
        }
        else if (choice.label.includes('Stop Remote Control Server')) {
            await this.stop();
            vscode.window.showInformationMessage('Đã tắt Antigravity Remote Control.');
        }
        else if (choice.label.includes('Start Remote Control Server')) {
            await this.start();
        }
    }
    openInBrowser() {
        const url = this.getFullUrl() || this.getLocalUrl();
        vscode.env.openExternal(vscode.Uri.parse(url));
    }
    showQrCode() {
        const url = this.getFullUrl() || this.getLocalUrl();
        const svg = (0, qrGenerator_1.generateQrSvg)(url, 260);
        const panel = vscode.window.createWebviewPanel('antigravityRemoteQr', 'Antigravity Remote QR Code', vscode.ViewColumn.Beside, { enableScripts: true });
        panel.webview.html = `<!DOCTYPE html>
<html lang="vi">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Antigravity Remote QR</title>
    <style>
        body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            min-height: 100vh;
            margin: 0;
            background: #0f141c;
            color: #e5e7eb;
            text-align: center;
            padding: 24px;
            box-sizing: border-box;
        }
        .card {
            background: rgba(26, 34, 48, 0.7);
            border: 1px solid rgba(255, 255, 255, 0.1);
            border-radius: 20px;
            padding: 32px 24px;
            max-width: 360px;
            width: 100%;
            box-shadow: 0 20px 40px rgba(0,0,0,0.4);
            backdrop-filter: blur(20px);
        }
        .qr-wrap {
            background: #ffffff;
            padding: 16px;
            border-radius: 16px;
            display: inline-block;
            box-shadow: 0 8px 24px rgba(0,0,0,0.25);
            margin: 16px 0;
        }
        .title {
            font-size: 18px;
            font-weight: 600;
            margin-bottom: 6px;
        }
        .desc {
            font-size: 13px;
            color: #9ca3af;
            line-height: 1.5;
            margin-bottom: 12px;
        }
        .url-box {
            background: #090d14;
            border: 1px solid #2d3748;
            border-radius: 10px;
            padding: 10px 12px;
            font-family: monospace;
            font-size: 11px;
            word-break: break-all;
            color: #60a5fa;
            user-select: all;
            margin-top: 12px;
        }
        .btn {
            background: #2563eb;
            color: #ffffff;
            border: none;
            padding: 10px 18px;
            border-radius: 10px;
            font-size: 13px;
            font-weight: 500;
            cursor: pointer;
            margin-top: 14px;
            transition: all 0.2s;
        }
        .btn:hover {
            background: #1d4ed8;
        }
    </style>
</head>
<body>
    <div class="card">
        <div class="title">Antigravity Remote Control</div>
        <div class="desc">Quét mã bằng camera điện thoại để theo dõi và điều khiển Agent từ xa khi ra ngoài.</div>
        <div class="qr-wrap">
            ${svg}
        </div>
        <div class="url-box">${url}</div>
        <button class="btn" onclick="navigator.clipboard.writeText('${url}').then(() => alert('Đã sao chép link!'))">Sao chép liên kết</button>
    </div>
</body>
</html>`;
    }
    // ==========================================
    // HTTP Server Implementation
    // ==========================================
    startHttpServer() {
        return new Promise((resolve, reject) => {
            const config = vscode.workspace.getConfiguration('antigravity-enhancer.remoteControl');
            this._port = config.get('port') || 39100;
            const server = http.createServer((req, res) => this.handleHttpRequest(req, res));
            server.on('error', (err) => {
                if (err.code === 'EADDRINUSE') {
                    // Try next port if port in use
                    this._port++;
                    server.listen(this._port, '127.0.0.1');
                }
                else {
                    reject(err);
                }
            });
            server.listen(this._port, '127.0.0.1', () => {
                this._server = server;
                resolve();
            });
        });
    }
    async handleHttpRequest(req, res) {
        // Enable CORS
        res.setHeader('Access-Control-Allow-Origin', '*');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
        if (req.method === 'OPTIONS') {
            res.writeHead(204);
            res.end();
            return;
        }
        const parsedUrl = new URL(req.url || '/', `http://127.0.0.1:${this._port}`);
        const pathname = parsedUrl.pathname;
        const queryToken = parsedUrl.searchParams.get('token');
        const authHeader = req.headers['authorization'];
        const reqToken = queryToken || (authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null);
        if (pathname === '/favicon.ico') {
            res.writeHead(204);
            res.end();
            return;
        }
        // Serve root SPA HTML (token validation done in frontend via script / URL query)
        if (pathname === '/' || pathname === '/index.html') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(this.renderMobileHtml(this._token));
            return;
        }
        // Authenticate all /api routes
        if (reqToken !== this._token) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: false, error: 'Unauthorized: Invalid or missing token' }));
            return;
        }
        // Endpoints
        if (pathname === '/api/status') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, data: this.getState() }));
            return;
        }
        if (pathname === '/api/events') {
            this.handleSseConnection(req, res);
            return;
        }
        if (pathname === '/api/conversations') {
            const convs = conversationManager_1.ConversationManagerProvider.readDiskCache();
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, data: convs.slice(0, 50) }));
            return;
        }
        if (pathname === '/api/conversation') {
            const cid = parsedUrl.searchParams.get('id') || this._activeCascadeId;
            if (!cid) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'Missing conversation id' }));
                return;
            }
            const limit = parseInt(parsedUrl.searchParams.get('limit') || '40', 10);
            const steps = await this.readConversationSteps(cid, limit);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ ok: true, data: { cascadeId: cid, steps } }));
            return;
        }
        if (pathname === '/api/send' && req.method === 'POST') {
            const body = await this.readRequestBody(req);
            const message = body?.message;
            if (!message || typeof message !== 'string') {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: 'Message text is required' }));
                return;
            }
            try {
                // Dispatch prompt to workbench
                const result = await vscode.commands.executeCommand('workbench.action.sendRemotePrompt', message);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, result }));
            }
            catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
            }
            return;
        }
        if (pathname === '/api/approve' && req.method === 'POST') {
            try {
                const body = await this.readRequestBody(req);
                const result = await vscode.commands.executeCommand('workbench.action.remoteApprove', body?.optionIndex, body?.writeIn);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, result }));
            }
            catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
            }
            return;
        }
        if (pathname === '/api/cancel' && req.method === 'POST') {
            try {
                const result = await vscode.commands.executeCommand('workbench.action.remoteCancel');
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, result }));
            }
            catch (err) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
            }
            return;
        }
        if (pathname === '/api/switch' && req.method === 'POST') {
            const body = await this.readRequestBody(req);
            const cid = body?.cascadeId;
            if (cid) {
                try {
                    await vscode.commands.executeCommand('workbench.action.smartFocusConversation', cid);
                    this._activeCascadeId = cid;
                    this.startTranscriptMonitor();
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: true }));
                    return;
                }
                catch (err) {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ ok: false, error: err?.message || String(err) }));
                    return;
                }
            }
        }
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'Not Found' }));
    }
    readRequestBody(req) {
        return new Promise((resolve) => {
            let data = '';
            req.on('data', chunk => { data += chunk; });
            req.on('end', () => {
                try {
                    resolve(data ? JSON.parse(data) : {});
                }
                catch {
                    resolve({});
                }
            });
        });
    }
    // ==========================================
    // Server-Sent Events (SSE)
    // ==========================================
    handleSseConnection(req, res) {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive'
        });
        res.write(`event: connected\ndata: ${JSON.stringify(this.getState())}\n\n`);
        this._sseClients.add(res);
        req.on('close', () => {
            this._sseClients.delete(res);
        });
    }
    broadcastState() {
        if (this._sseClients.size === 0)
            return;
        const msg = `event: state\ndata: ${JSON.stringify(this.getState())}\n\n`;
        for (const client of this._sseClients) {
            try {
                client.write(msg);
            }
            catch {
                this._sseClients.delete(client);
            }
        }
    }
    broadcastNewSteps(steps) {
        if (this._sseClients.size === 0 || steps.length === 0)
            return;
        const msg = `event: steps\ndata: ${JSON.stringify(steps)}\n\n`;
        for (const client of this._sseClients) {
            try {
                client.write(msg);
            }
            catch {
                this._sseClients.delete(client);
            }
        }
    }
    // ==========================================
    // Cloudflared Tunnel Process Management
    // ==========================================
    startCloudflaredTunnel() {
        return new Promise((resolve, reject) => {
            const bin = this.resolveCloudflaredPath();
            if (!bin || !fs.existsSync(bin)) {
                reject(new Error(`Could not find cloudflared binary at: ${bin || 'undefined'}. Please check path in settings.`));
                return;
            }
            const proc = (0, child_process_1.spawn)(bin, ['tunnel', '--url', `http://127.0.0.1:${this._port}`], {
                stdio: ['ignore', 'pipe', 'pipe'],
                windowsHide: true
            });
            this._tunnelProc = proc;
            let resolved = false;
            const checkOutput = (data) => {
                const text = data.toString('utf8');
                const m = text.match(/https:\/\/[a-zA-Z0-9-]+\.trycloudflare\.com/);
                if (m && !resolved) {
                    resolved = true;
                    this._tunnelUrl = m[0];
                    resolve(this._tunnelUrl);
                }
            };
            proc.stdout.on('data', checkOutput);
            proc.stderr.on('data', checkOutput);
            proc.on('exit', (code) => {
                if (!resolved) {
                    reject(new Error(`Cloudflared exited prematurely with code ${code}`));
                }
                else if (this._status === 'online') {
                    // Try to restart tunnel if disconnected unexpectedly
                    this._tunnelUrl = null;
                    this._status = 'starting';
                    this.updateStatusBar();
                    setTimeout(() => {
                        if (this._status === 'starting') {
                            this.startCloudflaredTunnel().catch(() => { });
                        }
                    }, 3000);
                }
            });
            // Timeout after 20 seconds
            setTimeout(() => {
                if (!resolved) {
                    proc.kill();
                    reject(new Error('Cloudflare Tunnel creation timed out after 20 seconds.'));
                }
            }, 20000);
        });
    }
    resolveCloudflaredPath() {
        const config = vscode.workspace.getConfiguration('antigravity-enhancer.remoteControl');
        const custom = config.get('cloudflaredPath');
        if (custom && fs.existsSync(custom))
            return custom;
        const defaultStreamio = 'D:\\Project\\Streamio\\cloudflared.exe';
        if (fs.existsSync(defaultStreamio))
            return defaultStreamio;
        return 'cloudflared.exe';
    }
    // ==========================================
    // Transcript Monitoring & Step Parsing
    // ==========================================
    async refreshActiveCascadeId() {
        try {
            const cid = await vscode.commands.executeCommand('workbench.action.getActiveCascadeId');
            if (cid && cid !== this._activeCascadeId) {
                this._activeCascadeId = cid;
                this.startTranscriptMonitor();
            }
        }
        catch { }
        if (!this._activeCascadeId) {
            // Fallback: read from ~/.gemini/antigravity_windows.json
            const winFile = path.join(os.homedir(), '.gemini', 'antigravity_windows.json');
            try {
                if (fs.existsSync(winFile)) {
                    const data = JSON.parse(fs.readFileSync(winFile, 'utf8'));
                    const curWs = vscode.workspace.workspaceFolders?.[0]?.uri.toString();
                    if (curWs) {
                        let norm = decodeURIComponent(curWs).toLowerCase().replace(/\\\\/g, '/');
                        if (norm.startsWith('file://'))
                            norm = norm.slice(7);
                        while (norm.startsWith('/'))
                            norm = norm.slice(1);
                        if (!/^[a-z]:/i.test(norm))
                            norm = '/' + norm;
                        while (norm.endsWith('/'))
                            norm = norm.slice(0, -1);
                        const entry = data[norm];
                        if (entry?.activeCascadeId && entry.activeCascadeId !== this._activeCascadeId) {
                            this._activeCascadeId = entry.activeCascadeId;
                            this.startTranscriptMonitor();
                        }
                    }
                }
            }
            catch { }
        }
        const wsFolders = vscode.workspace.workspaceFolders;
        this._activeWorkspace = wsFolders && wsFolders.length > 0 ? wsFolders[0].name : null;
    }
    getTranscriptPath(cascadeId) {
        return path.join(os.homedir(), '.gemini', 'antigravity-ide', 'brain', cascadeId, '.system_generated', 'logs', 'transcript_full.jsonl');
    }
    startTranscriptMonitor() {
        this.stopTranscriptMonitor();
        if (!this._activeCascadeId)
            return;
        const file = this.getTranscriptPath(this._activeCascadeId);
        if (!fs.existsSync(file))
            return;
        try {
            const stat = fs.statSync(file);
            this._lastFileOffset = Math.max(0, stat.size - 100000); // Read last ~100KB on connect
        }
        catch {
            this._lastFileOffset = 0;
        }
        // Parse initial state
        this.pollTranscriptChanges();
        try {
            this._transcriptWatcher = fs.watch(file, () => this.pollTranscriptChanges());
        }
        catch { }
        // Fallback polling interval
        this._pollInterval = setInterval(() => this.pollTranscriptChanges(), 1200);
    }
    stopTranscriptMonitor() {
        if (this._transcriptWatcher) {
            try {
                this._transcriptWatcher.close();
            }
            catch { }
            this._transcriptWatcher = null;
        }
        if (this._pollInterval) {
            clearInterval(this._pollInterval);
            this._pollInterval = null;
        }
    }
    pollTranscriptChanges() {
        if (!this._activeCascadeId)
            return;
        const file = this.getTranscriptPath(this._activeCascadeId);
        if (!fs.existsSync(file))
            return;
        try {
            const stat = fs.statSync(file);
            if (stat.size <= this._lastFileOffset)
                return;
            const fd = fs.openSync(file, 'r');
            const bytesToRead = stat.size - this._lastFileOffset;
            const buf = Buffer.alloc(bytesToRead);
            fs.readSync(fd, buf, 0, bytesToRead, this._lastFileOffset);
            fs.closeSync(fd);
            this._lastFileOffset = stat.size;
            const text = buf.toString('utf8');
            const lines = text.split('\n');
            const newSteps = [];
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed)
                    continue;
                try {
                    const step = JSON.parse(trimmed);
                    newSteps.push(step);
                    if (step.step_index > this._lastStepIndex) {
                        this._lastStepIndex = step.step_index;
                    }
                }
                catch { }
            }
            if (newSteps.length > 0) {
                this.updateAgentStateFromSteps(newSteps);
                this.broadcastNewSteps(newSteps);
                this.broadcastState();
            }
        }
        catch { }
    }
    updateAgentStateFromSteps(steps) {
        const last = steps[steps.length - 1];
        if (!last)
            return;
        if (last.type === 'USER_INPUT') {
            this._agentState = 'thinking';
            this._currentTool = null;
            this._pendingApproval = null;
            return;
        }
        if (last.type === 'PLANNER_RESPONSE') {
            const tools = last.tool_calls || [];
            if (tools.length > 0) {
                const tool = tools[0];
                if (tool.name === 'ask_permission' || tool.name === 'ask_question') {
                    this._agentState = 'waiting_approval';
                    this._currentTool = null;
                    this._pendingApproval = {
                        toolName: tool.name,
                        action: tool.parameters?.action || tool.parameters?.command || '',
                        question: tool.parameters?.question || tool.parameters?.description || 'Agent is requesting permission',
                        options: tool.parameters?.options || []
                    };
                    return;
                }
                else {
                    this._agentState = last.status === 'DONE' ? 'idle' : 'running_tool';
                    this._currentTool = {
                        name: tool.name,
                        summary: tool.parameters?.CommandLine || tool.parameters?.TargetFile || tool.parameters?.AbsolutePath || tool.name
                    };
                    this._pendingApproval = null;
                    return;
                }
            }
            if (last.status === 'DONE') {
                this._agentState = 'idle';
                this._currentTool = null;
                this._pendingApproval = null;
            }
            else {
                this._agentState = 'thinking';
            }
        }
    }
    async readConversationSteps(cascadeId, limit = 40) {
        const file = this.getTranscriptPath(cascadeId);
        if (!fs.existsSync(file))
            return [];
        try {
            const content = await fs.promises.readFile(file, 'utf8');
            const lines = content.trim().split('\n');
            const steps = [];
            const startIdx = Math.max(0, lines.length - limit);
            for (let i = startIdx; i < lines.length; i++) {
                const l = lines[i].trim();
                if (!l)
                    continue;
                try {
                    steps.push(JSON.parse(l));
                }
                catch { }
            }
            return steps;
        }
        catch {
            return [];
        }
    }
    // ==========================================
    // Mobile Web Interface (Apple Liquid Glass Single-Page Application)
    // ==========================================
    renderMobileHtml(token) {
        return `<!DOCTYPE html>
<html lang="vi">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
    <meta name="theme-color" content="#0c0e14">
    <title>Antigravity Remote</title>
    <style>
        :root {
            --bg: #0c0e14;
            --surface: rgba(22, 27, 34, 0.85);
            --surface-card: rgba(30, 36, 46, 0.75);
            --border: rgba(255, 255, 255, 0.08);
            --text-primary: #f0f6fc;
            --text-secondary: #8b949e;
            --accent: #388bfd;
            --accent-gradient: linear-gradient(135deg, #2563eb, #7c3aed);
            --success: #238636;
            --warning: #d29922;
            --danger: #da3633;
            --safe-bottom: env(safe-area-inset-bottom, 16px);
        }
        * {
            box-sizing: border-box;
            margin: 0;
            padding: 0;
            -webkit-tap-highlight-color: transparent;
        }
        body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
            background: var(--bg);
            color: var(--text-primary);
            min-height: 100vh;
            display: flex;
            flex-direction: column;
            overflow-x: hidden;
        }
        /* Glassmorphism Header */
        header {
            position: fixed;
            top: 0;
            left: 0;
            right: 0;
            z-index: 100;
            backdrop-filter: blur(20px);
            -webkit-backdrop-filter: blur(20px);
            background: var(--surface);
            border-bottom: 1px solid var(--border);
            padding: calc(env(safe-area-inset-top, 8px) + 8px) 16px 10px;
            display: flex;
            align-items: center;
            justify-content: space-between;
        }
        .header-title-box {
            display: flex;
            flex-direction: column;
            gap: 2px;
        }
        .header-brand {
            font-size: 15px;
            font-weight: 700;
            letter-spacing: -0.3px;
            display: flex;
            align-items: center;
            gap: 8px;
        }
        .header-subtitle {
            font-size: 11px;
            color: var(--text-secondary);
            font-weight: 400;
        }
        .status-chip {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 5px 12px;
            border-radius: 9999px;
            font-size: 11px;
            font-weight: 600;
            border: 1px solid var(--border);
            background: rgba(255, 255, 255, 0.05);
            transition: all 0.3s;
        }
        .dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: var(--text-secondary);
        }
        .dot.pulse {
            animation: pulse 1.5s infinite;
        }
        @keyframes pulse {
            0% { transform: scale(0.95); opacity: 0.7; }
            50% { transform: scale(1.3); opacity: 1; }
            100% { transform: scale(0.95); opacity: 0.7; }
        }
        /* Chat Feed */
        #chat-feed {
            flex: 1;
            padding: 72px 14px calc(140px + var(--safe-bottom)) 14px;
            display: flex;
            flex-direction: column;
            gap: 16px;
            max-width: 768px;
            width: 100%;
            margin: 0 auto;
        }
        .message-card {
            border-radius: 16px;
            padding: 14px 16px;
            font-size: 14px;
            line-height: 1.6;
            word-break: break-word;
            backdrop-filter: blur(12px);
            border: 1px solid var(--border);
        }
        .user-message {
            background: var(--accent-gradient);
            color: #ffffff;
            align-self: flex-end;
            max-width: 88%;
            border-bottom-right-radius: 4px;
            box-shadow: 0 4px 14px rgba(37, 99, 235, 0.3);
        }
        .assistant-message {
            background: var(--surface-card);
            align-self: flex-start;
            width: 100%;
            border-bottom-left-radius: 4px;
            box-shadow: 0 4px 12px rgba(0,0,0,0.25);
        }
        .assistant-header {
            font-size: 11px;
            font-weight: 600;
            color: var(--text-secondary);
            margin-bottom: 8px;
            display: flex;
            align-items: center;
            justify-content: space-between;
        }
        /* Collapsible Thinking & Tools */
        details {
            background: rgba(0, 0, 0, 0.25);
            border: 1px solid var(--border);
            border-radius: 10px;
            padding: 8px 12px;
            margin: 8px 0;
            font-size: 12px;
        }
        summary {
            cursor: pointer;
            font-weight: 500;
            color: var(--text-secondary);
            outline: none;
            user-select: none;
        }
        .tool-badge {
            display: inline-block;
            background: rgba(56, 139, 253, 0.15);
            color: #58a6ff;
            border-radius: 6px;
            padding: 2px 6px;
            font-family: monospace;
            font-size: 11px;
            margin-right: 4px;
        }
        pre {
            background: #090d14;
            border: 1px solid var(--border);
            border-radius: 8px;
            padding: 12px;
            margin: 8px 0;
            overflow-x: auto;
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
            font-size: 12px;
            line-height: 1.45;
            color: #e6edf3;
        }
        code {
            font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
            font-size: 0.9em;
            background: rgba(255, 255, 255, 0.08);
            padding: 2px 5px;
            border-radius: 4px;
        }
        pre code {
            background: transparent;
            padding: 0;
        }
        /* Approval Banner */
        .approval-card {
            background: rgba(210, 153, 34, 0.15);
            border: 1px solid rgba(210, 153, 34, 0.4);
            border-radius: 14px;
            padding: 14px;
            margin-top: 10px;
            display: flex;
            flex-direction: column;
            gap: 10px;
        }
        .approval-title {
            font-weight: 600;
            font-size: 13px;
            color: #f2cc60;
            display: flex;
            align-items: center;
            gap: 6px;
        }
        .approval-actions {
            display: flex;
            gap: 10px;
        }
        .btn-approve {
            flex: 1;
            background: #238636;
            color: white;
            border: none;
            padding: 10px;
            border-radius: 10px;
            font-weight: 600;
            font-size: 13px;
            cursor: pointer;
        }
        .btn-deny {
            flex: 1;
            background: rgba(218, 54, 51, 0.2);
            color: #f85149;
            border: 1px solid rgba(218, 54, 51, 0.4);
            padding: 10px;
            border-radius: 10px;
            font-weight: 600;
            font-size: 13px;
            cursor: pointer;
        }
        /* Floating Bottom Controls */
        footer {
            position: fixed;
            bottom: 0;
            left: 0;
            right: 0;
            z-index: 100;
            backdrop-filter: blur(25px);
            -webkit-backdrop-filter: blur(25px);
            background: var(--surface);
            border-top: 1px solid var(--border);
            padding: 10px 14px calc(var(--safe-bottom) + 8px);
            display: flex;
            flex-direction: column;
            gap: 8px;
        }
        .action-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 12px;
            color: var(--text-secondary);
        }
        .btn-stop {
            background: rgba(218, 54, 51, 0.15);
            color: #f85149;
            border: 1px solid rgba(218, 54, 51, 0.3);
            border-radius: 8px;
            padding: 5px 10px;
            font-size: 11px;
            font-weight: 600;
            cursor: pointer;
            display: none;
        }
        .input-box-wrapper {
            display: flex;
            align-items: flex-end;
            gap: 8px;
            background: #161b22;
            border: 1px solid var(--border);
            border-radius: 22px;
            padding: 6px 10px 6px 14px;
            box-shadow: 0 4px 16px rgba(0,0,0,0.3);
        }
        .input-box-wrapper:focus-within {
            border-color: var(--accent);
            box-shadow: 0 0 0 1px var(--accent);
        }
        textarea {
            flex: 1;
            background: transparent;
            border: none;
            outline: none;
            color: var(--text-primary);
            font-size: 14px;
            font-family: inherit;
            resize: none;
            max-height: 120px;
            min-height: 24px;
            padding: 4px 0;
            line-height: 1.4;
        }
        .btn-send {
            background: var(--accent-gradient);
            color: white;
            border: none;
            width: 34px;
            height: 34px;
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            flex-shrink: 0;
            transition: transform 0.15s;
        }
        .btn-send:active {
            transform: scale(0.92);
        }
        .btn-send svg {
            width: 18px;
            height: 18px;
            fill: currentColor;
        }
        /* Vibration Toggle */
        .toggle-badge {
            cursor: pointer;
            user-select: none;
            display: flex;
            align-items: center;
            gap: 4px;
        }
        .toggle-badge.active {
            color: #58a6ff;
        }
    </style>
</head>
<body>
    <header>
        <div class="header-title-box">
            <div class="header-brand">
                <span>Antigravity</span>
                <span id="active-ws" class="header-subtitle">(Offline)</span>
            </div>
            <div id="active-title" class="header-subtitle">Đang tải cuộc trò chuyện...</div>
        </div>
        <div id="status-chip" class="status-chip">
            <div id="status-dot" class="dot"></div>
            <span id="status-text">Đang kết nối</span>
        </div>
    </header>

    <main id="chat-feed">
        <!-- Messages will be rendered here dynamically -->
    </main>

    <footer>
        <div class="action-row">
            <div id="vibrate-toggle" class="toggle-badge active" onclick="toggleVibration()">
                <span>🔔 Báo rung</span>
            </div>
            <button id="btn-stop" class="btn-stop" onclick="cancelAgent()">Dừng Agent</button>
        </div>
        <div class="input-box-wrapper">
            <textarea id="prompt-input" rows="1" placeholder="Nhập tin nhắn cho Agent..." onkeydown="handleKeyDown(event)" oninput="autoGrow(this)"></textarea>
            <button id="btn-send" class="btn-send" onclick="sendPrompt()">
                <svg viewBox="0 0 24 24"><path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/></svg>
            </button>
        </div>
    </footer>

    <script>
        const TOKEN = new URLSearchParams(window.location.search).get('token') || '${token}';
        let enableVibrate = true;
        let lastState = null;
        let renderedSteps = new Set();

        function toggleVibration() {
            enableVibrate = !enableVibrate;
            const el = document.getElementById('vibrate-toggle');
            el.classList.toggle('active', enableVibrate);
            el.innerText = enableVibrate ? '🔔 Báo rung' : '🔕 Tắt rung';
        }

        function triggerNotification(type) {
            if (!enableVibrate) return;
            if (navigator.vibrate) {
                if (type === 'approval') navigator.vibrate([100, 50, 100, 50, 200]);
                else if (type === 'done') navigator.vibrate([80, 40, 80]);
            }
        }

        function autoGrow(el) {
            el.style.height = 'auto';
            el.style.height = Math.min(el.scrollHeight, 120) + 'px';
        }

        function handleKeyDown(e) {
            if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                sendPrompt();
            }
        }

        // Connect SSE for Real-time streaming
        function connectSSE() {
            const ev = new EventSource('/api/events?token=' + encodeURIComponent(TOKEN));

            ev.addEventListener('state', e => {
                const state = JSON.parse(e.data);
                handleStateUpdate(state);
            });

            ev.addEventListener('connected', e => {
                const state = JSON.parse(e.data);
                handleStateUpdate(state);
                loadConversationHistory(state.activeCascadeId);
            });

            ev.addEventListener('steps', e => {
                const steps = JSON.parse(e.data);
                renderSteps(steps);
            });

            ev.onerror = () => {
                updateStatusBadge('error', 'Mất kết nối');
            };
        }

        function handleStateUpdate(state) {
            const prev = lastState;
            lastState = state;

            // Workspace & Title
            document.getElementById('active-ws').innerText = state.activeWorkspace ? '(' + state.activeWorkspace + ')' : '';
            if (state.activeCascadeId) {
                document.getElementById('active-title').innerText = 'ID: ' + state.activeCascadeId.slice(0, 8) + '...';
            }

            // Status chip
            const stopBtn = document.getElementById('btn-stop');
            if (state.agentState === 'idle') {
                updateStatusBadge('idle', 'Rảnh');
                stopBtn.style.display = 'none';
                if (prev && prev.agentState !== 'idle') triggerNotification('done');
            } else if (state.agentState === 'thinking') {
                updateStatusBadge('thinking', 'Đang suy nghĩ...');
                stopBtn.style.display = 'inline-block';
            } else if (state.agentState === 'running_tool') {
                updateStatusBadge('running_tool', state.currentTool ? 'Tool: ' + state.currentTool.name : 'Đang chạy tool');
                stopBtn.style.display = 'inline-block';
            } else if (state.agentState === 'waiting_approval') {
                updateStatusBadge('waiting_approval', 'Chờ phê duyệt');
                stopBtn.style.display = 'none';
                if (prev && prev.agentState !== 'waiting_approval') triggerNotification('approval');
            }
        }

        function updateStatusBadge(state, text) {
            const chip = document.getElementById('status-chip');
            const dot = document.getElementById('status-dot');
            const txt = document.getElementById('status-text');

            txt.innerText = text;
            dot.className = 'dot';

            if (state === 'idle') {
                dot.style.background = 'var(--success)';
            } else if (state === 'thinking') {
                dot.style.background = 'var(--warning)';
                dot.classList.add('pulse');
            } else if (state === 'running_tool') {
                dot.style.background = 'var(--accent)';
                dot.classList.add('pulse');
            } else if (state === 'waiting_approval') {
                dot.style.background = '#f2cc60';
                dot.classList.add('pulse');
            } else {
                dot.style.background = 'var(--danger)';
            }
        }

        async function loadConversationHistory(cid) {
            if (!cid) return;
            try {
                const res = await fetch('/api/conversation?id=' + encodeURIComponent(cid) + '&token=' + encodeURIComponent(TOKEN));
                const json = await res.json();
                if (json.ok && json.data && json.data.steps) {
                    renderSteps(json.data.steps, true);
                }
            } catch {}
        }

        function renderSteps(steps, clear = false) {
            const feed = document.getElementById('chat-feed');
            if (clear) {
                feed.innerHTML = '';
                renderedSteps.clear();
            }

            for (const step of steps) {
                if (renderedSteps.has(step.step_index)) {
                    // Update existing node if content changed
                    continue;
                }
                renderedSteps.add(step.step_index);

                const card = document.createElement('div');
                card.className = 'message-card ' + (step.type === 'USER_INPUT' ? 'user-message' : 'assistant-message');

                if (step.type === 'USER_INPUT') {
                    // Strip internal tags like <USER_REQUEST>
                    let clean = (step.content || '').split('<USER_REQUEST>').join('').split('</USER_REQUEST>').join('').trim();
                    card.innerText = clean;
                } else {
                    let html = '<div class="assistant-header"><span>Step #' + step.step_index + '</span></div>';

                    // Tool calls
                    if (step.tool_calls && step.tool_calls.length > 0) {
                        for (const tool of step.tool_calls) {
                            html += '<details><summary><span class="tool-badge">' + escapeHtml(tool.name) + '</span> ' + escapeHtml(formatToolParams(tool.parameters)) + '</summary>';
                            html += '<pre><code>' + escapeHtml(JSON.stringify(tool.parameters, null, 2)) + '</code></pre></details>';

                            // Special Approval Prompt
                            if (tool.name === 'ask_permission' || tool.name === 'ask_question') {
                                html += '<div class="approval-card">' +
                                    '<div class="approval-title">⚠️ Yêu cầu phê duyệt quyền</div>' +
                                    '<div>' + escapeHtml(tool.parameters?.question || tool.parameters?.description || 'Agent cần bạn xác nhận để tiếp tục.') + '</div>' +
                                    '<div class="approval-actions">' +
                                        '<button class="btn-approve" onclick="approveAction()">Phê duyệt (Approve)</button>' +
                                        '<button class="btn-deny" onclick="denyAction()">Từ chối (Deny)</button>' +
                                    '</div>' +
                                '</div>';
                            }
                        }
                    }

                    // Content Markdown / Text
                    if (step.content) {
                        html += '<div class="content-body">' + formatMarkdown(step.content) + '</div>';
                    }

                    card.innerHTML = html;
                }

                feed.appendChild(card);
            }

            window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
        }

        function formatToolParams(p) {
            if (!p) return '';
            if (p.CommandLine) return p.CommandLine;
            if (p.TargetFile) return p.TargetFile;
            if (p.AbsolutePath) return p.AbsolutePath;
            if (p.Query) return p.Query;
            return Object.keys(p).slice(0, 3).join(', ');
        }

        function formatMarkdown(text) {
            let out = escapeHtml(text);
            const B3 = String.fromCharCode(96, 96, 96);
            const B1 = String.fromCharCode(96);
            // Triple backtick blocks
            if (out.indexOf(B3) !== -1) {
                out = out.split(B3).map((chunk, i) => i % 2 === 1 ? '<pre><code>' + chunk.replace(new RegExp('^[a-zA-Z0-9_-]*\\n'), '') + '</code></pre>' : chunk).join('');
            }
            // Single backtick inline code
            if (out.indexOf(B1) !== -1) {
                out = out.split(B1).map((chunk, i) => i % 2 === 1 ? '<code>' + chunk + '</code>' : chunk).join('');
            }
            // Bold
            out = out.replace(new RegExp('\\*\\*([^*]+)\\*\\*', 'g'), '<strong>$1</strong>');
            // Line breaks
            out = out.split(String.fromCharCode(10)).join('<br>');
            return out;
        }

        function escapeHtml(str) {
            if (!str) return '';
            return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        }

        async function sendPrompt() {
            const input = document.getElementById('prompt-input');
            const text = input.value.trim();
            if (!text) return;

            input.value = '';
            input.style.height = 'auto';

            // Optimistic render user message
            const feed = document.getElementById('chat-feed');
            const temp = document.createElement('div');
            temp.className = 'message-card user-message';
            temp.innerText = text;
            feed.appendChild(temp);
            window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });

            try {
                await fetch('/api/send?token=' + encodeURIComponent(TOKEN), {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ message: text })
                });
            } catch (err) {
                alert('Gửi thất bại: ' + err.message);
            }
        }

        async function approveAction() {
            try {
                await fetch('/api/approve?token=' + encodeURIComponent(TOKEN), { method: 'POST' });
            } catch (err) {
                alert('Lỗi phê duyệt: ' + err.message);
            }
        }

        async function denyAction() {
            try {
                await fetch('/api/cancel?token=' + encodeURIComponent(TOKEN), { method: 'POST' });
            } catch (err) {
                alert('Lỗi từ chối: ' + err.message);
            }
        }

        async function cancelAgent() {
            try {
                await fetch('/api/cancel?token=' + encodeURIComponent(TOKEN), { method: 'POST' });
            } catch (err) {
                alert('Lỗi dừng: ' + err.message);
            }
        }

        // Boot
        connectSSE();
    </script>
</body>
</html>`;
    }
}
exports.RemoteControlServer = RemoteControlServer;
RemoteControlServer._instance = null;

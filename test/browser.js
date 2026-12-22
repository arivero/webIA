// Minimal helpers for headless Chrome over the DevTools protocol (node >= 22, no packages),
// and a static file server for the repository.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const root = path.resolve(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function findChrome() {
    const names = [process.env.CHROME, '/usr/bin/google-chrome', '/usr/bin/chromium',
        '/usr/bin/chromium-browser'];
    return names.find(n => n && fs.existsSync(n)) || null;
}

function serveFiles() {
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
    const server = http.createServer((req, res) => {
        const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname));
        if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
            res.writeHead(404);
            res.end();
            return;
        }
        res.writeHead(200, { 'Content-Type': `${types[path.extname(file)] || 'text/plain'}; charset=utf-8` });
        res.end(fs.readFileSync(file));
    });
    return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({
        origin: `http://127.0.0.1:${server.address().port}`,
        close: () => { server.closeAllConnections(); server.close(); }
    })));
}

async function launch(width = 800, height = 600) {
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'webia-chrome-'));
    const chrome = spawn(findChrome(), ['--headless=new', '--remote-debugging-port=0',
        `--user-data-dir=${profile}`, '--no-first-run', '--disable-gpu', '--hide-scrollbars',
        '--disable-background-networking', '--password-store=basic', '--use-mock-keychain',
        `--window-size=${width},${height}`, 'about:blank'], { stdio: 'ignore' });
    const portFile = path.join(profile, 'DevToolsActivePort');
    let lines = [];
    for (let i = 0; i < 200 && lines.length < 2; i++) {
        await sleep(100);
        if (fs.existsSync(portFile)) lines = fs.readFileSync(portFile, 'utf8').split('\n');
    }
    if (lines.length < 2) {
        chrome.kill();
        throw new Error('Chrome did not start');
    }
    const socket = new WebSocket(`ws://127.0.0.1:${lines[0]}${lines[1]}`);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
    const waiting = new Map();
    let serial = 0;
    socket.onmessage = event => {
        const m = JSON.parse(event.data);
        const w = waiting.get(m.id);
        if (!w) return;
        waiting.delete(m.id);
        if (m.error) w.reject(new Error(m.error.message));
        else w.resolve(m.result);
    };
    const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
        waiting.set(++serial, { resolve, reject });
        socket.send(JSON.stringify({ id: serial, method, params, sessionId }));
    });
    const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
    await send('Emulation.setDeviceMetricsOverride',
        { width, height, deviceScaleFactor: 1, mobile: false }, sessionId);

    async function evaluate(expression) {
        const r = await send('Runtime.evaluate',
            { expression, awaitPromise: true, returnByValue: true }, sessionId);
        if (r.exceptionDetails) {
            throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        }
        return r.result.value;
    }

    async function waitFor(expression, ms = 8000) {
        for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) {
            try {
                if (await evaluate(expression)) return;
            } catch (error) { /* the page is changing */ }
        }
        throw new Error(`timed out waiting for: ${expression}`);
    }

    async function goto(url) {
        await send('Page.navigate', { url }, sessionId);
        await waitFor(`location.href === ${JSON.stringify(url)} && document.readyState === 'complete'`);
    }

    async function close() {
        const gone = new Promise(resolve => chrome.once('exit', resolve));
        send('Browser.close').catch(() => {});
        await Promise.race([gone, sleep(3000)]);
        chrome.kill('SIGKILL');
        socket.close();
        fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }

    // Loads exposure.js and exposure-dom.js into the current page.
    async function inject() {
        for (const name of ['exposure.js', 'exposure-dom.js']) {
            await evaluate(fs.readFileSync(path.join(root, name), 'utf8') + '\n;true');
        }
    }

    return { evaluate, waitFor, goto, inject, close };
}

module.exports = { findChrome, serveFiles, launch, sleep };

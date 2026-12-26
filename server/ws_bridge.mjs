import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { WebSocketServer } = require('../web_viz/node_modules/ws');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const CLI_PATH = path.join(ROOT, 'build', process.platform === 'win32' ? 'rocket_cli.exe' : 'rocket_cli');
const OUTPUTS_DIR = path.join(ROOT, 'outputs');
const DIST_DIR = path.join(ROOT, 'web_viz', 'dist');
const PORT = Number(process.env.SIL_WS_PORT || 8765);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

if (!fs.existsSync(CLI_PATH)) {
  console.error(`[ws_bridge] rocket_cli binary not found at ${CLI_PATH}. Build C++ core first.`);
  process.exit(1);
}

function sendFile(res, filePath, extraHeaders = {}) {
  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType, ...extraHeaders });
  fs.createReadStream(filePath).pipe(res);
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const reqUrl = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
  const pathname = decodeURIComponent(reqUrl.pathname);

  if (pathname === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        ok: true,
        cli: CLI_PATH,
        distAvailable: fs.existsSync(path.join(DIST_DIR, 'index.html')),
      })
    );
    return;
  }

  if (pathname === '/api/latest-mc') {
    const p = path.join(OUTPUTS_DIR, 'mc_orbital_zemzev.json');
    if (fs.existsSync(p)) {
      sendFile(res, p);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'No saved Monte-Carlo campaign found' }));
    return;
  }

  if (pathname === '/api/latest-flight') {
    const p = path.join(OUTPUTS_DIR, 'flight_orbital_lcvx.json');
    if (fs.existsSync(p)) {
      sendFile(res, p);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'No saved flight found' }));
    return;
  }

  if (pathname === '/api/demos') {
    const files = fs.existsSync(OUTPUTS_DIR)
      ? fs.readdirSync(OUTPUTS_DIR).filter((f) => f.endsWith('.json'))
      : [];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ demos: files }));
    return;
  }

  if (pathname.startsWith('/api/demo/')) {
    const base = path.basename(pathname.slice('/api/demo/'.length));
    if (!base.endsWith('.json')) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Invalid demo file' }));
      return;
    }
    const p = path.join(OUTPUTS_DIR, base);
    if (fs.existsSync(p)) {
      sendFile(res, p);
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Demo not found' }));
    return;
  }

  // Serve built PWA static assets from web_viz/dist
  if (fs.existsSync(DIST_DIR)) {
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const candidate = path.resolve(DIST_DIR, rel);
    if (candidate.startsWith(DIST_DIR) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      const noCache =
        rel === 'sw.js' || rel === 'registerSW.js' || rel === 'manifest.webmanifest' || rel === 'index.html';
      sendFile(
        res,
        candidate,
        noCache ? { 'Cache-Control': 'no-cache, no-store, must-revalidate' } : { 'Cache-Control': 'public, max-age=31536000, immutable' }
      );
      return;
    }
    // SPA fallback for client routes (only if no file extension)
    if (!path.extname(pathname)) {
      const idx = path.join(DIST_DIR, 'index.html');
      if (fs.existsSync(idx)) {
        sendFile(res, idx, { 'Cache-Control': 'no-cache' });
        return;
      }
    }
  }

  res.writeHead(404);
  res.end('Not Found');
});

const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  console.log('[ws_bridge] Client connected');

  const child = spawn(CLI_PATH, ['live'], { stdio: ['pipe', 'pipe', 'pipe'] });
  const rl = readline.createInterface({ input: child.stdout });

  let running = false;
  let speedMult = 1.0;
  let timer = null;
  let inFlightSteps = 0;

  const sendToCli = (obj) => {
    if (child.stdin.writable) {
      child.stdin.write(JSON.stringify(obj) + '\n');
    }
  };

  const stopLoop = () => {
    running = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const startLoop = () => {
    stopLoop();
    running = true;
    // Allow 3-step pipelining into rocket_cli stdio so browser jitter queue stays full across 2 Hz ECOS solves!
    const intervalMs = speedMult < 0.5 ? Math.round(10 / Math.max(0.2, speedMult)) : 20;
    const ticksPerStep = speedMult < 0.5 ? 1 : Math.max(1, Math.round(2 * speedMult));
    // Prime 3 initial steps immediately so jitter playout buffer starts smoothly without startup hiccup
    for (let p = 0; p < 3; p++) {
      inFlightSteps++;
      sendToCli({ cmd: 'step', ticks: ticksPerStep });
    }
    timer = setInterval(() => {
      if (!running || inFlightSteps >= 4) return;
      inFlightSteps++;
      sendToCli({ cmd: 'step', ticks: ticksPerStep });
    }, intervalMs);
  };

  rl.on('line', (line) => {
    try {
      const msg = JSON.parse(line);
      if (msg.type === 'frame') {
        inFlightSteps = Math.max(0, inFlightSteps - 1);
        if (!msg.active) {
          stopLoop();
        }
      }
      if (ws.readyState === ws.OPEN) {
        ws.send(line);
      }
    } catch (err) {
      console.error('[ws_bridge] Bad JSON from rocket_cli:', err.message);
    }
  });

  child.stderr.on('data', (chunk) => {
    console.error('[rocket_cli stderr]', chunk.toString());
  });

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      switch (msg.type) {
        case 'start':
          stopLoop();
          inFlightSteps = 0;
          speedMult = Number(msg.speed || 1.0);
          sendToCli({
            ...msg,
            cmd: 'init',
            profile: msg.profile || 'orbital',
            guidance: msg.guidance || 'lcvx',
            perfect_sensors: Boolean(msg.perfect_sensors),
            hop: Boolean(msg.hop),
            wind_speed: msg.wind_speed !== undefined ? Number(msg.wind_speed) : 4.5,
            wind_dir_deg: msg.wind_dir_deg !== undefined ? Number(msg.wind_dir_deg) : -26.5,
            seed: Number(msg.seed || 42),
          });
          startLoop();
          break;
        case 'pause':
          stopLoop();
          break;
        case 'resume':
          if (!running) startLoop();
          break;
        case 'set_speed':
          speedMult = Math.max(0.25, Math.min(4.0, Number(msg.speed || 1.0)));
          if (running) startLoop();
          break;
        case 'inject_gust':
          sendToCli({
            cmd: 'inject_gust',
            vx: Number(msg.vx ?? 15.0),
            vy: Number(msg.vy ?? -10.0),
            duration_s: Number(msg.duration_s ?? 3.5),
          });
          break;
        case 'inject_gnss_dropout':
          sendToCli({ cmd: 'inject_gnss_dropout', duration_s: Number(msg.duration_s ?? 5.0) });
          break;
        case 'inject_radar_dropout':
          sendToCli({ cmd: 'inject_radar_dropout', duration_s: Number(msg.duration_s ?? 6.0) });
          break;
        case 'inject_tvc_bias':
          sendToCli({
            cmd: 'inject_tvc_bias',
            bias_y_deg: Number(msg.bias_y_deg ?? 1.5),
            bias_z_deg: Number(msg.bias_z_deg ?? -1.0),
          });
          break;
        case 'inject_thrust_loss':
          sendToCli({ cmd: 'inject_thrust_loss', loss_fraction: Number(msg.loss_fraction ?? 0.15) });
          break;
        case 'set_target_pad':
          sendToCli({ cmd: 'set_target_pad', x: Number(msg.x ?? 0), y: Number(msg.y ?? 0) });
          break;
        case 'set_guidance':
          sendToCli({ cmd: 'set_guidance', guidance: msg.guidance || 'lcvx' });
          break;
        case 'run_mc':
          stopLoop();
          inFlightSteps = 0;
          sendToCli({
            cmd: 'run_mc',
            profile: msg.profile || 'orbital',
            guidance: msg.guidance || 'lcvx',
            runs: Number(msg.runs || 100),
            seed: Number(msg.seed || 20261221),
          });
          break;
        case 'compare':
          stopLoop();
          inFlightSteps = 0;
          sendToCli({
            ...msg,
            cmd: 'compare',
            profile: msg.profile || 'orbital',
            perfect_sensors: Boolean(msg.perfect_sensors),
            hop: Boolean(msg.hop),
            wind_speed: msg.wind_speed !== undefined ? Number(msg.wind_speed) : 4.5,
            wind_dir_deg: msg.wind_dir_deg !== undefined ? Number(msg.wind_dir_deg) : -26.5,
            seed: Number(msg.seed || 42),
          });
          break;
        default:
          break;
      }
    } catch (err) {
      console.error('[ws_bridge] Invalid client command:', err.message);
    }
  });

  ws.on('close', () => {
    stopLoop();
    sendToCli({ cmd: 'quit' });
    setTimeout(() => child.kill(), 200);
    console.log('[ws_bridge] Client disconnected');
  });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[ws_bridge] Rocket SIL Unified Server (PWA + API + WS) -> http://127.0.0.1:${PORT}`);
});

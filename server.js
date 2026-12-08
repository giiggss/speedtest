'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';

const PUBLIC_DIR = path.join(__dirname, 'public');
const CHUNK_SIZE = 1024 * 1024;
const RANDOM_CHUNK = crypto.randomBytes(CHUNK_SIZE);
const MAX_DOWNLOAD_MS = 60 * 1000;
const MAX_UPLOAD_BYTES = 1024 * 1024 * 1024;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
  });
  res.end(text);
}

// 反向代理（如 Nginx / Nginx Proxy Manager）通过 X-Forwarded-Prefix 传递子路径前缀
function normalizePrefix(header) {
  if (!header || typeof header !== 'string') return '';

  let value = header.split(',')[0].trim();
  if (!value) return '';
  if (!value.startsWith('/')) value = `/${value}`;
  value = value.replace(/\/+$/, '');

  if (!value || value === '/') return '';
  if (value.includes('..')) return '';
  if (!/^[A-Za-z0-9\-._~!$&'()*+,;=:@%/]*$/.test(value)) return '';

  return value;
}

// 延迟测试：返回一个极小的响应，尽量只测量网络往返时间
function handlePing(req, res) {
  sendJson(res, 200, { t: Date.now() });
}

// 下行测试：在指定时长内尽可能快地推送随机数据
function handleDownload(req, res, url) {
  let duration = Number(url.searchParams.get('duration'));
  if (!Number.isFinite(duration)) duration = 10000;
  duration = Math.min(MAX_DOWNLOAD_MS, Math.max(500, Math.floor(duration)));

  res.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'no-store, no-transform',
    'X-Accel-Buffering': 'no',
    'X-Content-Type-Options': 'nosniff',
  });

  const endAt = Date.now() + duration;
  let closed = false;

  res.on('close', () => {
    closed = true;
  });
  res.on('error', () => {
    closed = true;
  });

  const finish = () => {
    if (closed) return;
    closed = true;
    res.end();
  };

  const pump = () => {
    if (closed) return;
    try {
      while (Date.now() < endAt) {
        if (!res.write(RANDOM_CHUNK)) {
          res.once('drain', pump);
          return;
        }
      }
      finish();
    } catch (err) {
      closed = true;
    }
  };

  pump();
}

// 上行测试：丢弃请求体并统计接收到的字节数
function handleUpload(req, res) {
  let received = 0;
  let tooLarge = false;

  req.on('data', (chunk) => {
    received += chunk.length;
    if (received > MAX_UPLOAD_BYTES) {
      tooLarge = true;
      req.destroy();
    }
  });

  req.on('end', () => {
    if (tooLarge) return;
    sendJson(res, 200, { received });
  });

  req.on('error', () => {
    // 客户端提前断开，忽略
  });
}

function serveStatic(req, res, pathname, prefix) {
  try {
    pathname = decodeURIComponent(pathname);
  } catch (err) {
    sendText(res, 400, 'Bad Request');
    return;
  }

  if (pathname === '/') pathname = '/index.html';

  const target = path.normalize(path.join(PUBLIC_DIR, pathname));
  if (target !== PUBLIC_DIR && !target.startsWith(PUBLIC_DIR + path.sep)) {
    sendText(res, 403, 'Forbidden');
    return;
  }

  fs.stat(target, (err, stat) => {
    if (err || !stat.isFile()) {
      sendText(res, 404, 'Not Found');
      return;
    }

    const ext = path.extname(target).toLowerCase();

    // 子路径部署时向 HTML 注入 <base>，让相对资源与 API 请求都带上外部前缀
    if (ext === '.html' && prefix) {
      fs.readFile(target, 'utf8', (readErr, html) => {
        if (readErr) {
          sendText(res, 404, 'Not Found');
          return;
        }

        const safePrefix = prefix.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
        const body = html.replace(
          '<head>',
          () => `<head>\n    <base href="${safePrefix}/" />`
        );

        res.writeHead(200, {
          'Content-Type': MIME_TYPES['.html'],
          'Content-Length': Buffer.byteLength(body),
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(req.method === 'HEAD' ? undefined : body);
      });
      return;
    }

    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    fs.createReadStream(target)
      .on('error', () => res.destroy())
      .pipe(res);
  });
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch (err) {
    sendText(res, 400, 'Bad Request');
    return;
  }

  const prefix = normalizePrefix(req.headers['x-forwarded-prefix']);
  let pathname = url.pathname;

  // 代理保留前缀时（proxy_pass 不带斜杠），在服务端剥掉前缀后正常路由
  if (prefix) {
    if (pathname === prefix) {
      pathname = '/';
    } else if (pathname.startsWith(`${prefix}/`)) {
      pathname = pathname.slice(prefix.length);
    }
  }

  if (req.method === 'GET' && pathname === '/api/ping') {
    handlePing(req, res);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/download') {
    handleDownload(req, res, url);
    return;
  }

  if (req.method === 'POST' && pathname === '/api/upload') {
    handleUpload(req, res);
    return;
  }

  if (req.method === 'GET' && pathname === '/api/health') {
    const health = { ok: true, uptime: process.uptime() };
    if (prefix) health.basePath = prefix;
    sendJson(res, 200, health);
    return;
  }

  if (pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: 'Not Found' });
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(req, res, pathname, prefix);
    return;
  }

  res.writeHead(405, { Allow: 'GET, HEAD, POST' });
  res.end();
});

server.keepAliveTimeout = 65 * 1000;
server.headersTimeout = 70 * 1000;

server.on('connection', (socket) => {
  socket.setNoDelay(true);
});

server.listen(PORT, HOST, () => {
  console.log(`HTTP SpeedTest running at http://${HOST}:${PORT}`);
});

function shutdown() {
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

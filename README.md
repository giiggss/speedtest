# SpeedTest · HTTP 网络测速

一个可自托管的 HTTP 测速网页，零第三方依赖，克隆下来即可运行。用于测试客户端到服务器的下行带宽、上行带宽、延迟与抖动。

## 特性

- **下行测速**：4 路并发流式下载随机数据，前 1.5 秒预热，统计 8.5 秒平均速率
- **上行测速**：4 路并发上传随机数据，服务端只统计字节数、不落盘
- **延迟 / 抖动**：12 次小请求往返时间，取最小值与平均抖动
- **动态仪表盘**：对数刻度、实时速率、阶段进度
- **响应式界面**：适配桌面与手机
- 无构建步骤、无 npm 依赖，`node server.js` 直接启动

## 快速开始

要求：Node.js 18 或更高版本。

```bash
git clone https://github.com/giiggss/speedtest.git
cd speedtest
node server.js
```

打开 `http://<服务器IP>:3000` 即可测速。

也可以通过 npm 启动：

```bash
npm start
```

### 环境变量

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `PORT` | `3000` | 监听端口 |
| `HOST` | `0.0.0.0` | 监听地址 |

```bash
PORT=8080 node server.js
```

### 使用 systemd 常驻（Linux）

```ini
[Unit]
Description=HTTP SpeedTest
After=network.target

[Service]
WorkingDirectory=/opt/speedtest
ExecStart=/usr/bin/node server.js
Environment=PORT=3000
Restart=always
RestartSec=3
User=www-data

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now speedtest
```

### 反向代理注意事项（Nginx）

测速结果依赖真实链路带宽，反向代理需要关闭缓冲并放开上传体积：

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_buffering off;
    proxy_request_buffering off;
    client_max_body_size 0;
}
```

不要对 `/api/` 开启 gzip 等压缩，否则下行测速会失真；建议直接暴露端口，让客户端与服务器之间保持最短路径。

## 测速原理

- **延迟**：连续请求 `/api/ping` 共 12 次，统计最小 RTT 与相邻样本的平均差值（抖动）。
- **下行**：`/api/download?duration=10000` 在指定时长内持续输出随机数据，客户端统计预热后的接收字节数。
- **上行**：4 路并发 XHR 上传 16 MB 随机数据块，按上传进度事件累计实际发送字节，到点后中止。
- 速率单位统一换算为 **Mbps**（兆比特每秒），`bytes × 8 ÷ 秒数 ÷ 10⁶`。

测试会占用实际带宽，结果受同时段其他流量、Wi-Fi、代理、浏览器与服务器性能影响，仅供参考。

## 目录结构

```
speedtest/
├── server.js          # 零依赖 Node.js 服务端与测速 API
├── package.json
└── public/
    ├── index.html
    ├── styles.css
    └── app.js
```

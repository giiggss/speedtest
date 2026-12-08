# SpeedTest · HTTP 网络测速

一个可自托管的 HTTP 测速网页，零第三方依赖，克隆下来即可运行。用于测试客户端到服务器的下行带宽、上行带宽、延迟与抖动。

## 特性

- **下行测速**：4 路并发流式下载随机数据，前 1.5 秒预热，统计 8.5 秒平均速率
- **上行测速**：4 路并发上传随机数据，服务端只统计字节数、不落盘
- **延迟 / 抖动**：12 次小请求往返时间，取最小值与平均抖动
- **连续测速**：默认连测 3 轮，每轮完整执行延迟 / 抖动 / 下行 / 上行，轮间间隔 10 秒并显示倒计时，结束后汇总三轮数值与平均值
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

### 使用 PM2 常驻

```bash
sudo npm install -g pm2
cd /opt/speedtest
pm2 start ecosystem.config.js
pm2 save
pm2 startup        # 按提示执行输出的 sudo 命令，配置开机自启
```

常用命令：

```bash
pm2 status                                    # 查看运行状态
pm2 logs speedtest                            # 查看日志
git pull && pm2 reload ecosystem.config.js --update-env   # 更新代码后重载
```

监听地址、端口等可在 `ecosystem.config.js` 的 `env` 中修改，改完执行一次
`pm2 reload ecosystem.config.js --update-env` 生效。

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

### 子路径部署（Nginx Proxy Manager）

应用可以挂在子路径下，例如 `https://files.cpt.eurofinscn.com/speedtest`。前端静态资源与 API 全部使用相对路径，服务端通过 `X-Forwarded-Prefix` 识别外部前缀，因此下面两种常见接法都支持：

- **保留前缀**：`proxy_pass http://172.16.193.42:3000;`（结尾不带斜杠）
- **剥掉前缀**：`proxy_pass http://172.16.193.42:3000/;`（结尾带斜杠）

在 Nginx Proxy Manager 对应 Proxy Host 的 **Advanced** 中，将原来的 `/speedtest/` 段替换为：

```nginx
location = /speedtest {
    return 301 /speedtest/;
}

location /speedtest/ {
    proxy_pass http://172.16.193.42:3000;   # 不带斜杠：保留前缀，由应用按 X-Forwarded-Prefix 剥离
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Prefix /speedtest;
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_redirect off;
    client_max_body_size 0;
    proxy_read_timeout 86400s;
    proxy_send_timeout 86400s;
    proxy_socket_keepalive on;
}
```

要点：

- `X-Forwarded-Prefix` 必须传递（保留前缀时尤其必要）。服务端据此剥离路径，并给 HTML 注入 `<base href="/speedtest/">`，这样即使访问地址不带结尾斜杠，相对资源与 API 也能正确命中。
- 如果改用 `proxy_pass http://172.16.193.42:3000/;` 剥掉前缀也可以，`X-Forwarded-Prefix` 同样建议保留，页面会继续使用正确的外部前缀。
- `proxy_buffering off` 与 `proxy_request_buffering off` 必须保留，否则上下行测速会被 Nginx 的缓冲干扰。
- 保存后访问 `https://files.cpt.eurofinscn.com/speedtest/`，应能看到仪表盘并正常测出延迟、下行、上行。

## 测速原理

- **延迟**：连续请求 `/api/ping` 共 12 次，统计最小 RTT 与相邻样本的平均差值（抖动）。
- **下行**：`/api/download?duration=10000` 在指定时长内持续输出随机数据，客户端统计预热后的接收字节数。
- **上行**：4 路并发 XHR 上传 16 MB 随机数据块，按上传进度事件累计实际发送字节，到点后中止。
- 速率单位统一换算为 **Mbps**（兆比特每秒），`bytes × 8 ÷ 秒数 ÷ 10⁶`。

测试会占用实际带宽，结果受同时段其他流量、Wi-Fi、代理、浏览器与服务器性能影响，仅供参考。

### 延迟 / 抖动判定阈值

面向国内 WAN 场景，默认参考值为延迟 ≤ 50 ms、抖动 ≤ 10 ms：不超过阈值显示「正常」，超出显示「偏慢」并高亮提示。阈值集中定义在 `public/app.js` 顶部的 `THRESHOLDS` 对象中，修改后刷新页面即可生效，无需改动服务端。

连续测速的轮数与轮间间隔同样集中定义在 `public/app.js` 顶部的 `ROUNDS` 与 `ROUND_GAP_MS`，默认 3 轮、间隔 10 秒。

## 目录结构

```
speedtest/
├── server.js              # 零依赖 Node.js 服务端与测速 API
├── ecosystem.config.js    # PM2 配置
├── package.json
└── public/
    ├── index.html
    ├── styles.css
    └── app.js
```

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const els = {
    speedValue: $('speedValue'),
    speedUnit: $('speedUnit'),
    phaseLabel: $('phaseLabel'),
    pingValue: $('pingValue'),
    jitterValue: $('jitterValue'),
    pingRec: $('pingRec'),
    jitterRec: $('jitterRec'),
    pingStatus: $('pingStatus'),
    jitterStatus: $('jitterStatus'),
    downloadValue: $('downloadValue'),
    downloadUnit: $('downloadUnit'),
    uploadValue: $('uploadValue'),
    uploadUnit: $('uploadUnit'),
    metricPing: $('metricPing'),
    metricJitter: $('metricJitter'),
    metricDownload: $('metricDownload'),
    metricUpload: $('metricUpload'),
    progressBar: $('progressBar'),
    startBtn: $('startBtn'),
    startBtnText: $('startBtnText'),
    startBtnIcon: $('startBtnIcon'),
    resultHint: $('resultHint'),
    serverHost: $('serverHost'),
    footerHost: $('footerHost'),
    gaugeProgress: $('gaugeProgress'),
    gaugeHead: $('gaugeHead'),
    gaugeTicks: $('gaugeTicks'),
  };

  const TEST = {
    connections: 4,
    pingCount: 12,
    downloadMs: 10000,
    uploadMs: 10000,
    warmupMs: 1500,
    measureMs: 8500,
  };

  // 延迟 / 抖动判定阈值（毫秒），面向国内 WAN 场景，可在此统一调整
  const THRESHOLDS = {
    ping: 50,
    jitter: 10,
  };

  const GAUGE_MAX = 1000;
  const RADIUS = 110;
  const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
  const ARC = CIRCUMFERENCE * 0.75;

  const state = {
    running: false,
    abort: null,
    displayed: 0,
    target: 0,
  };

  let uploadBlob = null;

  function getUploadBlob() {
    if (uploadBlob) return uploadBlob;

    const bytes = new Uint8Array(16 * 1024 * 1024);
    if (window.crypto && window.crypto.getRandomValues) {
      for (let offset = 0; offset < bytes.length; offset += 65536) {
        window.crypto.getRandomValues(bytes.subarray(offset, Math.min(offset + 65536, bytes.length)));
      }
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = (Math.random() * 256) | 0;
    }

    uploadBlob = new Blob([bytes]);
    return uploadBlob;
  }

  function randomTag() {
    return Math.random().toString(36).slice(2, 10);
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function abortError() {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    return err;
  }

  function speedFromBytes(bytes, ms) {
    return (bytes * 8) / (ms / 1000) / 1e6;
  }

  function ratioFor(mbps) {
    if (mbps <= 0) return 0;
    return Math.min(1, Math.log10(1 + mbps) / Math.log10(1 + GAUGE_MAX));
  }

  function formatSpeed(mbps) {
    if (mbps >= 1000) return { num: (mbps / 1000).toFixed(2), unit: 'Gbps' };
    if (mbps >= 100) return { num: mbps.toFixed(0), unit: 'Mbps' };
    if (mbps >= 10) return { num: mbps.toFixed(1), unit: 'Mbps' };
    return { num: mbps.toFixed(2), unit: 'Mbps' };
  }

  function setMetric(valueEl, unitEl, mbps) {
    const formatted = formatSpeed(mbps);
    valueEl.textContent = formatted.num;
    unitEl.textContent = formatted.unit;
  }

  function updateGauge(mbps) {
    const ratio = ratioFor(mbps);
    els.gaugeProgress.style.strokeDasharray = `${ARC * ratio} ${CIRCUMFERENCE}`;
    const angle = ((135 + 270 * ratio) * Math.PI) / 180;
    els.gaugeHead.setAttribute('cx', (150 + RADIUS * Math.cos(angle)).toFixed(2));
    els.gaugeHead.setAttribute('cy', (150 + RADIUS * Math.sin(angle)).toFixed(2));
    const formatted = formatSpeed(mbps);
    els.speedValue.textContent = formatted.num;
    els.speedUnit.textContent = formatted.unit;
  }

  function animateGauge() {
    const diff = state.target - state.displayed;
    if (Math.abs(diff) > 0.01) {
      state.displayed += diff * 0.18;
      updateGauge(state.displayed);
    } else if (state.displayed !== state.target) {
      state.displayed = state.target;
      updateGauge(state.displayed);
    }
    requestAnimationFrame(animateGauge);
  }

  function setProgress(value) {
    const pct = Math.min(100, Math.max(0, value * 100));
    els.progressBar.style.width = `${pct}%`;
  }

  function setPhase(text) {
    els.phaseLabel.textContent = text;
  }

  function renderTicks() {
    const values = [0, 1, 10, 100, 1000];
    values.forEach((value) => {
      const ratio = value === 0 ? 0 : ratioFor(value);
      const angle = ((135 + 270 * ratio) * Math.PI) / 180;
      const radius = 131;
      const text = document.createElementNS('http://www.w3.org/2000/svg', 'text');
      text.setAttribute('x', (150 + radius * Math.cos(angle)).toFixed(1));
      text.setAttribute('y', (150 + radius * Math.sin(angle)).toFixed(1));
      text.textContent = String(value);
      els.gaugeTicks.appendChild(text);
    });
  }

  function renderThresholds() {
    els.pingRec.textContent = `推荐 ≤ ${THRESHOLDS.ping} ms`;
    els.jitterRec.textContent = `推荐 ≤ ${THRESHOLDS.jitter} ms`;
  }

  function applyThresholdStatus(metricEl, statusEl, value, threshold) {
    const rounded = Math.round(value * 10) / 10;
    const slow = rounded > threshold;
    statusEl.textContent = slow ? '偏慢' : '正常';
    statusEl.className = `metric-status ${slow ? 'slow' : 'normal'}`;
    metricEl.classList.toggle('warn', slow);
  }

  function resetResults() {
    els.pingValue.textContent = '--';
    els.jitterValue.textContent = '--';
    els.downloadValue.textContent = '--';
    els.uploadValue.textContent = '--';
    els.downloadUnit.textContent = 'Mbps';
    els.uploadUnit.textContent = 'Mbps';
    els.pingStatus.textContent = '';
    els.pingStatus.className = 'metric-status';
    els.jitterStatus.textContent = '';
    els.jitterStatus.className = 'metric-status';
    [els.metricPing, els.metricJitter, els.metricDownload, els.metricUpload].forEach((metric) => {
      metric.classList.remove('active', 'done', 'warn');
    });
    setProgress(0);
    setPhase('准备就绪');
    state.target = 0;
    state.displayed = 0;
    updateGauge(0);
    els.resultHint.textContent = '测试你的下行 / 上行带宽与网络延迟';
  }

  function setRunning(running) {
    state.running = running;
    els.startBtn.classList.toggle('running', running);
    els.startBtnText.textContent = running ? '停止测速' : '重新测速';
    els.startBtnIcon.textContent = running ? '■' : '▶';
  }

  async function measureLatency(signal) {
    const samples = [];

    for (let i = 0; i < TEST.pingCount; i += 1) {
      if (signal.aborted) throw abortError();
      const startedAt = performance.now();
      const resp = await fetch(`api/ping?r=${randomTag()}`, { cache: 'no-store', signal });
      if (!resp.ok) throw new Error('延迟请求失败');
      await resp.arrayBuffer();
      const rtt = performance.now() - startedAt;
      samples.push(rtt);
      els.pingValue.textContent = rtt.toFixed(1);
      setProgress(0.02 + 0.08 * ((i + 1) / TEST.pingCount));
      await sleep(45);
    }

    const ping = Math.min(...samples);
    let jitterSum = 0;
    for (let i = 1; i < samples.length; i += 1) {
      jitterSum += Math.abs(samples[i] - samples[i - 1]);
    }
    const jitter = samples.length > 1 ? jitterSum / (samples.length - 1) : 0;
    return { ping, jitter };
  }

  async function downloadWorker(signal, counter, measureFrom, deadline) {
    while (performance.now() < deadline) {
      if (signal.aborted) throw abortError();
      const remaining = Math.round(deadline - performance.now());
      if (remaining < 400) break;

      try {
        const resp = await fetch(`api/download?duration=${remaining}&r=${randomTag()}`, {
          cache: 'no-store',
          signal,
        });
        if (!resp.ok || !resp.body) throw new Error('下载请求失败');

        const reader = resp.body.getReader();
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value && performance.now() >= measureFrom) counter.bytes += value.length;
        }
      } catch (err) {
        if (signal.aborted) throw err;
        if (performance.now() >= deadline - 300) break;
        await sleep(100);
      }
    }
  }

  async function measureDownload(signal, onLive) {
    const start = performance.now();
    const measureFrom = start + TEST.warmupMs;
    const deadline = start + TEST.downloadMs;
    const counter = { bytes: 0 };
    const workers = [];

    for (let i = 0; i < TEST.connections; i += 1) {
      workers.push(downloadWorker(signal, counter, measureFrom, deadline));
    }

    const timer = setInterval(() => {
      const elapsed = Math.min(TEST.measureMs, Math.max(0, performance.now() - measureFrom));
      const mbps = elapsed > 50 ? (counter.bytes * 8) / (elapsed / 1000) / 1e6 : 0;
      onLive(mbps, Math.min(1, elapsed / TEST.measureMs));
    }, 150);

    try {
      await Promise.allSettled(workers);
    } finally {
      clearInterval(timer);
    }

    if (signal.aborted) throw abortError();
    return speedFromBytes(counter.bytes, TEST.measureMs);
  }

  function uploadWorker(signal, counter, measureFrom, deadline) {
    const blob = getUploadBlob();

    return new Promise((resolve) => {
      let settled = false;
      let currentXhr = null;

      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(deadlineTimer);
        signal.removeEventListener('abort', onAbort);
        if (currentXhr) {
          try {
            currentXhr.abort();
          } catch (err) {
            // 已结束
          }
        }
        resolve();
      };

      const onAbort = () => finish();
      const deadlineTimer = setTimeout(finish, Math.max(0, deadline - performance.now()));

      if (signal.aborted) {
        finish();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });

      const startNext = () => {
        if (settled) return;
        if (signal.aborted || performance.now() >= deadline) {
          finish();
          return;
        }

        const xhr = new XMLHttpRequest();
        currentXhr = xhr;
        let lastLoaded = 0;

        xhr.open('POST', `api/upload?r=${randomTag()}`);
        xhr.setRequestHeader('Content-Type', 'application/octet-stream');

        xhr.upload.onprogress = (event) => {
          if (settled) return;
          const delta = event.loaded - lastLoaded;
          lastLoaded = event.loaded;
          if (delta > 0 && performance.now() >= measureFrom) counter.bytes += delta;
        };

        xhr.onload = () => {
          if (settled) return;
          startNext();
        };

        xhr.onerror = () => {
          if (settled) return;
          setTimeout(() => {
            if (!settled) startNext();
          }, 100);
        };

        xhr.send(blob);
      };

      startNext();
    });
  }

  async function measureUpload(signal, onLive) {
    const start = performance.now();
    const measureFrom = start + TEST.warmupMs;
    const deadline = start + TEST.uploadMs;
    const counter = { bytes: 0 };
    const workers = [];

    for (let i = 0; i < TEST.connections; i += 1) {
      workers.push(uploadWorker(signal, counter, measureFrom, deadline));
    }

    const timer = setInterval(() => {
      const elapsed = Math.min(TEST.measureMs, Math.max(0, performance.now() - measureFrom));
      const mbps = elapsed > 50 ? (counter.bytes * 8) / (elapsed / 1000) / 1e6 : 0;
      onLive(mbps, Math.min(1, elapsed / TEST.measureMs));
    }, 150);

    try {
      await Promise.allSettled(workers);
    } finally {
      clearInterval(timer);
    }

    if (signal.aborted) throw abortError();
    return speedFromBytes(counter.bytes, TEST.measureMs);
  }

  function ratingFor(mbps) {
    if (mbps >= 300) return '极快';
    if (mbps >= 100) return '很快';
    if (mbps >= 50) return '良好';
    if (mbps >= 20) return '一般';
    return '较慢';
  }

  async function startTest() {
    if (state.running) return;

    const controller = new AbortController();
    state.abort = controller;
    state.running = true;

    resetResults();
    setRunning(true);

    let completed = false;

    try {
      setPhase('正在测试延迟…');
      setProgress(0.02);
      const latency = await measureLatency(controller.signal);
      els.metricPing.classList.add('done');
      els.metricJitter.classList.add('done');
      els.pingValue.textContent = latency.ping.toFixed(1);
      els.jitterValue.textContent = latency.jitter.toFixed(1);
      applyThresholdStatus(els.metricPing, els.pingStatus, latency.ping, THRESHOLDS.ping);
      applyThresholdStatus(els.metricJitter, els.jitterStatus, latency.jitter, THRESHOLDS.jitter);
      setProgress(0.1);

      if (controller.signal.aborted) throw abortError();

      setPhase('正在测试下行带宽…');
      els.metricDownload.classList.add('active');
      const downloadMbps = await measureDownload(controller.signal, (mbps, ratio) => {
        state.target = mbps;
        setProgress(0.1 + 0.4 * ratio);
      });
      els.metricDownload.classList.remove('active');
      els.metricDownload.classList.add('done');
      setMetric(els.downloadValue, els.downloadUnit, downloadMbps);
      state.target = downloadMbps;
      setProgress(0.5);

      if (controller.signal.aborted) throw abortError();

      setPhase('正在测试上行带宽…');
      els.metricUpload.classList.add('active');
      const uploadMbps = await measureUpload(controller.signal, (mbps, ratio) => {
        state.target = mbps;
        setProgress(0.5 + 0.4 * ratio);
      });
      els.metricUpload.classList.remove('active');
      els.metricUpload.classList.add('done');
      setMetric(els.uploadValue, els.uploadUnit, uploadMbps);
      state.target = uploadMbps;
      setProgress(1);
      setPhase('测速完成');
      completed = true;

      els.resultHint.textContent =
        `下行 ${downloadMbps.toFixed(1)} Mbps · 上行 ${uploadMbps.toFixed(1)} Mbps · ` +
        `延迟 ${latency.ping.toFixed(1)} ms · 网络评价：${ratingFor(downloadMbps)}`;
    } catch (err) {
      if (controller.signal.aborted) {
        setPhase('已停止');
        els.resultHint.textContent = '测速已取消';
      } else {
        console.error(err);
        setPhase('测速失败');
        els.resultHint.textContent = `测速失败：${err && err.message ? err.message : '网络异常'}`;
      }
    } finally {
      if (!completed && !controller.signal.aborted) setPhase('测速中断');
      state.running = false;
      state.abort = null;
      els.startBtn.classList.remove('running');
      els.startBtnText.textContent = '重新测速';
      els.startBtnIcon.textContent = '▶';
      [els.metricPing, els.metricDownload, els.metricUpload].forEach((metric) => {
        metric.classList.remove('active');
      });
    }
  }

  function stopTest() {
    if (state.abort) state.abort.abort();
  }

  els.startBtn.addEventListener('click', () => {
    if (state.running) {
      stopTest();
    } else {
      startTest();
    }
  });

  const host = location.host || 'localhost';
  els.serverHost.textContent = host;
  els.footerHost.textContent = host;

  renderThresholds();
  renderTicks();
  updateGauge(0);
  requestAnimationFrame(animateGauge);
})();

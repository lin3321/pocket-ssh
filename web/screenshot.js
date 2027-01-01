(() => {
  'use strict';

  function makeCaptureFileName() {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const ts = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    return `capture-${ts}.png`;
  }

  function showCountdownOverlay(seconds) {
    return new Promise((resolve) => {
      const el = document.createElement('div');
      el.className = 'shot-countdown';
      document.body.appendChild(el);
      let left = seconds;
      const render = () => {
        el.innerHTML = `<div class="shot-countdown-num">${left}</div><div class="shot-countdown-tip">请切换到要截取的画面，即将自动抓拍...</div>`;
      };
      render();
      const timer = setInterval(() => {
        left--;
        if (left <= 0) {
          clearInterval(timer);
          el.remove();
          resolve();
        } else {
          render();
        }
      }, 1000);
    });
  }

  async function grabScreenFrame(delaySec = 0) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) {
      throw new Error('当前浏览器环境不支持网页截屏（请通过本机 http://127.0.0.1 或 HTTPS 打开）');
    }

    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { cursor: 'always' },
      audio: false,
    });

    try {
      const video = document.createElement('video');
      video.srcObject = stream;
      video.muted = true;
      video.playsInline = true;

      await new Promise((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error('无法读取屏幕视频流'));
      });
      await video.play();

      if (delaySec > 0) {
        await showCountdownOverlay(delaySec);
      }

      // Wait 2 animation frames so GPU delivers a valid non-black frame
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) {
        throw new Error('未能获取到有效屏幕画面');
      }

      const rawCanvas = document.createElement('canvas');
      rawCanvas.width = w;
      rawCanvas.height = h;
      const ctx = rawCanvas.getContext('2d');
      ctx.drawImage(video, 0, 0, w, h);
      return rawCanvas;
    } finally {
      // Stop screen sharing immediately so the browser banner disappears right away
      stream.getTracks().forEach((t) => {
        try { t.stop(); } catch {}
      });
    }
  }

  function openEditor(rawCanvas, opts) {
    const { targetHost, onUpload, onToast } = opts;

    const overlay = document.createElement('div');
    overlay.className = 'shot-overlay';
    overlay.innerHTML = `
      <div class="shot-topbar">
        <div class="shot-top-left">
          <span class="shot-badge">📷 截图编辑</span>
          <span class="shot-hint">拖动画布框选区域 · 支持红框/箭头/画笔标注 · Enter 上传到 ${targetHost || 'VPS'} · Esc 取消</span>
        </div>
        <div class="shot-top-right">
          <button type="button" class="shot-btn active" data-tool="crop" title="框选/调整裁剪区域">📐 框选</button>
          <button type="button" class="shot-btn" data-tool="rect" title="画矩形框标注">⬜ 矩形</button>
          <button type="button" class="shot-btn" data-tool="arrow" title="画箭头标注">➡️ 箭头</button>
          <button type="button" class="shot-btn" data-tool="pen" title="自由画笔标注">✏️ 画笔</button>
          <div class="shot-colors">
            <button type="button" class="shot-color active" data-color="#ff4d4f" style="background:#ff4d4f" title="红色"></button>
            <button type="button" class="shot-color" data-color="#faad14" style="background:#faad14" title="黄色"></button>
            <button type="button" class="shot-color" data-color="#52c41a" style="background:#52c41a" title="绿色"></button>
            <button type="button" class="shot-color" data-color="#4096ff" style="background:#4096ff" title="蓝色"></button>
          </div>
          <button type="button" class="shot-btn" data-act="undo" title="撤销上一步标注 (Ctrl+Z)">↩ 撤销</button>
          <button type="button" class="shot-btn" data-act="full" title="选中整张画面">🖼 全图</button>
          <div class="shot-sep"></div>
          <button type="button" class="shot-btn" data-act="copy" title="仅复制到系统剪贴板">📋 复制</button>
          <button type="button" class="shot-btn" data-act="save" title="下载 PNG 到本地">💾 保存</button>
          <button type="button" class="shot-btn primary" data-act="upload" title="上传到当前 VPS 并自动填入路径 (Enter)">✅ 上传到 VPS</button>
          <button type="button" class="shot-btn danger" data-act="cancel" title="取消 (Esc)">✕</button>
        </div>
      </div>
      <div class="shot-stage">
        <canvas class="shot-canvas"></canvas>
        <div class="shot-size-pill hidden"></div>
      </div>
    `;
    document.body.appendChild(overlay);

    const stage = overlay.querySelector('.shot-stage');
    const canvas = overlay.querySelector('.shot-canvas');
    const ctx = canvas.getContext('2d');
    const sizePill = overlay.querySelector('.shot-size-pill');

    const imgW = rawCanvas.width;
    const imgH = rawCanvas.height;

    let displayW = imgW;
    let displayH = imgH;
    let scale = 1; // raw / display

    let activeTool = 'crop'; // crop | rect | arrow | pen
    let activeColor = '#ff4d4f';
    let annotations = []; // { type, color, x1, y1, x2, y2, points } in raw image coordinates
    let crop = null; // { x, y, w, h } in raw image coordinates (null means full image)

    let dragging = false;
    let dragMode = ''; // 'new-crop' | 'move-crop' | 'resize-nw' ... | 'draw'
    let startRaw = { x: 0, y: 0 };
    let startCrop = null;
    let activeDraw = null;

    function fitCanvas() {
      const pad = 28;
      const availW = Math.max(200, stage.clientWidth - pad * 2);
      const availH = Math.max(150, stage.clientHeight - pad * 2);
      const ratio = Math.min(availW / imgW, availH / imgH, 1);
      displayW = Math.max(1, Math.round(imgW * ratio));
      displayH = Math.max(1, Math.round(imgH * ratio));
      scale = imgW / displayW;

      const dpr = window.devicePixelRatio || 1;
      canvas.style.width = `${displayW}px`;
      canvas.style.height = `${displayH}px`;
      canvas.width = Math.round(displayW * dpr);
      canvas.height = Math.round(displayH * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      render();
    }

    function clientToRaw(clientX, clientY) {
      const rect = canvas.getBoundingClientRect();
      const dx = Math.max(0, Math.min(displayW, clientX - rect.left));
      const dy = Math.max(0, Math.min(displayH, clientY - rect.top));
      return { x: dx * scale, y: dy * scale };
    }

    function drawArrow(c, x1, y1, x2, y2, lineWidth) {
      const headLen = Math.max(12, lineWidth * 4.2);
      const angle = Math.atan2(y2 - y1, x2 - x1);
      c.beginPath();
      c.moveTo(x1, y1);
      c.lineTo(x2, y2);
      c.stroke();

      c.beginPath();
      c.moveTo(x2, y2);
      c.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
      c.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
      c.closePath();
      c.fill();
    }

    function drawAnnotation(c, item, sFactor, offsetX = 0, offsetY = 0) {
      const lw = Math.max(2.5, 3.2 * sFactor);
      c.save();
      c.strokeStyle = item.color;
      c.fillStyle = item.color;
      c.lineWidth = lw;
      c.lineCap = 'round';
      c.lineJoin = 'round';

      if (item.type === 'rect') {
        const x = (Math.min(item.x1, item.x2) - offsetX) * sFactor;
        const y = (Math.min(item.y1, item.y2) - offsetY) * sFactor;
        const w = Math.abs(item.x2 - item.x1) * sFactor;
        const h = Math.abs(item.y2 - item.y1) * sFactor;
        c.strokeRect(x, y, w, h);
      } else if (item.type === 'arrow') {
        drawArrow(
          c,
          (item.x1 - offsetX) * sFactor,
          (item.y1 - offsetY) * sFactor,
          (item.x2 - offsetX) * sFactor,
          (item.y2 - offsetY) * sFactor,
          lw
        );
      } else if (item.type === 'pen' && item.points && item.points.length > 1) {
        c.beginPath();
        c.moveTo((item.points[0].x - offsetX) * sFactor, (item.points[0].y - offsetY) * sFactor);
        for (let i = 1; i < item.points.length; i++) {
          c.lineTo((item.points[i].x - offsetX) * sFactor, (item.points[i].y - offsetY) * sFactor);
        }
        c.stroke();
      }
      c.restore();
    }

    function getHandles(cRaw) {
      const x = cRaw.x / scale;
      const y = cRaw.y / scale;
      const w = cRaw.w / scale;
      const h = cRaw.h / scale;
      return [
        { name: 'nw', x: x, y: y },
        { name: 'ne', x: x + w, y: y },
        { name: 'sw', x: x, y: y + h },
        { name: 'se', x: x + w, y: y + h },
      ];
    }

    function hitTestCrop(rawPt) {
      if (!crop) return 'new-crop';
      const dx = rawPt.x / scale;
      const dy = rawPt.y / scale;
      const handles = getHandles(crop);
      for (const hd of handles) {
        if (Math.abs(dx - hd.x) <= 9 && Math.abs(dy - hd.y) <= 9) {
          return `resize-${hd.name}`;
        }
      }
      if (rawPt.x >= crop.x && rawPt.x <= crop.x + crop.w && rawPt.y >= crop.y && rawPt.y <= crop.y + crop.h) {
        return 'move-crop';
      }
      return 'new-crop';
    }

    function render() {
      ctx.clearRect(0, 0, displayW, displayH);
      ctx.drawImage(rawCanvas, 0, 0, displayW, displayH);

      const invScale = 1 / scale;
      for (const item of annotations) {
        drawAnnotation(ctx, item, invScale);
      }
      if (activeDraw) {
        drawAnnotation(ctx, activeDraw, invScale);
      }

      if (crop && crop.w > 2 && crop.h > 2) {
        const cx = crop.x / scale;
        const cy = crop.y / scale;
        const cw = crop.w / scale;
        const ch = crop.h / scale;

        // Darken outside region
        ctx.save();
        ctx.fillStyle = 'rgba(0, 0, 0, 0.56)';
        ctx.fillRect(0, 0, displayW, cy);
        ctx.fillRect(0, cy + ch, displayW, displayH - (cy + ch));
        ctx.fillRect(0, cy, cx, ch);
        ctx.fillRect(cx + cw, cy, displayW - (cx + cw), ch);

        // Selection border
        ctx.strokeStyle = '#3fb950';
        ctx.lineWidth = 2;
        ctx.strokeRect(cx, cy, cw, ch);

        // Corner handles
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#3fb950';
        ctx.lineWidth = 2;
        for (const hd of getHandles(crop)) {
          ctx.fillRect(hd.x - 4, hd.y - 4, 8, 8);
          ctx.strokeRect(hd.x - 4, hd.y - 4, 8, 8);
        }
        ctx.restore();

        sizePill.textContent = `${Math.round(crop.w)} × ${Math.round(crop.h)} px`;
        sizePill.classList.remove('hidden');
      } else {
        sizePill.textContent = `全图 ${imgW} × ${imgH} px（可拖动鼠标框选局部）`;
        sizePill.classList.remove('hidden');
      }
    }

    function exportCroppedBlob() {
      const rx = crop ? Math.max(0, Math.round(crop.x)) : 0;
      const ry = crop ? Math.max(0, Math.round(crop.y)) : 0;
      const rw = crop ? Math.min(imgW - rx, Math.max(1, Math.round(crop.w))) : imgW;
      const rh = crop ? Math.min(imgH - ry, Math.max(1, Math.round(crop.h))) : imgH;

      const out = document.createElement('canvas');
      out.width = rw;
      out.height = rh;
      const octx = out.getContext('2d');
      octx.drawImage(rawCanvas, rx, ry, rw, rh, 0, 0, rw, rh);

      for (const item of annotations) {
        drawAnnotation(octx, item, 1, rx, ry);
      }

      return new Promise((resolve, reject) => {
        out.toBlob((blob) => {
          if (blob) resolve(blob);
          else reject(new Error('导出 PNG 失败'));
        }, 'image/png');
      });
    }

    function close() {
      window.removeEventListener('resize', fitCanvas);
      window.removeEventListener('keydown', onKeyDown, true);
      overlay.remove();
    }

    // Mouse events
    canvas.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const pt = clientToRaw(e.clientX, e.clientY);
      dragging = true;
      startRaw = pt;

      if (activeTool === 'crop') {
        dragMode = hitTestCrop(pt);
        if (dragMode === 'new-crop') {
          crop = { x: pt.x, y: pt.y, w: 0, h: 0 };
        } else {
          startCrop = { ...crop };
        }
      } else {
        dragMode = 'draw';
        if (activeTool === 'pen') {
          activeDraw = { type: 'pen', color: activeColor, points: [pt] };
        } else {
          activeDraw = { type: activeTool, color: activeColor, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
        }
      }
      render();
    });

    window.addEventListener('mousemove', (e) => {
      if (!dragging) {
        if (activeTool === 'crop') {
          const pt = clientToRaw(e.clientX, e.clientY);
          const hit = hitTestCrop(pt);
          canvas.style.cursor =
            hit === 'move-crop' ? 'move' :
            hit === 'resize-nw' || hit === 'resize-se' ? 'nwse-resize' :
            hit === 'resize-ne' || hit === 'resize-sw' ? 'nesw-resize' : 'crosshair';
        } else {
          canvas.style.cursor = 'crosshair';
        }
        return;
      }

      const pt = clientToRaw(e.clientX, e.clientY);
      if (dragMode === 'new-crop') {
        crop = {
          x: Math.min(startRaw.x, pt.x),
          y: Math.min(startRaw.y, pt.y),
          w: Math.abs(pt.x - startRaw.x),
          h: Math.abs(pt.y - startRaw.y),
        };
      } else if (dragMode === 'move-crop' && startCrop) {
        const dx = pt.x - startRaw.x;
        const dy = pt.y - startRaw.y;
        crop = {
          x: Math.max(0, Math.min(imgW - startCrop.w, startCrop.x + dx)),
          y: Math.max(0, Math.min(imgH - startCrop.h, startCrop.y + dy)),
          w: startCrop.w,
          h: startCrop.h,
        };
      } else if (dragMode.startsWith('resize-') && startCrop) {
        let x1 = startCrop.x;
        let y1 = startCrop.y;
        let x2 = startCrop.x + startCrop.w;
        let y2 = startCrop.y + startCrop.h;
        if (dragMode.includes('n')) y1 = pt.y;
        if (dragMode.includes('s')) y2 = pt.y;
        if (dragMode.includes('w')) x1 = pt.x;
        if (dragMode.includes('e')) x2 = pt.x;
        crop = {
          x: Math.min(x1, x2),
          y: Math.min(y1, y2),
          w: Math.abs(x2 - x1),
          h: Math.abs(y2 - y1),
        };
      } else if (dragMode === 'draw' && activeDraw) {
        if (activeDraw.type === 'pen') {
          activeDraw.points.push(pt);
        } else {
          activeDraw.x2 = pt.x;
          activeDraw.y2 = pt.y;
        }
      }
      render();
    });

    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      if (dragMode === 'new-crop' && crop && (crop.w < 10 || crop.h < 10)) {
        crop = null; // Treat accidental tiny click as full image
      }
      if (dragMode === 'draw' && activeDraw) {
        annotations.push(activeDraw);
        activeDraw = null;
      }
      dragMode = '';
      render();
    });

    // Toolbar actions
    overlay.querySelectorAll('[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTool = btn.dataset.tool;
        overlay.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    overlay.querySelectorAll('[data-color]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeColor = btn.dataset.color;
        overlay.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    async function doUpload() {
      try {
        const blob = await exportCroppedBlob();
        const file = new File([blob], makeCaptureFileName(), { type: 'image/png' });
        close();
        // Also copy silently to clipboard as bonus convenience
        if (navigator.clipboard && window.ClipboardItem) {
          navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]).catch(() => {});
        }
        if (onUpload) onUpload(file);
      } catch (err) {
        if (onToast) onToast(`导出截图失败: ${err.message}`);
      }
    }

    async function doCopy() {
      try {
        const blob = await exportCroppedBlob();
        if (navigator.clipboard && window.ClipboardItem) {
          await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
          close();
          if (onToast) onToast('已复制截图到剪贴板（可在任意软件粘贴，或在终端按 Ctrl+V 上传）');
        } else {
          throw new Error('当前浏览器不支持写入剪贴板图片');
        }
      } catch (err) {
        if (onToast) onToast(`复制失败: ${err.message}`);
      }
    }

    async function doSave() {
      try {
        const blob = await exportCroppedBlob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = makeCaptureFileName();
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        if (onToast) onToast('已保存 PNG 到本地下载目录');
      } catch (err) {
        if (onToast) onToast(`保存失败: ${err.message}`);
      }
    }

    overlay.querySelectorAll('[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.dataset.act;
        if (act === 'undo') {
          annotations.pop();
          render();
        } else if (act === 'full') {
          crop = null;
          render();
        } else if (act === 'copy') {
          doCopy();
        } else if (act === 'save') {
          doSave();
        } else if (act === 'upload') {
          doUpload();
        } else if (act === 'cancel') {
          close();
        }
      });
    });

    function onKeyDown(e) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        close();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        doUpload();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.stopPropagation();
        annotations.pop();
        render();
      }
    }

    window.addEventListener('resize', fitCanvas);
    window.addEventListener('keydown', onKeyDown, true);
    fitCanvas();
  }

  window.PocketScreenshot = {
    async capture(opts = {}) {
      try {
        const rawCanvas = await grabScreenFrame(opts.delaySec || 0);
        openEditor(rawCanvas, opts);
      } catch (err) {
        if (err && (err.name === 'NotAllowedError' || err.name === 'AbortError')) {
          return; // User cancelled screen picker
        }
        if (opts.onToast) {
          opts.onToast(err.message || '截屏失败');
        }
      }
    },
  };
})();

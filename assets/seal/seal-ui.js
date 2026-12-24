/* 印务工坊交互控制层：连接提取工作台、本机印章夹、多格式文档交互画板与导出分享 */
(function () {
  'use strict';

  var Extract = window.SealExtractEngine;
  var DocEng = window.SealDocEngine;

  function $(id) { return document.getElementById(id); }
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  var toastTimer = null;
  function toast(msg, ms) {
    var el = $('appToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, ms || 2400);
  }

  /* ── 主题管理 ── */
  function initTheme() {
    var saved = '';
    try { saved = localStorage.getItem('seal_studio_theme') || ''; } catch (_) {}
    var dark = saved ? saved === 'dark' : (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    $('themeToggleBtn').addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme') === 'dark';
      var next = cur ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('seal_studio_theme', next); } catch (_) {}
    });
  }

  /* ── 顶栏步骤切换 ── */
  var currentStep = 'extract';
  function switchStep(step) {
    currentStep = step === 'stamp' ? 'stamp' : 'extract';
    var isExtract = currentStep === 'extract';
    $('tabBtnExtract').setAttribute('aria-selected', isExtract ? 'true' : 'false');
    $('tabBtnStamp').setAttribute('aria-selected', isExtract ? 'false' : 'true');
    $('panelExtract').classList.toggle('active', isExtract);
    $('panelStamp').classList.toggle('active', !isExtract);
    if (!isExtract && appState.doc) {
      requestAnimationFrame(function () { renderAllPageOverlays(); });
    }
  }

  /* ── 全局应用状态 ── */
  var extractState = {
    srcImageData: null,
    srcPdfBuffer: null,
    srcPdfPage: 1,
    srcPdfTotal: 1,
    colorMode: 'red',
    pickRgb: null,
    eyedropperArmed: false,
    sensitivity: 55,
    inkBoost: 68,
    rotationDeg: 0,
    outColorMode: 'std_red',
    customHex: '#DA251D',
    shadowNorm: true,
    repairText: true,
    roi: null,
    candidateIndex: 0,
    lastResult: null,
    brushMode: 'off', // 'off' | 'erase' | 'restore'
    brushRadius: 14,
    brushMask: null
  };

  var appState = {
    vault: [],
    selectedVaultId: '',
    doc: null,
    activePageIndex: 0,
    zoom: 1.0,
    stamps: [], // { id, kind:'seal'|'text', pageIndex, xMm, yMm, wMm, hMm, rotation, opacity, mottled, multiply, dataUrl, text, color, fontSizeMm }
    selectedStampId: '',
    seam: {
      enabled: false,
      side: 'right',
      padEdge: false,
      yPercent: 50,
      pageRange: '',
      widthMm: 42,
      heightMm: 42,
      opacity: 0.92,
      multiply: true,
      mottled: 0.04,
      sealDataUrl: ''
    },
    undoStack: [],
    redoStack: [],
    lastExport: null
  };

  function snapshotHistory() {
    appState.undoStack.push(JSON.stringify({
      stamps: appState.stamps,
      seam: appState.seam
    }));
    if (appState.undoStack.length > 40) appState.undoStack.shift();
    appState.redoStack = [];
    syncUndoRedoBtns();
  }

  function syncUndoRedoBtns() {
    $('btnUndo').disabled = appState.undoStack.length === 0;
    $('btnRedo').disabled = appState.redoStack.length === 0;
  }

  function doUndo() {
    if (!appState.undoStack.length) return;
    appState.redoStack.push(JSON.stringify({ stamps: appState.stamps, seam: appState.seam }));
    var prev = JSON.parse(appState.undoStack.pop());
    appState.stamps = prev.stamps || [];
    appState.seam = prev.seam || appState.seam;
    syncSeamUiFromState();
    syncUndoRedoBtns();
    renderAllPageOverlays();
    syncInspector();
  }

  function doRedo() {
    if (!appState.redoStack.length) return;
    appState.undoStack.push(JSON.stringify({ stamps: appState.stamps, seam: appState.seam }));
    var next = JSON.parse(appState.redoStack.pop());
    appState.stamps = next.stamps || [];
    appState.seam = next.seam || appState.seam;
    syncSeamUiFromState();
    syncUndoRedoBtns();
    renderAllPageOverlays();
    syncInspector();
  }

  /* ==================== 步骤一：提取工作台逻辑 ==================== */
  function loadCanvasIntoExtractor(canvas, labelText) {
    var sz = Extract.workSize(canvas.width, canvas.height);
    var srcC = $('srcCanvas');
    srcC.width = sz[0];
    srcC.height = sz[1];
    var ctx = srcC.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(canvas, 0, 0, sz[0], sz[1]);

    extractState.srcImageData = ctx.getImageData(0, 0, sz[0], sz[1]);
    extractState.roi = null;
    extractState.candidateIndex = 0;
    extractState.brushMask = null;
    $('roiRect').style.display = 'none';
    $('btnClearRoi').style.display = 'none';
    $('btnBrushReset').style.display = 'none';
    $('srcStageWrap').classList.add('has-image');
    $('srcActionRow').style.display = 'flex';
    $('srcMetaText').textContent = (labelText || '已载入') + ' · ' + sz[0] + '×' + sz[1] + ' px';

    runFullExtraction();
  }

  async function handleExtractFile(file) {
    if (!file) return;
    var name = file.name || '图像';
    var isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(name);
    try {
      if (isPdf) {
        toast('正在渲染 PDF 页面用于提取印章…');
        var buf = await file.arrayBuffer();
        extractState.srcPdfBuffer = buf;
        var res = await DocEng.renderSinglePdfPageToCanvas(buf, 1);
        extractState.srcPdfPage = res.pageNumber;
        extractState.srcPdfTotal = res.numPages;
        $('srcPdfPager').style.display = res.numPages > 1 ? 'flex' : 'none';
        $('srcPdfPageLabel').textContent = 'PDF 第 ' + res.pageNumber + ' / ' + res.numPages + ' 页';
        loadCanvasIntoExtractor(res.canvas, name + ' (P1)');
      } else {
        extractState.srcPdfBuffer = null;
        $('srcPdfPager').style.display = 'none';
        var url = await new Promise(function (resolve, reject) {
          var fr = new FileReader();
          fr.onload = function () { resolve(fr.result); };
          fr.onerror = function () { reject(new Error('读取图片失败')); };
          fr.readAsDataURL(file);
        });
        var img = new Image();
        await new Promise(function (resolve, reject) {
          img.onload = resolve;
          img.onerror = function () { reject(new Error('无法解码该图像文件')); };
          img.src = url;
        });
        loadCanvasIntoExtractor(img, name);
      }
    } catch (err) {
      toast('载入失败：' + (err.message || err));
    }
  }

  function runFullExtraction() {
    if (!extractState.srcImageData) return;
    var res = Extract.extract(extractState.srcImageData, {
      colorMode: extractState.colorMode,
      pickRgb: extractState.pickRgb,
      sensitivity: extractState.sensitivity,
      inkBoost: extractState.inkBoost,
      shadowNorm: extractState.shadowNorm,
      repairText: extractState.repairText,
      roi: extractState.roi,
      candidateIndex: extractState.candidateIndex,
      outColorMode: extractState.outColorMode,
      customHex: extractState.customHex,
      rotationDeg: extractState.rotationDeg,
      brushMask: null
    });

    extractState.lastResult = res;
    if (!res.ok) {
      $('outCanvas').style.display = 'none';
      $('outEmptyHint').style.display = 'block';
      $('outEmptyHint').textContent = res.reason || '未识别到印章墨迹';
      $('candidateBar').style.display = 'none';
      setExtractExportEnabled(false);
      $('extractStatStrip').innerHTML = '<span>未检出目标墨迹</span><span>可框选区域或调高灵敏度</span>';
      return;
    }

    extractState.brushMask = new Float32Array(res.cropWidth * res.cropHeight);
    $('btnBrushReset').style.display = 'none';
    paintExtractedToPreview(res.canvas, res.stats);
    renderCandidatePills(res.candidates, res.selectedCandidate);
    autoAdjustPresetAspect(res.canvas.width, res.canvas.height);
    setExtractExportEnabled(true);
  }

  /* 仅旋转 / 改色 / 涂抹笔刷时的极速重绘 (<8ms) */
  function runFastReRender() {
    var r = extractState.lastResult;
    if (!r || !r.ok) return;
    var t0 = performance.now();
    var fast = Extract.renderExtractedCanvas(r.cropAlpha, r.cropRgb, r.cropWidth, r.cropHeight, {
      outColorMode: extractState.outColorMode,
      customHex: extractState.customHex,
      rotationDeg: extractState.rotationDeg,
      brushMask: extractState.brushMask
    });
    r.canvas = fast.canvas;
    r.whiteCanvas = fast.whiteCanvas;
    r.unrotatedCanvas = fast.unrotatedCanvas;
    r.stats.width = fast.canvas.width;
    r.stats.height = fast.canvas.height;
    r.stats.ms = Math.max(1, Math.round(performance.now() - t0));
    paintExtractedToPreview(fast.canvas, r.stats);
  }

  function paintExtractedToPreview(canvas, stats) {
    var outC = $('outCanvas');
    outC.width = canvas.width;
    outC.height = canvas.height;
    var octx = outC.getContext('2d');
    octx.clearRect(0, 0, outC.width, outC.height);
    octx.drawImage(canvas, 0, 0);
    outC.style.display = 'block';
    $('outEmptyHint').style.display = 'none';
    $('extractStatStrip').innerHTML =
      '<span>尺寸：<strong>' + stats.width + ' × ' + stats.height + ' px</strong>（已自动紧贴裁边）</span>' +
      '<span>耗时 ' + stats.ms + ' ms</span>';
  }

  function renderCandidatePills(candidates, selectedIdx) {
    var bar = $('candidateBar');
    if (!candidates || candidates.length <= 1) {
      bar.style.display = 'none';
      bar.innerHTML = '';
      return;
    }
    bar.style.display = 'flex';
    var html = '<span class="card-sub" style="align-self:center;">检出多处印迹：</span>';
    candidates.forEach(function (c, i) {
      var cls = selectedIdx === i ? 'pill-btn active' : 'pill-btn';
      html += '<button type="button" class="' + cls + '" data-cand="' + i + '">印章 ' + (i + 1) + '</button>';
    });
    html += '<button type="button" class="' + (selectedIdx === -1 ? 'pill-btn active' : 'pill-btn') + '" data-cand="-1">保留全部</button>';
    bar.innerHTML = html;
  }

  function autoAdjustPresetAspect(pxW, pxH) {
    var ratio = pxW / Math.max(1, pxH);
    var sel = $('vaultSizePresetSelect');
    if (ratio > 1.75) {
      sel.value = 'sign_3616';
      $('vaultWidthMm').value = '36';
      $('vaultHeightMm').value = Math.max(10, Math.round(36 / ratio * 2) / 2);
    } else if (ratio > 1.22 && ratio <= 1.75) {
      sel.value = 'invoice_4030';
      $('vaultWidthMm').value = '40';
      $('vaultHeightMm').value = '30';
    } else if (Math.abs(ratio - 1) <= 0.18 && sel.value === 'sign_3616') {
      sel.value = 'official_42';
      $('vaultWidthMm').value = '42';
      $('vaultHeightMm').value = '42';
    }
  }

  function setExtractExportEnabled(on) {
    $('btnUseForStamp').disabled = !on;
    $('btnSaveVaultOnly').disabled = !on;
    $('btnDownloadTransPng').disabled = !on;
    $('btnDownloadWhitePng').disabled = !on;
  }

  /* 原图 ROI 框选与吸管取色交互 */
  function bindSourceCanvasInteractions() {
    var srcC = $('srcCanvas');
    var roiEl = $('roiRect');
    var dragging = false;
    var startPt = null;

    function toCanvasCoords(ev) {
      var rect = srcC.getBoundingClientRect();
      var kx = srcC.width / Math.max(1, rect.width);
      var ky = srcC.height / Math.max(1, rect.height);
      return {
        cx: clamp((ev.clientX - rect.left) * kx, 0, srcC.width),
        cy: clamp((ev.clientY - rect.top) * ky, 0, srcC.height),
        rx: clamp(ev.clientX - rect.left, 0, rect.width),
        ry: clamp(ev.clientY - rect.top, 0, rect.height),
        rw: rect.width,
        rh: rect.height
      };
    }

    srcC.addEventListener('pointerdown', function (ev) {
      if (!extractState.srcImageData) return;
      var pt = toCanvasCoords(ev);

      if (extractState.eyedropperArmed) {
        var px = clamp(Math.floor(pt.cx), 0, extractState.srcImageData.width - 1);
        var py = clamp(Math.floor(pt.cy), 0, extractState.srcImageData.height - 1);
        var idx = (py * extractState.srcImageData.width + px) * 4;
        var d = extractState.srcImageData.data;
        extractState.pickRgb = [d[idx], d[idx + 1], d[idx + 2]];
        extractState.colorMode = 'pick';
        extractState.eyedropperArmed = false;
        $('btnEyedropper').classList.remove('btn-primary');
        $('btnEyedropper').textContent = '吸管取色';
        document.querySelectorAll('#srcColorModeGroup .seg-btn').forEach(function (b) { b.classList.remove('active'); });
        toast('已按点选墨色重新提取');
        runFullExtraction();
        return;
      }

      dragging = true;
      startPt = pt;
      srcC.setPointerCapture(ev.pointerId);
      roiEl.style.left = pt.rx + 'px';
      roiEl.style.top = pt.ry + 'px';
      roiEl.style.width = '0px';
      roiEl.style.height = '0px';
      roiEl.style.display = 'block';
    });

    srcC.addEventListener('pointermove', function (ev) {
      if (!dragging || !startPt) return;
      var pt = toCanvasCoords(ev);
      var x0 = Math.min(startPt.rx, pt.rx), y0 = Math.min(startPt.ry, pt.ry);
      var w = Math.abs(pt.rx - startPt.rx), h = Math.abs(pt.ry - startPt.ry);
      roiEl.style.left = x0 + 'px';
      roiEl.style.top = y0 + 'px';
      roiEl.style.width = w + 'px';
      roiEl.style.height = h + 'px';
    });

    function finishRoi(ev) {
      if (!dragging || !startPt) return;
      dragging = false;
      var pt = toCanvasCoords(ev);
      var x0 = Math.min(startPt.cx, pt.cx), y0 = Math.min(startPt.cy, pt.cy);
      var cw = Math.abs(pt.cx - startPt.cx), ch = Math.abs(pt.cy - startPt.cy);
      if (cw < 16 || ch < 16) {
        if (!extractState.roi) roiEl.style.display = 'none';
        return;
      }
      extractState.roi = { x: x0, y: y0, w: cw, h: ch };
      extractState.candidateIndex = 0;
      $('btnClearRoi').style.display = 'inline-flex';
      runFullExtraction();
    }

    srcC.addEventListener('pointerup', finishRoi);
    srcC.addEventListener('pointercancel', function () { dragging = false; });
  }

  /* 结果预览画布上的橡皮擦 / 补回画笔（支持旋转后的逆变换坐标对齐） */
  function bindBrushInteractions() {
    var outC = $('outCanvas');
    var painting = false;

    function applyDab(ev) {
      var r = extractState.lastResult;
      if (!r || !r.ok || extractState.brushMode === 'off' || !extractState.brushMask) return;
      var rect = outC.getBoundingClientRect();
      var ox = (ev.clientX - rect.left) * (outC.width / Math.max(1, rect.width));
      var oy = (ev.clientY - rect.top) * (outC.height / Math.max(1, rect.height));

      // 从旋转后画布中心逆旋转回未旋转 cropAlpha 坐标
      var dx = ox - outC.width / 2;
      var dy = oy - outC.height / 2;
      var rad = -(extractState.rotationDeg || 0) * Math.PI / 180;
      var cos = Math.cos(rad), sin = Math.sin(rad);
      var ux = dx * cos - dy * sin + r.cropWidth / 2;
      var uy = dx * sin + dy * cos + r.cropHeight / 2;

      var radPx = Number(extractState.brushRadius) || 14;
      var r2 = radPx * radPx;
      var delta = extractState.brushMode === 'erase' ? -1 : 0.85;

      var x0 = Math.max(0, Math.floor(ux - radPx));
      var y0 = Math.max(0, Math.floor(uy - radPx));
      var x1 = Math.min(r.cropWidth - 1, Math.ceil(ux + radPx));
      var y1 = Math.min(r.cropHeight - 1, Math.ceil(uy + radPx));

      for (var y = y0; y <= y1; y++) {
        var row = y * r.cropWidth;
        for (var x = x0; x <= x1; x++) {
          var dist2 = (x - ux) * (x - ux) + (y - uy) * (y - uy);
          if (dist2 <= r2) {
            var falloff = 1 - dist2 / r2;
            var idx = row + x;
            extractState.brushMask[idx] = clamp(extractState.brushMask[idx] + delta * falloff, -1, 1);
          }
        }
      }
      $('btnBrushReset').style.display = 'inline-flex';
      runFastReRender();
    }

    outC.addEventListener('pointerdown', function (ev) {
      if (extractState.brushMode === 'off') return;
      painting = true;
      outC.setPointerCapture(ev.pointerId);
      applyDab(ev);
    });
    outC.addEventListener('pointermove', function (ev) {
      if (painting) applyDab(ev);
    });
    outC.addEventListener('pointerup', function () { painting = false; });
    outC.addEventListener('pointercancel', function () { painting = false; });
  }

  function setBrushMode(mode) {
    extractState.brushMode = mode;
    $('btnBrushOff').classList.toggle('btn-soft', mode === 'off');
    $('btnBrushErase').classList.toggle('btn-primary', mode === 'erase');
    $('btnBrushRestore').classList.toggle('btn-primary', mode === 'restore');
    $('brushSizeWrap').style.display = mode === 'off' ? 'none' : 'inline-flex';
    $('outCanvas').classList.toggle('brush-active', mode !== 'off');
  }

  /* ==================== 本机印章夹与步骤二文档盖章 ==================== */
  async function refreshVaultUi() {
    appState.vault = await DocEng.SealVault.list();
    $('topVaultCount').textContent = String(appState.vault.length);
    var grid = $('vaultListGrid');
    var empty = $('vaultEmptyTip');

    if (!appState.vault.length) {
      grid.innerHTML = '';
      empty.style.display = 'block';
      $('btnAddSelectedSealToPage').disabled = true;
      return;
    }
    empty.style.display = 'none';
    if (!appState.selectedVaultId || !appState.vault.some(function (v) { return v.id === appState.selectedVaultId; })) {
      appState.selectedVaultId = appState.vault[0].id;
    }
    var curSeal = getSelectedVaultSeal();
    if (curSeal && !appState.seam.sealDataUrl) {
      appState.seam.sealDataUrl = curSeal.dataUrl;
    }

    grid.innerHTML = appState.vault.map(function (v) {
      var sel = v.id === appState.selectedVaultId ? 'vault-item selected' : 'vault-item';
      var escName = String(v.name || '印章').replace(/[&<>"]/g, '');
      return (
        '<div class="' + sel + '" data-vid="' + v.id + '">' +
          '<button type="button" class="vault-del" data-vdel="' + v.id + '" title="从本机删除">×</button>' +
          '<div class="vault-thumb-wrap"><img src="' + v.dataUrl + '" alt="' + escName + '"></div>' +
          '<div class="vault-name">' + escName + '</div>' +
          '<div class="vault-size">' + v.widthMm + ' × ' + v.heightMm + ' mm</div>' +
        '</div>'
      );
    }).join('');

    $('btnAddSelectedSealToPage').disabled = !appState.doc;
  }

  function getSelectedVaultSeal() {
    return appState.vault.find(function (v) { return v.id === appState.selectedVaultId; }) || appState.vault[0] || null;
  }

  async function saveExtractedToVault(goStampStep) {
    var r = extractState.lastResult;
    if (!r || !r.ok || !r.canvas) return;
    var dataUrl = r.canvas.toDataURL('image/png');
    var name = ($('vaultSealNameInput').value || '').trim() || '提取公章';
    var wMm = clamp(Number($('vaultWidthMm').value) || 42, 4, 200);
    var hMm = clamp(Number($('vaultHeightMm').value) || 42, 4, 200);
    var preset = $('vaultSizePresetSelect').value || 'official_42';

    var saved = await DocEng.SealVault.save({
      name: name,
      dataUrl: dataUrl,
      widthMm: wMm,
      heightMm: hMm,
      preset: preset
    });
    appState.selectedVaultId = saved.id;
    appState.seam.sealDataUrl = saved.dataUrl;
    appState.seam.widthMm = saved.widthMm;
    appState.seam.heightMm = saved.heightMm;
    await refreshVaultUi();

    if (goStampStep) {
      switchStep('stamp');
      if (appState.doc) {
        placeSealOnActivePage(saved);
        toast('已将「' + saved.name + '」加盖到当前页，可拖动调整位置');
      } else {
        toast('印章已存入印章夹，请选择要盖章的 PDF / Word / 图片文件');
      }
    } else {
      toast('已存入本机印章夹（共 ' + appState.vault.length + ' 枚）');
    }
  }

  /* 在步骤二直接导入章图（若为白底 JPG 自动智能抠成透明底） */
  async function handleDirectSealImport(file) {
    if (!file) return;
    try {
      var url = await new Promise(function (res, rej) {
        var fr = new FileReader();
        fr.onload = function () { res(fr.result); };
        fr.onerror = rej;
        fr.readAsDataURL(file);
      });
      var img = new Image();
      await new Promise(function (res, rej) { img.onload = res; img.onerror = rej; img.src = url; });

      var c = document.createElement('canvas');
      var sz = Extract.workSize(img.naturalWidth || img.width, img.naturalHeight || img.height, 1200);
      c.width = sz[0]; c.height = sz[1];
      var ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, sz[0], sz[1]);
      var id = ctx.getImageData(0, 0, sz[0], sz[1]);

      // 检测四角是否已是透明底 PNG
      var d = id.data;
      var cornersAlpha = d[3] + d[(sz[0] - 1) * 4 + 3] + d[(sz[1] - 1) * sz[0] * 4 + 3];
      var finalUrl = c.toDataURL('image/png');
      if (cornersAlpha > 80) {
        var autoEx = Extract.extract(id, { colorMode: 'red', sensitivity: 55, inkBoost: 68, shadowNorm: true, repairText: true, outColorMode: 'original' });
        if (autoEx && autoEx.ok) {
          finalUrl = autoEx.canvas.toDataURL('image/png');
        }
      }

      var baseName = (file.name || '导入印章').replace(/\.[^.]+$/, '');
      var saved = await DocEng.SealVault.save({
        name: baseName,
        dataUrl: finalUrl,
        widthMm: 42,
        heightMm: 42,
        preset: 'official_42'
      });
      appState.selectedVaultId = saved.id;
      appState.seam.sealDataUrl = saved.dataUrl;
      await refreshVaultUi();
      toast('已导入印章「' + baseName + '」');
    } catch (err) {
      toast('导入章图失败：' + (err.message || err));
    }
  }

  /* ==================== 文档载入与工作区渲染 ==================== */
  async function handleDocFiles(fileList) {
    if (!fileList || !fileList.length) return;
    var first = fileList[0];
    var name = first.name || '';
    var isPdf = first.type === 'application/pdf' || /\.pdf$/i.test(name);
    var isDocx = /\.docx$/i.test(name) || first.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    var isLegacyDoc = /\.doc$/i.test(name) && !isDocx;

    if (isLegacyDoc) {
      toast('旧版 .doc 二进制格式请先另存为 .docx 或 PDF 后导入', 3600);
      return;
    }

    try {
      toast('正在本地解析文档…');
      $('rasterPagesHost').innerHTML = '';
      $('docxPagesHost').innerHTML = '';
      var docModel;
      if (isPdf) {
        $('docxPagesHost').style.display = 'none';
        $('docxPagesHost').innerHTML = '';
        docModel = await DocEng.loadPdfDocument(await first.arrayBuffer(), name);
      } else if (isDocx) {
        $('rasterPagesHost').style.display = 'none';
        $('rasterPagesHost').innerHTML = '';
        $('docEmptyDropzone').style.display = 'none';
        $('docxPagesHost').style.display = 'block';
        docModel = await DocEng.loadDocxDocument(await first.arrayBuffer(), name, $('docxPagesHost'));
      } else {
        $('docxPagesHost').style.display = 'none';
        $('docxPagesHost').innerHTML = '';
        docModel = await DocEng.loadImageDocuments(fileList);
      }

      mountDocumentModel(docModel);
      toast('已载入《' + docModel.fileName + '》（共 ' + docModel.pages.length + ' 页）');
    } catch (err) {
      toast('文档解析失败：' + (err.message || err), 3500);
    }
  }

  function mountDocumentModel(docModel) {
    appState.doc = docModel;
    appState.activePageIndex = 0;
    appState.stamps = [];
    appState.selectedStampId = '';
    appState.undoStack = [];
    appState.redoStack = [];
    syncUndoRedoBtns();

    $('docEmptyDropzone').style.display = 'none';
    $('docPageCountLabel').textContent = '共 ' + docModel.pages.length + ' 页';

    var fmtText = docModel.kind === 'pdf' ? 'PDF 文档' : (docModel.kind === 'docx' ? 'Word (.docx)' : '图像文档');
    $('docFormatBadge').textContent = fmtText + ' · ' + docModel.pages.length + ' 页';

    $('btnExportPrimaryPdf').disabled = false;
    $('btnExportScanPdf').disabled = false;
    $('btnExportImages').disabled = false;
    $('btnClearAllStamps').disabled = false;
    $('btnAddSelectedSealToPage').disabled = appState.vault.length === 0;

    var docxBtn = $('btnExportDocx');
    if (docModel.kind === 'docx') {
      docxBtn.style.display = 'inline-flex';
      docxBtn.disabled = false;
    } else {
      docxBtn.style.display = 'none';
      docxBtn.disabled = true;
    }

    // 计算自适应预览基准宽度
    var stageW = Math.max(310, Math.min(780, $('docStageScroll').clientWidth - 36));

    if (docModel.kind === 'docx') {
      $('rasterPagesHost').style.display = 'none';
      $('docxPagesHost').style.display = 'block';
      docModel.pages.forEach(function (pm, idx) {
        var sec = pm.domSection;
        pm.shellEl = sec;
        var oldOv = sec.querySelector('.stamp-overlay');
        if (oldOv) oldOv.remove();
        var ov = document.createElement('div');
        ov.className = 'stamp-overlay';
        ov.dataset.pageIndex = String(idx);
        bindPageOverlayEvents(ov, idx);
        sec.appendChild(ov);
        pm.overlayEl = ov;
      });
    } else {
      $('docxPagesHost').style.display = 'none';
      var host = $('rasterPagesHost');
      host.innerHTML = '';
      host.style.display = 'flex';

      docModel.pages.forEach(function (pm, idx) {
        var shell = document.createElement('div');
        shell.className = 'doc-page-shell';
        shell.dataset.pageIndex = String(idx);
        var baseW = stageW;
        var baseH = Math.round(baseW * (pm.heightMm / Math.max(1, pm.widthMm)));
        pm.basePxWidth = baseW;
        pm.basePxHeight = baseH;
        shell.style.width = Math.round(baseW * appState.zoom) + 'px';
        shell.style.height = Math.round(baseH * appState.zoom) + 'px';

        shell.appendChild(pm.canvas);
        var ov = document.createElement('div');
        ov.className = 'stamp-overlay';
        ov.dataset.pageIndex = String(idx);
        bindPageOverlayEvents(ov, idx);
        shell.appendChild(ov);

        host.appendChild(shell);
        pm.shellEl = shell;
        pm.overlayEl = ov;
      });
    }

    renderDocThumbnails();
    renderAllPageOverlays();
    syncInspector();
  }

  function applyZoom(newZoom) {
    appState.zoom = clamp(Math.round(newZoom * 100) / 100, 0.5, 2.0);
    $('docZoomLabel').textContent = Math.round(appState.zoom * 100) + '%';
    if (!appState.doc) return;

    appState.doc.pages.forEach(function (pm) {
      if (appState.doc.kind === 'docx' && pm.domSection) {
        pm.domSection.style.zoom = String(appState.zoom);
      } else if (pm.shellEl) {
        pm.shellEl.style.width = Math.round(pm.basePxWidth * appState.zoom) + 'px';
        pm.shellEl.style.height = Math.round(pm.basePxHeight * appState.zoom) + 'px';
      }
    });
    renderAllPageOverlays();
  }

  function renderDocThumbnails() {
    var list = $('docThumbList');
    if (!appState.doc) {
      list.innerHTML = '<span class="card-sub">载入文档后显示缩略图</span>';
      return;
    }
    list.innerHTML = appState.doc.pages.map(function (pm, idx) {
      var cls = idx === appState.activePageIndex ? 'page-thumb active' : 'page-thumb';
      return (
        '<div class="' + cls + '" data-pidx="' + idx + '">' +
          '<img src="' + pm.thumbDataUrl + '" alt="第 ' + (idx + 1) + ' 页">' +
          '<div><div style="font-weight:600; font-size:12.5px;">第 ' + (idx + 1) + ' 页</div>' +
          '<div class="card-sub">' + Math.round(pm.widthMm) + '×' + Math.round(pm.heightMm) + ' mm</div></div>' +
        '</div>'
      );
    }).join('');
  }

  function scrollToPage(idx) {
    if (!appState.doc) return;
    appState.activePageIndex = clamp(idx, 0, appState.doc.pages.length - 1);
    renderDocThumbnails();
    var pm = appState.doc.pages[appState.activePageIndex];
    if (pm && pm.shellEl) {
      pm.shellEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  /* ==================== 在页面上放置、拖拽、缩放、旋转印章与骑缝章 ==================== */
  function placeSealOnActivePage(vaultSeal) {
    if (!appState.doc) {
      toast('请先选择需要盖章的 PDF / Word / 图片文档');
      return;
    }
    var seal = vaultSeal || getSelectedVaultSeal();
    if (!seal) {
      toast('请先在步骤一提取印章，或导入一张印章图');
      return;
    }
    snapshotHistory();
    var pIdx = clamp(appState.activePageIndex, 0, appState.doc.pages.length - 1);
    var pm = appState.doc.pages[pIdx];
    var wMm = Number(seal.widthMm) || 42;
    var hMm = Number(seal.heightMm) || 42;

    // 默认放到页面中下部偏右或错开已有印章的位置（常见合同落款区）
    var samePageCount = appState.stamps.filter(function (s) { return s.pageIndex === pIdx; }).length;
    var offsetMm = (samePageCount % 5) * 8;
    var xMm = clamp(pm.widthMm * 0.56 - wMm / 2 + offsetMm, 4, Math.max(4, pm.widthMm - wMm - 4));
    var yMm = clamp(pm.heightMm * 0.66 - hMm / 2 + offsetMm, 4, Math.max(4, pm.heightMm - hMm - 4));

    var stamp = {
      id: 'st_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      kind: 'seal',
      name: seal.name || '公章',
      pageIndex: pIdx,
      xMm: xMm,
      yMm: yMm,
      wMm: wMm,
      hMm: hMm,
      aspect: wMm / Math.max(0.1, hMm),
      rotation: 0,
      opacity: 0.92,
      mottled: 0.04,
      multiply: true,
      dataUrl: seal.dataUrl
    };
    appState.stamps.push(stamp);
    appState.selectedStampId = stamp.id;
    renderAllPageOverlays();
    syncInspector();
  }

  function addTextOrDateAnnotation(isDate) {
    if (!appState.doc) {
      toast('请先载入需要签署的文档');
      return;
    }
    var now = new Date();
    var defStr = isDate
      ? (now.getFullYear() + '年' + (now.getMonth() + 1) + '月' + now.getDate() + '日')
      : '请在此右侧属性栏修改合同文字';

    snapshotHistory();
    var pIdx = clamp(appState.activePageIndex, 0, appState.doc.pages.length - 1);
    var pm = appState.doc.pages[pIdx];
    var wMm = isDate ? 44 : 76;
    var hMm = 9;
    var stamp = {
      id: 'txt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      kind: 'text',
      name: isDate ? '签署日期' : '合同文字',
      pageIndex: pIdx,
      xMm: clamp(pm.widthMm * 0.52, 6, Math.max(6, pm.widthMm - wMm - 6)),
      yMm: clamp(pm.heightMm * 0.78, 6, Math.max(6, pm.heightMm - hMm - 6)),
      wMm: wMm,
      hMm: hMm,
      aspect: wMm / hMm,
      rotation: 0,
      opacity: 0.96,
      mottled: 0,
      multiply: false,
      text: defStr,
      color: '#1b1d21',
      fontSizeMm: 4.2
    };
    appState.stamps.push(stamp);
    appState.selectedStampId = stamp.id;
    renderAllPageOverlays();
    syncInspector();
    if (!isDate) {
      setTimeout(function () { $('selTextContent').focus(); $('selTextContent').select(); }, 50);
    }
  }

  function bindPageOverlayEvents(ov, pageIdx) {
    ov.addEventListener('pointerdown', function (ev) {
      if (ev.target === ov) {
        appState.activePageIndex = pageIdx;
        appState.selectedStampId = '';
        renderDocThumbnails();
        renderAllPageOverlays();
        syncInspector();
      }
    });
  }

  function renderAllPageOverlays() {
    if (!appState.doc) return;
    var curSeal = getSelectedVaultSeal();
    if (appState.seam.enabled && !appState.seam.sealDataUrl && curSeal) {
      appState.seam.sealDataUrl = curSeal.dataUrl;
    }
    var seamSlices = DocEng.computeSeamSlices(appState.seam, appState.doc.pages);

    appState.doc.pages.forEach(function (pm, pIdx) {
      var ov = pm.overlayEl;
      if (!ov) return;
      ov.innerHTML = '';

      var rectW = ov.clientWidth || pm.shellEl.offsetWidth || Math.round(pm.widthMm * 3.78);
      var rectH = ov.clientHeight || pm.shellEl.offsetHeight || Math.round(pm.heightMm * 3.78);
      var pxPerMmX = rectW / Math.max(1, pm.widthMm);
      var pxPerMmY = rectH / Math.max(1, pm.heightMm);

      // 1. 渲染本页普通印章与文字项
      var pageStamps = appState.stamps.filter(function (s) { return s.pageIndex === pIdx; });
      pageStamps.forEach(function (st) {
        var node = document.createElement('div');
        node.className = 'stamp-node' +
          (st.id === appState.selectedStampId ? ' selected' : '') +
          (st.multiply && st.kind !== 'text' ? ' multiply-on' : '');
        node.style.left = (st.xMm * pxPerMmX) + 'px';
        node.style.top = (st.yMm * pxPerMmY) + 'px';
        node.style.width = (st.wMm * pxPerMmX) + 'px';
        node.style.height = (st.hMm * pxPerMmY) + 'px';
        node.style.transform = 'rotate(' + (st.rotation || 0) + 'deg)';
        node.style.opacity = String(clamp(st.opacity == null ? 0.92 : st.opacity, 0.15, 1));

        if (st.kind === 'text') {
          var tb = document.createElement('div');
          tb.className = 'stamp-text-box';
          tb.style.fontSize = Math.max(10, (st.fontSizeMm || 4.2) * pxPerMmY) + 'px';
          tb.style.color = st.color || '#1b1d21';
          tb.style.fontFamily = '"Songti SC", "PingFang SC", serif';
          tb.textContent = st.text || '';
          node.appendChild(tb);
        } else {
          var img = document.createElement('img');
          img.src = st.dataUrl;
          img.alt = st.name || '印章';
          img.draggable = false;
          node.appendChild(img);
        }

        var hScale = document.createElement('div');
        hScale.className = 'stamp-handle-scale';
        hScale.title = '拖动等比缩放物理尺寸';

        var hRot = document.createElement('div');
        hRot.className = 'stamp-handle-rot';
        hRot.title = '拖动自由旋转角度';

        var hDel = document.createElement('button');
        hDel.type = 'button';
        hDel.className = 'stamp-handle-del';
        hDel.textContent = '×';
        hDel.title = '删除';

        var tip = document.createElement('div');
        tip.className = 'stamp-size-tip';
        tip.textContent = st.wMm.toFixed(1) + '×' + st.hMm.toFixed(1) + ' mm · ' + Math.round(st.rotation || 0) + '°';

        node.appendChild(hScale);
        node.appendChild(hRot);
        node.appendChild(hDel);
        node.appendChild(tip);

        bindStampNodeGestures(node, hScale, hRot, hDel, tip, st, pm, ov);
        ov.appendChild(node);
      });

      // 2. 渲染跨页骑缝章切片（支持直接在页边上下拖动联动全书）
      var pageSeams = seamSlices.filter(function (sl) { return sl.pageIndex === pIdx; });
      pageSeams.forEach(function (sl) {
        var sNode = document.createElement('div');
        sNode.className = 'seam-slice-node' + (sl.multiply ? ' multiply-on' : '');
        sNode.title = '跨页骑缝章（第 ' + (sl.orderIndex + 1) + '/' + sl.totalSlices + ' 切片，上下拖动可调整垂直位置）';
        sNode.style.left = (sl.xMm * pxPerMmX) + 'px';
        sNode.style.top = (sl.yMm * pxPerMmY) + 'px';
        sNode.style.width = Math.max(4, sl.wMm * pxPerMmX) + 'px';
        sNode.style.height = (sl.hMm * pxPerMmY) + 'px';
        sNode.style.opacity = String(sl.opacity);

        var sc = document.createElement('canvas');
        sNode.appendChild(sc);
        DocEng.renderStampBoxToCanvas(sl, 8).then(function (r) {
          sc.width = r.canvas.width;
          sc.height = r.canvas.height;
          sc.getContext('2d').drawImage(r.canvas, 0, 0);
        });

        bindSeamSliceDrag(sNode, pm, ov);
        ov.appendChild(sNode);
      });
    });
  }

  function bindStampNodeGestures(node, hScale, hRot, hDel, tip, st, pm, ov) {
    hDel.addEventListener('pointerdown', function (ev) {
      ev.stopPropagation();
      snapshotHistory();
      appState.stamps = appState.stamps.filter(function (x) { return x.id !== st.id; });
      if (appState.selectedStampId === st.id) appState.selectedStampId = '';
      renderAllPageOverlays();
      syncInspector();
    });

    // 拖动位置
    node.addEventListener('pointerdown', function (ev) {
      if (ev.target === hScale || ev.target === hRot || ev.target === hDel) return;
      ev.stopPropagation();
      appState.activePageIndex = st.pageIndex;
      if (appState.selectedStampId !== st.id) {
        appState.selectedStampId = st.id;
        renderDocThumbnails();
        renderAllPageOverlays();
        syncInspector();
        return;
      }

      snapshotHistory();
      var rect = ov.getBoundingClientRect();
      var mmPerPxX = pm.widthMm / Math.max(1, rect.width);
      var mmPerPxY = pm.heightMm / Math.max(1, rect.height);
      var startX = ev.clientX, startY = ev.clientY;
      var origXMm = st.xMm, origYMm = st.yMm;
      node.setPointerCapture(ev.pointerId);

      function onMove(e) {
        var dxMm = (e.clientX - startX) * mmPerPxX;
        var dyMm = (e.clientY - startY) * mmPerPxY;
        st.xMm = clamp(origXMm + dxMm, -st.wMm * 0.45, pm.widthMm - st.wMm * 0.55);
        st.yMm = clamp(origYMm + dyMm, -st.hMm * 0.45, pm.heightMm - st.hMm * 0.55);
        node.style.left = (st.xMm / mmPerPxX) + 'px';
        node.style.top = (st.yMm / mmPerPxY) + 'px';
      }
      function onUp() {
        node.removeEventListener('pointermove', onMove);
        node.removeEventListener('pointerup', onUp);
      }
      node.addEventListener('pointermove', onMove);
      node.addEventListener('pointerup', onUp);
    });

    // 等比缩放手柄
    hScale.addEventListener('pointerdown', function (ev) {
      ev.stopPropagation();
      snapshotHistory();
      var rect = ov.getBoundingClientRect();
      var mmPerPxX = pm.widthMm / Math.max(1, rect.width);
      var startX = ev.clientX;
      var origW = st.wMm;
      var aspect = st.aspect || (st.wMm / Math.max(0.1, st.hMm));
      hScale.setPointerCapture(ev.pointerId);

      function onMove(e) {
        var deltaMm = (e.clientX - startX) * mmPerPxX;
        var nextW = clamp(Math.round((origW + deltaMm) * 2) / 2, 6, pm.widthMm);
        st.wMm = nextW;
        st.hMm = Math.round((nextW / aspect) * 2) / 2;
        if (st.kind === 'text') {
          st.fontSizeMm = Math.max(2.4, Math.round(st.hMm * 0.46 * 10) / 10);
        }
        node.style.width = (st.wMm / mmPerPxX) + 'px';
        node.style.height = (st.hMm * (rect.height / pm.heightMm)) + 'px';
        tip.textContent = st.wMm.toFixed(1) + '×' + st.hMm.toFixed(1) + ' mm · ' + Math.round(st.rotation || 0) + '°';
        syncInspector();
      }
      function onUp() {
        hScale.removeEventListener('pointermove', onMove);
        hScale.removeEventListener('pointerup', onUp);
        renderAllPageOverlays();
      }
      hScale.addEventListener('pointermove', onMove);
      hScale.addEventListener('pointerup', onUp);
    });

    // 旋转手柄
    hRot.addEventListener('pointerdown', function (ev) {
      ev.stopPropagation();
      snapshotHistory();
      var nRect = node.getBoundingClientRect();
      var cx = nRect.left + nRect.width / 2;
      var cy = nRect.top + nRect.height / 2;
      hRot.setPointerCapture(ev.pointerId);

      function onMove(e) {
        var ang = Math.atan2(e.clientY - cy, e.clientX - cx) * 180 / Math.PI + 90;
        if (ang > 180) ang -= 360;
        st.rotation = Math.round(ang);
        node.style.transform = 'rotate(' + st.rotation + 'deg)';
        tip.textContent = st.wMm.toFixed(1) + '×' + st.hMm.toFixed(1) + ' mm · ' + st.rotation + '°';
        syncInspector();
      }
      function onUp() {
        hRot.removeEventListener('pointermove', onMove);
        hRot.removeEventListener('pointerup', onUp);
      }
      hRot.addEventListener('pointermove', onMove);
      hRot.addEventListener('pointerup', onUp);
    });
  }

  function bindSeamSliceDrag(sNode, pm, ov) {
    sNode.addEventListener('pointerdown', function (ev) {
      ev.stopPropagation();
      snapshotHistory();
      var rect = ov.getBoundingClientRect();
      sNode.setPointerCapture(ev.pointerId);

      function onMove(e) {
        var pct = clamp(Math.round(((e.clientY - rect.top) / Math.max(1, rect.height)) * 100), 10, 90);
        appState.seam.yPercent = pct;
        $('seamYRange').value = String(pct);
        $('seamYVal').textContent = pct + '%';
        sNode.style.top = clamp(e.clientY - rect.top - sNode.offsetHeight / 2, 0, rect.height - sNode.offsetHeight) + 'px';
      }
      function onUp() {
        sNode.removeEventListener('pointermove', onMove);
        sNode.removeEventListener('pointerup', onUp);
        renderAllPageOverlays();
      }
      sNode.addEventListener('pointermove', onMove);
      sNode.addEventListener('pointerup', onUp);
    });
  }

  /* ==================== 右栏属性检查器与骑缝章同步 ==================== */
  function getSelectedStamp() {
    return appState.stamps.find(function (s) { return s.id === appState.selectedStampId; }) || null;
  }

  function syncInspector() {
    var st = getSelectedStamp();
    if (!st) {
      $('selStampBadge').textContent = '未选中';
      $('noSelHint').style.display = 'block';
      $('stampInspectorControls').style.display = 'none';
      return;
    }
    $('selStampBadge').textContent = (st.name || '印章') + ' (第' + (st.pageIndex + 1) + '页)';
    $('noSelHint').style.display = 'none';
    $('stampInspectorControls').style.display = 'block';

    var isText = st.kind === 'text';
    $('textEditRow').style.display = isText ? 'block' : 'none';
    $('selSealOnlyOpts').style.display = isText ? 'none' : 'block';
    if (isText) {
      $('selTextContent').value = st.text || '';
    }

    $('selPresetSize').value = 'custom';
    $('selWMm').value = String(st.wMm);
    $('selHMm').value = String(st.hMm);
    $('selRotRange').value = String(Math.round(st.rotation || 0));
    $('selRotVal').textContent = Math.round(st.rotation || 0) + '°';

    var opPct = Math.round((st.opacity == null ? 0.92 : st.opacity) * 100);
    $('selOpacityRange').value = String(opPct);
    $('selOpacityVal').textContent = opPct + '%';

    var motPct = Math.round((st.mottled || 0) * 100);
    $('selMottledRange').value = String(motPct);
    $('selMottledVal').textContent = motPct + '%';
    $('selMultiplyChk').checked = st.multiply !== false;
  }

  function syncSeamUiFromState() {
    $('chkSeamEnable').checked = !!appState.seam.enabled;
    $('seamControlsWrap').style.display = appState.seam.enabled ? 'block' : 'none';
    $('seamSideSelect').value = appState.seam.side || 'right';
    $('seamPadModeSelect').value = appState.seam.padEdge ? '1' : '0';
    $('seamYRange').value = String(appState.seam.yPercent || 50);
    $('seamYVal').textContent = (appState.seam.yPercent || 50) + '%';
    $('seamPageRangeInput').value = appState.seam.pageRange || '';
  }

  /* ==================== 文件下载与手机微信兼容分享弹窗 ==================== */
  function triggerDownloadAndModal(blob, fileName, previewDataUrl, titleText) {
    appState.lastExport = { blob: blob, fileName: fileName };

    // 1. 触发标准浏览器下载
    var blobUrl = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = blobUrl;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(blobUrl); }, 60000);

    // 2. 展示导出成功面板（兼顾微信内置浏览器拦截 <a download> 时的系统分享与长按保存）
    var isWeChat = /MicroMessenger/i.test(navigator.userAgent || '');
    $('exportModalTitle').textContent = titleText || '文件已生成';

    var tips = '已生成 <strong>' + fileName.replace(/[&<>"]/g, '') + '</strong> 并触发本地保存。';
    if (previewDataUrl) {
      tips += ' 在手机或微信内也可直接<strong>长按下方图片</strong>保存或转发。';
    } else if (isWeChat) {
      tips += '<br>提示：若微信内置浏览器拦截文档下载，请点击下方「调用系统分享」，或点右上角 ⋯ 选择「在默认浏览器打开」。';
    }
    $('exportModalBody').innerHTML = tips;

    var imgEl = $('exportModalImg');
    if (previewDataUrl) {
      imgEl.src = previewDataUrl;
      imgEl.style.display = 'block';
    } else {
      imgEl.style.display = 'none';
      imgEl.removeAttribute('src');
    }

    var shareBtn = $('btnModalShare');
    var canShareFile = false;
    try {
      var testFile = new File([blob], fileName, { type: blob.type || 'application/octet-stream' });
      canShareFile = !!(navigator.canShare && navigator.canShare({ files: [testFile] }));
    } catch (_) {}
    shareBtn.style.display = canShareFile ? 'inline-flex' : 'none';

    $('exportModal').classList.add('open');
  }

  /* ==================== 事件绑定汇总 ==================== */
  function bindAllEvents() {
    initTheme();

    // 顶栏导航
    $('tabBtnExtract').addEventListener('click', function () { switchStep('extract'); });
    $('tabBtnStamp').addEventListener('click', function () { switchStep('stamp'); });
    $('topVaultBtn').addEventListener('click', function () { switchStep('stamp'); });
    $('btnGoExtractStep').addEventListener('click', function () { switchStep('extract'); });

    // 步骤一：上传、拖拽、粘贴、示例图与 PDF 翻页
    $('btnPickSrc').addEventListener('click', function () { $('srcFileInput').click(); });
    $('srcFileInput').addEventListener('change', function (e) {
      if (e.target.files && e.target.files[0]) handleExtractFile(e.target.files[0]);
      e.target.value = '';
    });

    var sDrop = $('srcDropzone');
    ['dragenter', 'dragover'].forEach(function (evName) {
      sDrop.addEventListener(evName, function (e) { e.preventDefault(); sDrop.classList.add('dragover'); });
    });
    ['dragleave', 'drop'].forEach(function (evName) {
      sDrop.addEventListener(evName, function (e) { e.preventDefault(); sDrop.classList.remove('dragover'); });
    });
    sDrop.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        handleExtractFile(e.dataTransfer.files[0]);
      }
    });

    // 全局剪贴板 Ctrl+V 粘贴截图抠章
    window.addEventListener('paste', function (e) {
      if (currentStep !== 'extract') return;
      var items = (e.clipboardData && e.clipboardData.items) || [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image/') === 0) {
          var f = items[i].getAsFile();
          if (f) {
            handleExtractFile(f);
            toast('已载入剪贴板图片');
            break;
          }
        }
      }
    });

    $('btnLoadDemoImg').addEventListener('click', function () {
      extractState.srcPdfBuffer = null;
      $('srcPdfPager').style.display = 'none';
      // 示例图故意倾斜 -24°，自动预设 +24° 演示一键摆正效果
      extractState.rotationDeg = 24;
      $('rotExtractRange').value = '24';
      $('rotExtractVal').textContent = '24°';
      $('vaultSealNameInput').value = '示例合同专用章';
      var demoC = Extract.buildDemoPhotoCanvas();
      loadCanvasIntoExtractor(demoC, '内置斜拍阴影示例样张');
      toast('已载入斜拍压黑字示例图并自动摆正');
    });

    async function turnSrcPdfPage(delta) {
      if (!extractState.srcPdfBuffer) return;
      var nextP = clamp(extractState.srcPdfPage + delta, 1, extractState.srcPdfTotal);
      if (nextP === extractState.srcPdfPage) return;
      var res = await DocEng.renderSinglePdfPageToCanvas(extractState.srcPdfBuffer, nextP);
      extractState.srcPdfPage = res.pageNumber;
      $('srcPdfPageLabel').textContent = 'PDF 第 ' + res.pageNumber + ' / ' + res.numPages + ' 页';
      loadCanvasIntoExtractor(res.canvas, 'PDF 第 ' + res.pageNumber + ' 页');
    }
    $('srcPdfPrev').addEventListener('click', function () { turnSrcPdfPage(-1); });
    $('srcPdfNext').addEventListener('click', function () { turnSrcPdfPage(1); });

    $('btnEyedropper').addEventListener('click', function () {
      extractState.eyedropperArmed = !extractState.eyedropperArmed;
      $('btnEyedropper').classList.toggle('btn-primary', extractState.eyedropperArmed);
      $('btnEyedropper').textContent = extractState.eyedropperArmed ? '请点击原图墨迹…' : '吸管取色';
    });

    $('btnClearRoi').addEventListener('click', function () {
      extractState.roi = null;
      $('roiRect').style.display = 'none';
      $('btnClearRoi').style.display = 'none';
      runFullExtraction();
    });

    bindSourceCanvasInteractions();
    bindBrushInteractions();

    // 预览背景切换
    $('previewBgGroup').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-bg]');
      if (!btn) return;
      var bg = btn.dataset.bg;
      document.querySelectorAll('#previewBgGroup .pill-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      var stg = $('outCheckerStage');
      stg.classList.remove('bg-white', 'bg-text');
      if (bg === 'white') stg.classList.add('bg-white');
      if (bg === 'text') stg.classList.add('bg-text');
    });

    // 多印章候选切换
    $('candidateBar').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-cand]');
      if (!btn) return;
      extractState.candidateIndex = parseInt(btn.dataset.cand, 10);
      runFullExtraction();
    });

    // 橡皮擦 / 恢复笔
    $('btnBrushOff').addEventListener('click', function () { setBrushMode('off'); });
    $('btnBrushErase').addEventListener('click', function () { setBrushMode('erase'); });
    $('btnBrushRestore').addEventListener('click', function () { setBrushMode('restore'); });
    $('brushRadiusRange').addEventListener('input', function (e) { extractState.brushRadius = Number(e.target.value); });
    $('btnBrushReset').addEventListener('click', function () {
      if (extractState.brushMask) extractState.brushMask.fill(0);
      $('btnBrushReset').style.display = 'none';
      runFastReRender();
    });

    // 提取调参控件
    $('srcColorModeGroup').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-cmode]');
      if (!btn) return;
      extractState.colorMode = btn.dataset.cmode;
      document.querySelectorAll('#srcColorModeGroup .seg-btn').forEach(function (b) { b.classList.toggle('active', b === btn); });
      if (extractState.colorMode === 'blue') selectOutColor('blue', '财务海蓝 #1D4ED8');
      else if (extractState.colorMode === 'purple') selectOutColor('purple', '专用章紫 #6D28D9');
      else if (extractState.colorMode === 'dark') selectOutColor('dark', '签字碳黑 #14181F');
      else selectOutColor('std_red', '标准印模红 #DA251D');
      runFullExtraction();
    });

    $('sensRange').addEventListener('input', function (e) {
      extractState.sensitivity = Number(e.target.value);
      $('sensVal').textContent = String(extractState.sensitivity);
      runFullExtraction();
    });

    $('boostRange').addEventListener('input', function (e) {
      extractState.inkBoost = Number(e.target.value);
      $('boostVal').textContent = String(extractState.inkBoost);
      runFullExtraction();
    });

    $('rotExtractRange').addEventListener('input', function (e) {
      extractState.rotationDeg = Number(e.target.value);
      $('rotExtractVal').textContent = extractState.rotationDeg + '°';
      runFastReRender();
    });

    function stepExtractRot(delta, reset) {
      var next = reset ? 0 : (extractState.rotationDeg + delta);
      if (next > 180) next -= 360;
      if (next < -180) next += 360;
      extractState.rotationDeg = next;
      $('rotExtractRange').value = String(next);
      $('rotExtractVal').textContent = next + '°';
      runFastReRender();
    }
    $('btnRotLeft90').addEventListener('click', function () { stepExtractRot(-90, false); });
    $('btnRotZero').addEventListener('click', function () { stepExtractRot(0, true); });
    $('btnRotRight90').addEventListener('click', function () { stepExtractRot(90, false); });

    function selectOutColor(mode, label) {
      extractState.outColorMode = mode;
      $('outColorName').textContent = label || mode;
      document.querySelectorAll('#outColorSwatches [data-ocolor]').forEach(function (el) {
        el.classList.toggle('active', el.dataset.ocolor === mode);
      });
    }

    $('outColorSwatches').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-ocolor]');
      if (!btn) return;
      selectOutColor(btn.dataset.ocolor, btn.dataset.label);
      runFastReRender();
    });

    $('customOutColorPicker').addEventListener('input', function (e) {
      extractState.customHex = e.target.value;
      selectOutColor('custom', '自定义 ' + e.target.value.toUpperCase());
      runFastReRender();
    });

    $('chkShadowNorm').addEventListener('change', function (e) {
      extractState.shadowNorm = e.target.checked;
      runFullExtraction();
    });
    $('chkRepairText').addEventListener('change', function (e) {
      extractState.repairText = e.target.checked;
      runFullExtraction();
    });

    $('btnResetExtractParams').addEventListener('click', function () {
      extractState.sensitivity = 55;
      extractState.inkBoost = 68;
      extractState.rotationDeg = 0;
      extractState.shadowNorm = true;
      extractState.repairText = true;
      extractState.roi = null;
      $('sensRange').value = '55'; $('sensVal').textContent = '55';
      $('boostRange').value = '68'; $('boostVal').textContent = '68';
      $('rotExtractRange').value = '0'; $('rotExtractVal').textContent = '0°';
      $('chkShadowNorm').checked = true;
      $('chkRepairText').checked = true;
      $('roiRect').style.display = 'none';
      $('btnClearRoi').style.display = 'none';
      selectOutColor('std_red', '标准印模红 #DA251D');
      runFullExtraction();
    });

    $('vaultSizePresetSelect').addEventListener('change', function (e) {
      var p = DocEng.SIZE_PRESETS[e.target.value];
      if (p && e.target.value !== 'custom') {
        $('vaultWidthMm').value = String(p.w);
        $('vaultHeightMm').value = String(p.h);
      }
    });

    // 步骤一导出与入库按钮
    $('btnUseForStamp').addEventListener('click', function () { saveExtractedToVault(true); });
    $('btnSaveVaultOnly').addEventListener('click', function () { saveExtractedToVault(false); });

    $('btnDownloadTransPng').addEventListener('click', function () {
      var r = extractState.lastResult;
      if (!r || !r.ok) return;
      var url = r.canvas.toDataURL('image/png');
      r.canvas.toBlob(function (blob) {
        var nm = (($('vaultSealNameInput').value || '').trim() || '透明印章') + '_透明底.png';
        triggerDownloadAndModal(blob, nm, url, '透明底印章已导出');
      }, 'image/png');
    });

    $('btnDownloadWhitePng').addEventListener('click', function () {
      var r = extractState.lastResult;
      if (!r || !r.ok) return;
      var url = r.whiteCanvas.toDataURL('image/png');
      r.whiteCanvas.toBlob(function (blob) {
        var nm = (($('vaultSealNameInput').value || '').trim() || '白底印章') + '_白底.png';
        triggerDownloadAndModal(blob, nm, url, '白底印章已导出');
      }, 'image/png');
    });

    // ==================== 步骤二：印章夹、文档载入与盖章绑定 ====================
    $('btnImportSealPng').addEventListener('click', function () { $('directSealFileInput').click(); });
    $('directSealFileInput').addEventListener('change', function (e) {
      if (e.target.files && e.target.files[0]) handleDirectSealImport(e.target.files[0]);
      e.target.value = '';
    });

    $('vaultListGrid').addEventListener('click', function (e) {
      var delBtn = e.target.closest('[data-vdel]');
      if (delBtn) {
        e.stopPropagation();
        DocEng.SealVault.remove(delBtn.dataset.vdel).then(refreshVaultUi);
        return;
      }
      var item = e.target.closest('[data-vid]');
      if (item) {
        appState.selectedVaultId = item.dataset.vid;
        var s = getSelectedVaultSeal();
        if (s) {
          appState.seam.sealDataUrl = s.dataUrl;
          appState.seam.widthMm = s.widthMm;
          appState.seam.heightMm = s.heightMm;
        }
        refreshVaultUi();
        if (appState.seam.enabled) renderAllPageOverlays();
      }
    });

    // 双击印章夹卡片直接盖到当前页
    $('vaultListGrid').addEventListener('dblclick', function (e) {
      var item = e.target.closest('[data-vid]');
      if (!item) return;
      appState.selectedVaultId = item.dataset.vid;
      placeSealOnActivePage(getSelectedVaultSeal());
    });

    $('btnAddSelectedSealToPage').addEventListener('click', function () {
      placeSealOnActivePage(getSelectedVaultSeal());
    });
    $('btnAddDateStamp').addEventListener('click', function () { addTextOrDateAnnotation(true); });
    $('btnAddCustomText').addEventListener('click', function () { addTextOrDateAnnotation(false); });

    // 选择文档与拖拽文档
    $('btnPickDocFile').addEventListener('click', function () { $('docFileInput').click(); });
    $('btnPickDocMain').addEventListener('click', function () { $('docFileInput').click(); });
    $('docFileInput').addEventListener('change', function (e) {
      if (e.target.files && e.target.files.length) handleDocFiles(e.target.files);
      e.target.value = '';
    });

    var docStage = $('docStageScroll');
    ['dragenter', 'dragover'].forEach(function (evName) {
      docStage.addEventListener(evName, function (e) { e.preventDefault(); $('docEmptyDropzone').classList.add('dragover'); });
    });
    ['dragleave', 'drop'].forEach(function (evName) {
      docStage.addEventListener(evName, function (e) { e.preventDefault(); $('docEmptyDropzone').classList.remove('dragover'); });
    });
    docStage.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        handleDocFiles(e.dataTransfer.files);
      }
    });

    async function loadDemoContractFlow() {
      try {
        toast('正在生成双页示例购销合同…');
        // 若印章夹为空，自动先提取一枚内置示例公章存入印章夹，开箱即可体验完整链路
        if (!appState.vault.length) {
          var demoC = Extract.buildDemoPhotoCanvas();
          var ctx = demoC.getContext('2d');
          var ex = Extract.extract(ctx.getImageData(0, 0, demoC.width, demoC.height), {
            colorMode: 'red', sensitivity: 55, inkBoost: 68, shadowNorm: true, repairText: true,
            outColorMode: 'std_red', rotationDeg: 24
          });
          if (ex && ex.ok) {
            var saved = await DocEng.SealVault.save({
              name: '示例合同专用章',
              dataUrl: ex.canvas.toDataURL('image/png'),
              widthMm: 42,
              heightMm: 42,
              preset: 'official_42'
            });
            appState.selectedVaultId = saved.id;
            appState.seam.sealDataUrl = saved.dataUrl;
            await refreshVaultUi();
          }
        }
        var pdfBytes = await DocEng.buildDemoContractPdfBytes();
        var model = await DocEng.loadPdfDocument(pdfBytes.buffer, '示例产品购销合同_双页.pdf');
        mountDocumentModel(model);
        // 自动跳到第 2 页落款处示范盖一枚公章并开启右侧跨页骑缝章
        appState.activePageIndex = 1;
        placeSealOnActivePage(getSelectedVaultSeal());
        var st = getSelectedStamp();
        if (st) { st.xMm = 48; st.yMm = 114; }
        appState.seam.enabled = true;
        syncSeamUiFromState();
        renderDocThumbnails();
        renderAllPageOverlays();
        toast('已载入双页示例合同，并演示落款章与跨页骑缝章');
      } catch (err) {
        toast('生成示例合同失败：' + (err.message || err));
      }
    }
    $('btnLoadDemoContract').addEventListener('click', loadDemoContractFlow);
    $('btnLoadDemoContractMain').addEventListener('click', loadDemoContractFlow);

    $('docThumbList').addEventListener('click', function (e) {
      var th = e.target.closest('[data-pidx]');
      if (th) scrollToPage(parseInt(th.dataset.pidx, 10));
    });

    $('btnUndo').addEventListener('click', doUndo);
    $('btnRedo').addEventListener('click', doRedo);
    $('btnZoomOut').addEventListener('click', function () { applyZoom(appState.zoom - 0.15); });
    $('btnZoomIn').addEventListener('click', function () { applyZoom(appState.zoom + 0.15); });

    // 属性检查器修改
    $('selTextContent').addEventListener('input', function (e) {
      var st = getSelectedStamp();
      if (!st || st.kind !== 'text') return;
      st.text = e.target.value;
      st.wMm = Math.max(18, Math.round((st.text.length + 1) * (st.fontSizeMm || 4.2) * 0.95));
      st.aspect = st.wMm / Math.max(1, st.hMm);
      renderAllPageOverlays();
    });

    $('selPresetSize').addEventListener('change', function (e) {
      var st = getSelectedStamp();
      var p = DocEng.SIZE_PRESETS[e.target.value];
      if (!st || !p || e.target.value === 'custom') return;
      snapshotHistory();
      st.wMm = p.w;
      st.hMm = p.h;
      st.aspect = p.w / p.h;
      syncInspector();
      renderAllPageOverlays();
    });

    $('selWMm').addEventListener('change', function (e) {
      var st = getSelectedStamp();
      if (!st) return;
      snapshotHistory();
      st.wMm = clamp(Number(e.target.value) || 42, 4, 210);
      st.aspect = st.wMm / Math.max(0.1, st.hMm);
      renderAllPageOverlays();
    });

    $('selHMm').addEventListener('change', function (e) {
      var st = getSelectedStamp();
      if (!st) return;
      snapshotHistory();
      st.hMm = clamp(Number(e.target.value) || 42, 4, 210);
      st.aspect = st.wMm / Math.max(0.1, st.hMm);
      renderAllPageOverlays();
    });

    $('selRotRange').addEventListener('input', function (e) {
      var st = getSelectedStamp();
      if (!st) return;
      st.rotation = Number(e.target.value);
      $('selRotVal').textContent = st.rotation + '°';
      renderAllPageOverlays();
    });

    $('selOpacityRange').addEventListener('input', function (e) {
      var st = getSelectedStamp();
      if (!st) return;
      st.opacity = Number(e.target.value) / 100;
      $('selOpacityVal').textContent = e.target.value + '%';
      renderAllPageOverlays();
    });

    $('selMottledRange').addEventListener('input', function (e) {
      var st = getSelectedStamp();
      if (!st) return;
      st.mottled = Number(e.target.value) / 100;
      $('selMottledVal').textContent = e.target.value + '%';
    });

    $('selMultiplyChk').addEventListener('change', function (e) {
      var st = getSelectedStamp();
      if (!st) return;
      st.multiply = e.target.checked;
      renderAllPageOverlays();
    });

    $('btnCopyAllPages').addEventListener('click', function () {
      var st = getSelectedStamp();
      if (!st || !appState.doc || appState.doc.pages.length < 2) {
        toast('多页文档才需要复制到全部页');
        return;
      }
      snapshotHistory();
      appState.doc.pages.forEach(function (pm, idx) {
        if (idx === st.pageIndex) return;
        var clone = JSON.parse(JSON.stringify(st));
        clone.id = 'st_' + Date.now() + '_' + idx + '_' + Math.random().toString(36).slice(2, 5);
        clone.pageIndex = idx;
        appState.stamps.push(clone);
      });
      renderAllPageOverlays();
      toast('已将该项复制到全部 ' + appState.doc.pages.length + ' 页');
    });

    $('btnDeleteSelected').addEventListener('click', function () {
      var st = getSelectedStamp();
      if (!st) return;
      snapshotHistory();
      appState.stamps = appState.stamps.filter(function (x) { return x.id !== st.id; });
      appState.selectedStampId = '';
      renderAllPageOverlays();
      syncInspector();
    });

    // 跨页骑缝章控件
    $('chkSeamEnable').addEventListener('change', function (e) {
      if (e.target.checked && !appState.vault.length) {
        e.target.checked = false;
        toast('请先在印章夹准备至少一枚印章后再开启骑缝章');
        return;
      }
      snapshotHistory();
      appState.seam.enabled = e.target.checked;
      var s = getSelectedVaultSeal();
      if (s) {
        appState.seam.sealDataUrl = s.dataUrl;
        appState.seam.widthMm = s.widthMm;
        appState.seam.heightMm = s.heightMm;
      }
      $('seamControlsWrap').style.display = appState.seam.enabled ? 'block' : 'none';
      renderAllPageOverlays();
    });

    $('seamSideSelect').addEventListener('change', function (e) {
      appState.seam.side = e.target.value;
      renderAllPageOverlays();
    });
    $('seamPadModeSelect').addEventListener('change', function (e) {
      appState.seam.padEdge = e.target.value === '1';
      renderAllPageOverlays();
    });
    $('seamYRange').addEventListener('input', function (e) {
      appState.seam.yPercent = Number(e.target.value);
      $('seamYVal').textContent = e.target.value + '%';
      renderAllPageOverlays();
    });
    $('seamPageRangeInput').addEventListener('input', function (e) {
      appState.seam.pageRange = e.target.value;
      renderAllPageOverlays();
    });

    $('btnClearAllStamps').addEventListener('click', function () {
      if (!appState.stamps.length && !appState.seam.enabled) return;
      snapshotHistory();
      appState.stamps = [];
      appState.selectedStampId = '';
      appState.seam.enabled = false;
      syncSeamUiFromState();
      renderAllPageOverlays();
      syncInspector();
      toast('已清空全部盖章标记');
    });

    // 键盘快捷键：撤销/重做、方向键 0.5mm 微调、Delete 删除
    window.addEventListener('keydown', function (e) {
      if (currentStep !== 'stamp' || !appState.doc) return;
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) doRedo(); else doUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        doRedo();
        return;
      }

      var st = getSelectedStamp();
      if (!st) return;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        snapshotHistory();
        appState.stamps = appState.stamps.filter(function (x) { return x.id !== st.id; });
        appState.selectedStampId = '';
        renderAllPageOverlays();
        syncInspector();
      } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.key) >= 0) {
        e.preventDefault();
        var stepMm = e.shiftKey ? 2.5 : 0.5;
        if (e.key === 'ArrowLeft') st.xMm -= stepMm;
        if (e.key === 'ArrowRight') st.xMm += stepMm;
        if (e.key === 'ArrowUp') st.yMm -= stepMm;
        if (e.key === 'ArrowDown') st.yMm += stepMm;
        renderAllPageOverlays();
      }
    });

    // ==================== 四大导出引擎按钮 ====================
    $('btnExportPrimaryPdf').addEventListener('click', async function () {
      if (!appState.doc) return;
      try {
        toast('正在生成高清盖章 PDF…');
        var blob = await DocEng.exportVectorPdf(appState.doc, appState.stamps, appState.seam);
        triggerDownloadAndModal(blob, appState.doc.baseName + '_已盖章.pdf', '', '盖章 PDF 已生成');
      } catch (err) {
        toast('导出 PDF 失败：' + (err.message || err), 3500);
      }
    });

    $('btnExportScanPdf').addEventListener('click', async function () {
      if (!appState.doc) return;
      try {
        toast('正在融合图层生成防抠章扫描版 PDF…');
        var blob = await DocEng.exportFlattenedPdf(appState.doc, appState.stamps, appState.seam, true);
        triggerDownloadAndModal(blob, appState.doc.baseName + '_已盖章扫描件.pdf', '', '防抠章仿真扫描版 PDF 已生成');
      } catch (err) {
        toast('导出扫描版 PDF 失败：' + (err.message || err), 3500);
      }
    });

    $('btnExportDocx').addEventListener('click', async function () {
      if (!appState.doc || appState.doc.kind !== 'docx') return;
      try {
        toast('正在注入原生浮动印章生成可编辑 Word…');
        var blob = await DocEng.exportNativeDocx(appState.doc, appState.stamps, appState.seam);
        triggerDownloadAndModal(blob, appState.doc.baseName + '_已盖章.docx', '', '原格式可编辑 Word 已生成');
      } catch (err) {
        toast('导出 Word 失败：' + (err.message || err), 3500);
      }
    });

    $('btnExportImages').addEventListener('click', async function () {
      if (!appState.doc) return;
      try {
        toast('正在渲染高清盖章图片…');
        var res = await DocEng.exportImages(appState.doc, appState.stamps, appState.seam, appState.activePageIndex);
        var outName = res.isZip
          ? (appState.doc.baseName + '_已盖章图包.zip')
          : (appState.doc.baseName + '_已盖章.png');
        triggerDownloadAndModal(res.blob, outName, res.previewDataUrl, res.isZip ? '多页盖章图包已生成' : '高清盖章图片已生成');
      } catch (err) {
        toast('导出图片失败：' + (err.message || err), 3500);
      }
    });

    // 导出弹窗控制
    $('btnCloseModal').addEventListener('click', function () { $('exportModal').classList.remove('open'); });
    $('exportModal').addEventListener('click', function (e) {
      if (e.target === $('exportModal')) $('exportModal').classList.remove('open');
    });
    $('btnModalRedownload').addEventListener('click', function () {
      if (!appState.lastExport) return;
      var u = URL.createObjectURL(appState.lastExport.blob);
      var a = document.createElement('a');
      a.href = u;
      a.download = appState.lastExport.fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(u); }, 30000);
    });
    $('btnModalShare').addEventListener('click', async function () {
      if (!appState.lastExport || !navigator.share) return;
      try {
        var f = new File([appState.lastExport.blob], appState.lastExport.fileName, {
          type: appState.lastExport.blob.type || 'application/octet-stream'
        });
        await navigator.share({ files: [f], title: appState.lastExport.fileName });
      } catch (_) {}
    });
  }

  document.addEventListener('DOMContentLoaded', function () {
    bindAllEvents();
    refreshVaultUi();
  });
})();

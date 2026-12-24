/* 多格式文档载入、本机印章保险箱、物理毫米标定、跨页骑缝章与全格式导出引擎
 * 支持输入：PDF (.pdf) / Word (.docx) / 图片 (.png .jpg .jpeg .webp .bmp 多图合并)
 * 支持导出：
 *   1. 原画矢量盖章 PDF（pdf-lib 嵌入 + PDF ExtGState /Multiply 正片叠底透字）
 *   2. 防抠章仿真扫描版 PDF（高分栅格化物理融合，防止第三方右键提取公章）
 *   3. 原格式可编辑 Word (.docx)（OpenXML wp:anchor 浮动印章，精确定位至毫米 EMU，正文表格零位移可编辑）
 *   4. 高清盖章图片（单页 PNG/JPG 或多页 ZIP 图包，支持手机长按保存与系统原生分享）
 */
(function (global) {
  'use strict';

  var EMU_PER_MM = 36000;
  var PT_PER_MM = 72 / 25.4;
  var MM_PER_PT = 25.4 / 72;
  var MM_PER_TWIP = 25.4 / 1440;

  var SIZE_PRESETS = {
    official_42:  { label: '企业公章 (42×42 mm)', w: 42, h: 42 },
    contract_40:  { label: '合同专用章 (40×40 mm)', w: 40, h: 40 },
    finance_38:   { label: '财务专用章 (38×38 mm)', w: 38, h: 38 },
    invoice_4030: { label: '发票椭圆章 (40×30 mm)', w: 40, h: 30 },
    legal_20:     { label: '法人私章 (20×20 mm)', w: 20, h: 20 },
    sign_3616:    { label: '手写签名 (36×16 mm)', w: 36, h: 16 },
    custom:       { label: '自定义毫米尺寸', w: 42, h: 42 }
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function dataUrlToUint8(dataUrl) {
    var parts = dataUrl.split(',');
    var bin = atob(parts[1] || '');
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function loadImageEl(src) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('图片加载失败')); };
      img.src = src;
    });
  }

  /* ── 1. 本机浏览器印章夹（IndexedDB 主存储 + localStorage 兜底，绝不上传网络） ── */
  var DB_NAME = 'SealStudioLocalVault_v1';
  var STORE_NAME = 'seals';
  var LS_FALLBACK_KEY = 'seal_studio_vault_v1';

  function openVaultDb() {
    return new Promise(function (resolve, reject) {
      if (!global.indexedDB) return reject(new Error('no_idb'));
      var req = global.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function (e) {
        var db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = function (e) { resolve(e.target.result); };
      req.onerror = function () { reject(req.error || new Error('idb_err')); };
    });
  }

  var SealVault = {
    list: async function () {
      try {
        var db = await openVaultDb();
        return await new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, 'readonly');
          var req = tx.objectStore(STORE_NAME).getAll();
          req.onsuccess = function () {
            var arr = (req.result || []).slice().sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
            resolve(arr);
          };
          req.onerror = function () { reject(req.error); };
        });
      } catch (_) {
        try {
          return JSON.parse(localStorage.getItem(LS_FALLBACK_KEY) || '[]');
        } catch (__) {
          return [];
        }
      }
    },
    save: async function (item) {
      var record = {
        id: item.id || ('seal_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7)),
        name: item.name || '提取印章',
        dataUrl: item.dataUrl,
        widthMm: Number(item.widthMm) || 42,
        heightMm: Number(item.heightMm) || 42,
        preset: item.preset || 'official_42',
        createdAt: item.createdAt || Date.now()
      };
      try {
        var db = await openVaultDb();
        await new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).put(record);
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error); };
        });
      } catch (_) {
        var cur = await SealVault.list();
        var filtered = cur.filter(function (x) { return x.id !== record.id; });
        filtered.unshift(record);
        try { localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(filtered.slice(0, 20))); } catch (__) {}
      }
      return record;
    },
    remove: async function (id) {
      try {
        var db = await openVaultDb();
        await new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).delete(id);
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error); };
        });
      } catch (_) {
        var cur = await SealVault.list();
        try {
          localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(cur.filter(function (x) { return x.id !== id; })));
        } catch (__) {}
      }
    },
    clearAll: async function () {
      try {
        var db = await openVaultDb();
        await new Promise(function (resolve, reject) {
          var tx = db.transaction(STORE_NAME, 'readwrite');
          tx.objectStore(STORE_NAME).clear();
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { reject(tx.error); };
        });
      } catch (_) {}
      try { localStorage.removeItem(LS_FALLBACK_KEY); } catch (__) {}
    }
  };

  /* ── 2. PDF / Word (.docx) / 多图片载入器 ── */
  function ensurePdfWorker() {
    if (global.pdfjsLib && !global.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      global.pdfjsLib.GlobalWorkerOptions.workerSrc = 'assets/seal/vendor/pdf.worker.min.js';
    }
  }

  async function loadPdfDocument(arrayBuffer, fileName) {
    ensurePdfWorker();
    var rawCopy = new Uint8Array(arrayBuffer.slice(0));
    var pdfInput = new Uint8Array(arrayBuffer.slice(0));
    var loadingTask = global.pdfjsLib.getDocument({ data: pdfInput });
    var pdf = await loadingTask.promise;
    var pages = [];

    for (var i = 1; i <= pdf.numPages; i++) {
      var page = await pdf.getPage(i);
      var vp1 = page.getViewport({ scale: 1.0 });
      var renderScale = clamp(1600 / Math.max(vp1.width, vp1.height), 1.6, 2.4);
      var vpHi = page.getViewport({ scale: renderScale });

      var canvas = document.createElement('canvas');
      canvas.width = Math.round(vpHi.width);
      canvas.height = Math.round(vpHi.height);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vpHi }).promise;

      // 生成缩略图
      var thumbC = document.createElement('canvas');
      var tk = 160 / Math.max(canvas.width, canvas.height);
      thumbC.width = Math.max(1, Math.round(canvas.width * tk));
      thumbC.height = Math.max(1, Math.round(canvas.height * tk));
      thumbC.getContext('2d').drawImage(canvas, 0, 0, thumbC.width, thumbC.height);

      pages.push({
        index: i - 1,
        widthPt: vp1.width,
        heightPt: vp1.height,
        widthMm: vp1.width * MM_PER_PT,
        heightMm: vp1.height * MM_PER_PT,
        canvas: canvas,
        thumbDataUrl: thumbC.toDataURL('image/jpeg', 0.78)
      });
    }

    return {
      kind: 'pdf',
      fileName: fileName || '文档.pdf',
      baseName: String(fileName || '文档').replace(/\.[^.]+$/, ''),
      rawBytes: rawCopy,
      pages: pages
    };
  }

  async function renderSinglePdfPageToCanvas(arrayBuffer, pageNumber) {
    ensurePdfWorker();
    var pdf = await global.pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer.slice(0)) }).promise;
    var pNum = clamp(pageNumber || 1, 1, pdf.numPages);
    var page = await pdf.getPage(pNum);
    var vp1 = page.getViewport({ scale: 1.0 });
    var scale = clamp(1800 / Math.max(vp1.width, vp1.height), 1.8, 2.8);
    var vp = page.getViewport({ scale: scale });
    var canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width);
    canvas.height = Math.round(vp.height);
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return { canvas: canvas, numPages: pdf.numPages, pageNumber: pNum };
  }

  async function loadDocxDocument(arrayBuffer, fileName, mountContainer) {
    var rawCopy = new Uint8Array(arrayBuffer.slice(0));
    var zip = await global.JSZip.loadAsync(rawCopy);
    var widthMm = 210, heightMm = 297;

    var docXmlFile = zip.file('word/document.xml');
    if (docXmlFile) {
      var xmlStr = await docXmlFile.async('string');
      var mSz = /<w:pgSz\b[^>]*>/i.exec(xmlStr);
      if (mSz) {
        var mw = /\bw:w="(\d+)"/i.exec(mSz[0]);
        var mh = /\bw:h="(\d+)"/i.exec(mSz[0]);
        if (mw && mh) {
          widthMm = Math.max(80, Number(mw[1]) * MM_PER_TWIP);
          heightMm = Math.max(80, Number(mh[1]) * MM_PER_TWIP);
        }
      }
    }

    mountContainer.innerHTML = '';
    mountContainer.classList.add('docx-mount');
    await global.docx.renderAsync(rawCopy.buffer.slice(0), mountContainer, null, {
      className: 'docx',
      inWrapper: true,
      ignoreWidth: false,
      ignoreHeight: false,
      ignoreFonts: false,
      breakPages: true,
      useBase64URL: true
    });

    var sections = Array.prototype.slice.call(mountContainer.querySelectorAll('section.docx'));
    if (!sections.length) {
      throw new Error('未能解析该 Word 文档页面，请检查是否为标准 .docx 格式');
    }

    var pages = sections.map(function (sec, idx) {
      sec.style.position = 'relative';
      var rectW = sec.offsetWidth || Math.round(widthMm * 3.78);
      var rectH = sec.offsetHeight || Math.round(heightMm * 3.78);
      var pageH_Mm = rectH > 120 ? (widthMm * (rectH / rectW)) : heightMm;

      // 生成简易页码缩略图
      var tc = document.createElement('canvas');
      tc.width = 112; tc.height = 158;
      var tctx = tc.getContext('2d');
      tctx.fillStyle = '#ffffff';
      tctx.fillRect(0, 0, 112, 158);
      tctx.fillStyle = '#d4cfc5';
      for (var r = 18; r < 138; r += 12) {
        tctx.fillRect(14, r, r % 24 === 0 ? 60 : 82, 3);
      }
      tctx.fillStyle = '#8b929e';
      tctx.font = 'bold 13px sans-serif';
      tctx.fillText('Word 第 ' + (idx + 1) + ' 页', 16, 146);

      return {
        index: idx,
        widthMm: widthMm,
        heightMm: pageH_Mm,
        domSection: sec,
        basePxWidth: rectW,
        basePxHeight: rectH,
        thumbDataUrl: tc.toDataURL('image/png')
      };
    });

    return {
      kind: 'docx',
      fileName: fileName || '合同.docx',
      baseName: String(fileName || '合同').replace(/\.[^.]+$/, ''),
      rawBytes: rawCopy,
      defaultWidthMm: widthMm,
      defaultHeightMm: heightMm,
      pages: pages
    };
  }

  async function loadImageDocuments(files) {
    var list = Array.prototype.slice.call(files || []);
    var pages = [];
    for (var i = 0; i < list.length; i++) {
      var f = list[i];
      var url = await new Promise(function (res, rej) {
        var fr = new FileReader();
        fr.onload = function () { res(fr.result); };
        fr.onerror = function () { rej(new Error('读取图片失败')); };
        fr.readAsDataURL(f);
      });
      var img = await loadImageEl(url);
      var canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      canvas.getContext('2d').drawImage(img, 0, 0);

      // 默认按 A4 宽度 210mm 映射物理尺寸（横向图按 297mm）
      var baseW_Mm = canvas.width > canvas.height * 1.15 ? 297 : 210;
      var baseH_Mm = baseW_Mm * (canvas.height / Math.max(1, canvas.width));

      var tc = document.createElement('canvas');
      var tk = 160 / Math.max(canvas.width, canvas.height);
      tc.width = Math.max(1, Math.round(canvas.width * tk));
      tc.height = Math.max(1, Math.round(canvas.height * tk));
      tc.getContext('2d').drawImage(canvas, 0, 0, tc.width, tc.height);

      pages.push({
        index: i,
        widthMm: baseW_Mm,
        heightMm: baseH_Mm,
        canvas: canvas,
        thumbDataUrl: tc.toDataURL('image/jpeg', 0.8)
      });
    }

    var firstName = (list[0] && list[0].name) || '图片文档.png';
    return {
      kind: 'image',
      fileName: list.length > 1 ? (firstName.replace(/\.[^.]+$/, '') + '等' + list.length + '页') : firstName,
      baseName: firstName.replace(/\.[^.]+$/, ''),
      pages: pages
    };
  }

  /* ── 3. 生成双页纯虚构示例购销合同 PDF（方便一键体验普通章 + 跨页骑缝章 + 文字补填） ── */
  async function buildDemoContractPdfBytes() {
    var pdfDoc = await global.PDFLib.PDFDocument.create();
    for (var p = 0; p < 2; p++) {
      var c = document.createElement('canvas');
      c.width = 1240; c.height = 1754; // ~150 DPI A4
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.fillStyle = '#1c1e22';

      if (p === 0) {
        ctx.font = 'bold 46px "Songti SC", "Noto Serif CJK SC", serif';
        ctx.textAlign = 'center';
        ctx.fillText('产 品 购 销 合 同（示例模板）', c.width / 2, 145);

        ctx.textAlign = 'left';
        ctx.font = '24px "Songti SC", "Noto Serif CJK SC", serif';
        ctx.fillText('供方（甲方）：星海示例精密机械有限公司', 110, 235);
        ctx.fillText('合同编号：DEMO-HT-20261224', 760, 235);
        ctx.fillText('需方（乙方）：远航示例通用设备有限公司', 110, 285);
        ctx.fillText('签订日期：2026 年 12 月 24 日', 760, 285);

        ctx.fillText('一、产品名称、规格型号、数量及金额（示例参数）：', 110, 365);

        // 表格
        var tx = 110, ty = 395, tw = 1020, rh = 68;
        var cols = [0, 320, 560, 720, 870, 1020];
        var rows = [
          ['产品名称', '规格型号', '数量', '单价（元）', '小计（元）'],
          ['精密传动组件（演示项）', 'XH-A100 标准型', '10 套', '1,200.00', '12,000.00'],
          ['密封缓冲衬套（演示项）', 'XH-B200 增强型', '50 件', '160.00', '8,000.00'],
          ['合计金额（大写）', '人民币贰万元整（示例数据，非真实交易）', '', '', '20,000.00']
        ];
        ctx.strokeStyle = '#33363d';
        ctx.lineWidth = 2;
        for (var r = 0; r <= rows.length; r++) {
          ctx.beginPath();
          ctx.moveTo(tx, ty + r * rh);
          ctx.lineTo(tx + tw, ty + r * rh);
          ctx.stroke();
        }
        for (var ci = 0; ci < cols.length; ci++) {
          ctx.beginPath();
          ctx.moveTo(tx + cols[ci], ty);
          ctx.lineTo(tx + cols[ci], ty + (ci >= 2 && ci <= 3 ? 3 * rh : 4 * rh));
          ctx.stroke();
        }
        for (var rr = 0; rr < rows.length; rr++) {
          ctx.font = rr === 0 ? 'bold 22px "PingFang SC", sans-serif' : '22px "Songti SC", serif';
          for (var cc = 0; cc < 5; cc++) {
            if (rr === 3 && (cc === 2 || cc === 3)) continue;
            ctx.fillText(rows[rr][cc], tx + cols[cc] + 16, ty + rr * rh + 43);
          }
        }

        var clauses1 = [
          '二、交货方式：按需方指定地址物流送达，运输费用由供方承担。',
          '三、交货期限：合同生效后 5 个工作日内安排出库发货。',
          '四、结算方式：合同签订并盖章生效后，按双方约定节点对公结算。',
          '五、质量与验收：按原厂出厂检验标准执行，质保期为壹拾贰个月。',
          '（以下接第 2 页签署栏，可同时测试右侧跨页骑缝章与末页落款盖章）'
        ];
        ctx.font = '24px "Songti SC", "Noto Serif CJK SC", serif';
        for (var k = 0; k < clauses1.length; k++) {
          ctx.fillText(clauses1[k], 110, 760 + k * 82);
        }
      } else {
        ctx.font = '24px "Songti SC", "Noto Serif CJK SC", serif';
        var clauses2 = [
          '六、变更与解除：本合同签订后任何一方不得擅自变更，确需变更应书面协商一致。',
          '七、争议解决：履行中如发生争议，由双方友好协商；协商不成的，依法向有管辖权法院起诉。',
          '八、生效条款：本合同一式两份，双方签字盖章（含骑缝章）后生效，扫描件具有同等效力。'
        ];
        for (var k2 = 0; k2 < clauses2.length; k2++) {
          ctx.fillText(clauses2[k2], 110, 175 + k2 * 86);
        }

        // 双方盖章落款框
        ctx.strokeStyle = '#c8ccd4';
        ctx.lineWidth = 2;
        ctx.strokeRect(110, 520, 480, 420);
        ctx.strokeRect(650, 520, 480, 420);

        ctx.font = 'bold 25px "Songti SC", serif';
        ctx.fillText('供方（盖章处）：', 140, 580);
        ctx.fillText('需方（盖章处）：', 680, 580);

        ctx.font = '23px "Songti SC", serif';
        ctx.fillText('单位名称：星海示例精密机械有限公司', 140, 650);
        ctx.fillText('授权代表：________________', 140, 730);
        ctx.fillText('签署日期：2026 年 12 月 24 日', 140, 810);

        ctx.fillText('单位名称：远航示例通用设备有限公司', 680, 650);
        ctx.fillText('授权代表：________________', 680, 730);
        ctx.fillText('签署日期：2026 年 12 月 24 日', 680, 810);
      }

      ctx.fillStyle = '#8a909c';
      ctx.font = '20px "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('第 ' + (p + 1) + ' 页 / 共 2 页', c.width / 2, 1680);

      var jpgUrl = c.toDataURL('image/jpeg', 0.92);
      var emb = await pdfDoc.embedJpg(dataUrlToUint8(jpgUrl));
      var page = pdfDoc.addPage([595.28, 841.89]);
      page.drawImage(emb, { x: 0, y: 0, width: 595.28, height: 841.89 });
    }
    return await pdfDoc.save();
  }

  /* ── 4. 跨页骑缝章切片几何纯函数 ── */
  function parsePageRange(rangeStr, totalPages) {
    if (!rangeStr || !String(rangeStr).trim() || String(rangeStr).trim() === 'all') {
      var all = [];
      for (var i = 0; i < totalPages; i++) all.push(i);
      return all;
    }
    var set = {};
    var parts = String(rangeStr).split(/[,，\s]+/);
    for (var p = 0; p < parts.length; p++) {
      var seg = parts[p].trim();
      if (!seg) continue;
      var m = /^(\d+)\s*-\s*(\d+)$/.exec(seg);
      if (m) {
        var a = parseInt(m[1], 10), b = parseInt(m[2], 10);
        var lo = Math.min(a, b), hi = Math.max(a, b);
        for (var k = lo; k <= hi; k++) {
          if (k >= 1 && k <= totalPages) set[k - 1] = true;
        }
      } else if (/^\d+$/.test(seg)) {
        var v = parseInt(seg, 10);
        if (v >= 1 && v <= totalPages) set[v - 1] = true;
      }
    }
    return Object.keys(set).map(Number).sort(function (x, y) { return x - y; });
  }

  function computeSeamSlices(seamCfg, pagesMeta) {
    if (!seamCfg || !seamCfg.enabled || !seamCfg.sealDataUrl || !pagesMeta || pagesMeta.length < 1) {
      return [];
    }
    var targetPages = parsePageRange(seamCfg.pageRange, pagesMeta.length);
    if (!targetPages.length) return [];

    var count = targetPages.length;
    var wTotal = Number(seamCfg.widthMm) || 42;
    var hTotal = Number(seamCfg.heightMm) || 42;
    var yRatio = clamp((Number(seamCfg.yPercent) || 50) / 100, 0.05, 0.95);
    var side = seamCfg.side === 'left' ? 'left' : 'right';

    // padEdge: 首尾留边防碎块模式（章体左右各留 8% 不切极窄丝）
    var padRatio = seamCfg.padEdge ? 0.08 : 0;
    var usableSpan = 1 - padRatio * 2;

    return targetPages.map(function (pageIdx, orderIdx) {
      var pm = pagesMeta[pageIdx];
      var r0 = count === 1 ? 0 : (padRatio + (orderIdx / count) * usableSpan);
      var r1 = count === 1 ? 1 : (padRatio + ((orderIdx + 1) / count) * usableSpan);
      var sliceW = Math.max(1.2, wTotal * (r1 - r0));
      var yMm = clamp(pm.heightMm * yRatio - hTotal / 2, 0, Math.max(0, pm.heightMm - hTotal));
      var xMm = side === 'left' ? 0 : Math.max(0, pm.widthMm - sliceW);

      return {
        pageIndex: pageIdx,
        orderIndex: orderIdx,
        totalSlices: count,
        r0: r0,
        r1: r1,
        xMm: xMm,
        yMm: yMm,
        wMm: sliceW,
        hMm: hTotal,
        side: side,
        sealDataUrl: seamCfg.sealDataUrl,
        opacity: seamCfg.opacity != null ? seamCfg.opacity : 0.92,
        multiply: seamCfg.multiply !== false,
        mottled: Number(seamCfg.mottled) || 0
      };
    });
  }

  /* ── 5. 印章 / 骑缝切片 / 文字批注高清光栅化（供预览与导出共用单一真相源） ── */
  function applyMottledGrain(ctx, w, h, strength, seedBase) {
    if (!strength || strength <= 0.002) return;
    var id = ctx.getImageData(0, 0, w, h);
    var d = id.data;
    var s = (seedBase || 20261224) >>> 0;
    for (var i = 0; i < d.length; i += 4) {
      var a = d[i + 3];
      if (!a) continue;
      s = (s * 1664525 + 1013904223) >>> 0;
      var rnd = (s >>> 16) / 65535;
      // 模拟印泥纤维细微斑驳颗粒
      if (rnd < strength * 0.65) {
        d[i + 3] = Math.round(a * (0.28 + rnd));
      } else {
        d[i + 3] = Math.round(a * (1 - rnd * strength * 0.45));
      }
    }
    ctx.putImageData(id, 0, 0);
  }

  async function renderStampBoxToCanvas(item, pxPerMm) {
    var scale = pxPerMm || 11.81; // 默认 ~300 DPI (300 / 25.4 = 11.81 px/mm)
    if (item.kind === 'text') {
      var tw = Math.max(20, Math.round(item.wMm * scale));
      var th = Math.max(16, Math.round(item.hMm * scale));
      var tc = document.createElement('canvas');
      tc.width = tw; tc.height = th;
      var tctx = tc.getContext('2d');
      var fsPx = Math.max(12, Math.round((item.fontSizeMm || 4.2) * scale));
      tctx.fillStyle = item.color || '#1b1d21';
      tctx.globalAlpha = clamp(item.opacity == null ? 0.96 : item.opacity, 0.1, 1);
      tctx.font = '500 ' + fsPx + 'px "Songti SC", "PingFang SC", serif';
      tctx.textBaseline = 'middle';
      tctx.fillText(item.text || '', 2, th / 2);

      if (Math.abs(item.rotation || 0) > 0.1) {
        return rotateCanvasExpand(tc, item.rotation, item.wMm, item.hMm);
      }
      return { canvas: tc, boxXMm: item.xMm, boxYMm: item.yMm, boxWMm: item.wMm, boxHMm: item.hMm };
    }

    var img = await loadImageEl(item.dataUrl || item.sealDataUrl);
    var bw = Math.max(8, Math.round(item.wMm * scale));
    var bh = Math.max(8, Math.round(item.hMm * scale));
    var c = document.createElement('canvas');
    c.width = bw; c.height = bh;
    var ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.globalAlpha = clamp(item.opacity == null ? 0.92 : item.opacity, 0.1, 1);

    if (item.r0 != null && item.r1 != null) {
      // 骑缝章切片
      var sx = img.naturalWidth * item.r0;
      var sw = Math.max(1, img.naturalWidth * (item.r1 - item.r0));
      ctx.drawImage(img, sx, 0, sw, img.naturalHeight, 0, 0, bw, bh);
    } else {
      ctx.drawImage(img, 0, 0, bw, bh);
    }

    applyMottledGrain(ctx, bw, bh, Number(item.mottled) || 0, Math.round((item.xMm + item.yMm) * 100));

    if (Math.abs(item.rotation || 0) > 0.1) {
      return rotateCanvasExpand(c, item.rotation, item.wMm, item.hMm);
    }
    return { canvas: c, boxXMm: item.xMm, boxYMm: item.yMm, boxWMm: item.wMm, boxHMm: item.hMm };
  }

  function rotateCanvasExpand(srcCanvas, deg, wMm, hMm) {
    var rad = deg * Math.PI / 180;
    var cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
    var rw = Math.ceil(srcCanvas.width * cos + srcCanvas.height * sin);
    var rh = Math.ceil(srcCanvas.width * sin + srcCanvas.height * cos);
    var rc = document.createElement('canvas');
    rc.width = rw; rc.height = rh;
    var rctx = rc.getContext('2d');
    rctx.imageSmoothingEnabled = true;
    rctx.imageSmoothingQuality = 'high';
    rctx.translate(rw / 2, rh / 2);
    rctx.rotate(rad);
    rctx.drawImage(srcCanvas, -srcCanvas.width / 2, -srcCanvas.height / 2);

    var newWMm = wMm * cos + hMm * sin;
    var newHMm = wMm * sin + hMm * cos;
    return {
      canvas: rc,
      newWMm: newWMm,
      newHMm: newHMm
    };
  }

  async function resolvePageDrawItems(pageIndex, stamps, seamSlices, pxPerMm) {
    var pageItems = (stamps || []).filter(function (s) { return s.pageIndex === pageIndex; });
    var pageSeams = (seamSlices || []).filter(function (sl) { return sl.pageIndex === pageIndex; });
    var all = pageItems.concat(pageSeams);
    var resolved = [];

    for (var i = 0; i < all.length; i++) {
      var it = all[i];
      var r = await renderStampBoxToCanvas(it, pxPerMm);
      var cxMm = it.xMm + it.wMm / 2;
      var cyMm = it.yMm + it.hMm / 2;
      var finalW = r.newWMm || it.wMm;
      var finalH = r.newHMm || it.hMm;
      resolved.push({
        canvas: r.canvas,
        xMm: cxMm - finalW / 2,
        yMm: cyMm - finalH / 2,
        wMm: finalW,
        hMm: finalH,
        multiply: it.multiply !== false && it.kind !== 'text'
      });
    }
    return resolved;
  }

  /* ── 6. 导出引擎 A：原画矢量 PDF 导出（pdf-lib + /BM /Multiply 正片叠底透字） ── */
  async function exportVectorPdf(docModel, stamps, seamCfg) {
    if (docModel.kind !== 'pdf' || !docModel.rawBytes) {
      return await exportFlattenedPdf(docModel, stamps, seamCfg, false);
    }
    var PDFLib = global.PDFLib;
    var pdfDoc = await PDFLib.PDFDocument.load(docModel.rawBytes, { ignoreEncryption: true });
    var pages = pdfDoc.getPages();
    var seamSlices = computeSeamSlices(seamCfg, docModel.pages);

    // 注册 PDF ExtGState 正片叠底字典 (/BM /Multiply)
    var mulState = pdfDoc.context.obj({ Type: 'ExtGState', BM: 'Multiply' });
    var mulRef = pdfDoc.context.register(mulState);
    var normState = pdfDoc.context.obj({ Type: 'ExtGState', BM: 'Normal' });
    var normRef = pdfDoc.context.register(normState);

    for (var pIdx = 0; pIdx < pages.length; pIdx++) {
      var items = await resolvePageDrawItems(pIdx, stamps, seamSlices, 12.5);
      if (!items.length) continue;

      var page = pages[pIdx];
      var sz = page.getSize();
      var res = page.node.Resources();
      var gsDict = res.lookup(PDFLib.PDFName.of('ExtGState'));
      if (!gsDict) {
        gsDict = pdfDoc.context.obj({});
        res.set(PDFLib.PDFName.of('ExtGState'), gsDict);
      }
      gsDict.set(PDFLib.PDFName.of('GSSealMul'), mulRef);
      gsDict.set(PDFLib.PDFName.of('GSSealNorm'), normRef);

      for (var k = 0; k < items.length; k++) {
        var it = items[k];
        var pngBytes = dataUrlToUint8(it.canvas.toDataURL('image/png'));
        var emb = await pdfDoc.embedPng(pngBytes);

        var xPt = it.xMm * PT_PER_MM;
        var wPt = it.wMm * PT_PER_MM;
        var hPt = it.hMm * PT_PER_MM;
        var yPt = sz.height - (it.yMm * PT_PER_MM) - hPt;

        var gsName = it.multiply ? 'GSSealMul' : 'GSSealNorm';
        page.pushOperators(
          PDFLib.pushGraphicsState(),
          PDFLib.PDFOperator.of(PDFLib.PDFOperatorNames.SetGraphicsStateParams, [PDFLib.PDFName.of(gsName)])
        );
        page.drawImage(emb, { x: xPt, y: yPt, width: wPt, height: hPt });
        page.pushOperators(PDFLib.popGraphicsState());
      }
    }

    var saved = await pdfDoc.save();
    return new Blob([saved], { type: 'application/pdf' });
  }

  /* ── 7. 整页合成画布（供防抠章扫描版 PDF 与高清图片导出共用） ── */
  async function renderCompositePageCanvas(docModel, pageIdx, stamps, seamSlices, scanLook) {
    var pm = docModel.pages[pageIdx];
    var baseCanvas;

    if (docModel.kind === 'docx' && pm.domSection) {
      // 截取前暂时隐藏交互盖章浮层，保证捕获纯净的 Word 原稿底图
      var overlays = pm.domSection.querySelectorAll('.stamp-overlay');
      overlays.forEach(function (el) { el.style.display = 'none'; });
      try {
        baseCanvas = await global.html2canvas(pm.domSection, {
          scale: 2.2,
          backgroundColor: '#ffffff',
          useCORS: true,
          logging: false
        });
      } finally {
        overlays.forEach(function (el) { el.style.display = ''; });
      }
    } else {
      var srcC = pm.canvas;
      baseCanvas = document.createElement('canvas');
      baseCanvas.width = srcC.width;
      baseCanvas.height = srcC.height;
      var bctx = baseCanvas.getContext('2d');
      bctx.fillStyle = '#ffffff';
      bctx.fillRect(0, 0, baseCanvas.width, baseCanvas.height);
      bctx.drawImage(srcC, 0, 0);
    }

    var cw = baseCanvas.width, ch = baseCanvas.height;
    var pxPerMm = cw / Math.max(1, pm.widthMm);
    var items = await resolvePageDrawItems(pageIdx, stamps, seamSlices, Math.max(pxPerMm, 11.8));

    var ctx = baseCanvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      ctx.save();
      ctx.globalCompositeOperation = it.multiply ? 'multiply' : 'source-over';
      ctx.drawImage(
        it.canvas,
        it.xMm * pxPerMm,
        it.yMm * pxPerMm,
        it.wMm * pxPerMm,
        it.hMm * pxPerMm
      );
      ctx.restore();
    }

    // 仿真扫描件质感（微暖纸底 + 轻微扫描对比度融合，彻底杜绝分层抠章）
    if (scanLook) {
      ctx.save();
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = '#fcfbf7';
      ctx.fillRect(0, 0, cw, ch);
      ctx.restore();
    }

    return baseCanvas;
  }

  /* ── 8. 导出引擎 B：防抠章扁平化 / 仿真扫描版 PDF（通吃 PDF / Word / 图片） ── */
  async function exportFlattenedPdf(docModel, stamps, seamCfg, scanLook) {
    var PDFLib = global.PDFLib;
    var pdfDoc = await PDFLib.PDFDocument.create();
    var seamSlices = computeSeamSlices(seamCfg, docModel.pages);

    for (var i = 0; i < docModel.pages.length; i++) {
      var pm = docModel.pages[i];
      var compCanvas = await renderCompositePageCanvas(docModel, i, stamps, seamSlices, !!scanLook);
      var jpgUrl = compCanvas.toDataURL('image/jpeg', scanLook ? 0.88 : 0.94);
      var emb = await pdfDoc.embedJpg(dataUrlToUint8(jpgUrl));

      var wPt = pm.widthMm * PT_PER_MM;
      var hPt = pm.heightMm * PT_PER_MM;
      var page = pdfDoc.addPage([wPt, hPt]);
      page.drawImage(emb, { x: 0, y: 0, width: wPt, height: hPt });
    }

    var saved = await pdfDoc.save();
    return new Blob([saved], { type: 'application/pdf' });
  }

  /* ── 9. 导出引擎 C：原格式可编辑 Word (.docx) 导出（OpenXML 原生浮动印章，零文本位移） ── */
  async function exportNativeDocx(docModel, stamps, seamCfg) {
    if (docModel.kind !== 'docx' || !docModel.rawBytes) {
      throw new Error('仅导入的 .docx 文档支持原格式 Word 导出');
    }
    var zip = await global.JSZip.loadAsync(docModel.rawBytes);
    var seamSlices = computeSeamSlices(seamCfg, docModel.pages);

    var parser = new DOMParser();
    var serializer = new XMLSerializer();

    // 1. 确保 [Content_Types].xml 支持 png
    var ctStr = await zip.file('[Content_Types].xml').async('string');
    var ctDoc = parser.parseFromString(ctStr, 'application/xml');
    var defaults = ctDoc.getElementsByTagName('Default');
    var hasPng = false;
    for (var d = 0; d < defaults.length; d++) {
      if ((defaults[d].getAttribute('Extension') || '').toLowerCase() === 'png') {
        hasPng = true; break;
      }
    }
    if (!hasPng) {
      var defEl = ctDoc.createElementNS('http://schemas.openxmlformats.org/package/2006/content-types', 'Default');
      defEl.setAttribute('Extension', 'png');
      defEl.setAttribute('ContentType', 'image/png');
      ctDoc.documentElement.appendChild(defEl);
      zip.file('[Content_Types].xml', serializer.serializeToString(ctDoc));
    }

    // 2. 读取 document.xml 与 document.xml.rels
    var relsPath = 'word/_rels/document.xml.rels';
    var relsFile = zip.file(relsPath);
    var relsStr = relsFile
      ? await relsFile.async('string')
      : '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    var relsDoc = parser.parseFromString(relsStr, 'application/xml');
    var relNodes = relsDoc.getElementsByTagName('Relationship');
    var maxRid = 50;
    for (var ri = 0; ri < relNodes.length; ri++) {
      var idVal = relNodes[ri].getAttribute('Id') || '';
      var m = /^rId(\d+)$/i.exec(idVal);
      if (m) maxRid = Math.max(maxRid, parseInt(m[1], 10));
    }

    var docXmlStr = await zip.file('word/document.xml').async('string');
    var xmlDoc = parser.parseFromString(docXmlStr, 'application/xml');
    var W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    var body = xmlDoc.getElementsByTagNameNS(W_NS, 'body')[0] || xmlDoc.getElementsByTagName('w:body')[0];
    var allParas = Array.prototype.slice.call(body.getElementsByTagNameNS(W_NS, 'p'));
    if (!allParas.length) {
      var fallbackP = xmlDoc.createElementNS(W_NS, 'w:p');
      body.insertBefore(fallbackP, body.firstChild);
      allParas = [fallbackP];
    }

    var docPrCounter = 9000;
    var totalPages = Math.max(1, docModel.pages.length);

    for (var pIdx = 0; pIdx < totalPages; pIdx++) {
      var items = await resolvePageDrawItems(pIdx, stamps, seamSlices, 12.5);
      if (!items.length) continue;

      // 定位承载当前页浮动锚点的段落：单页锚首段，末页锚尾段前段，中间页按比例映射段落
      var targetPara;
      if (pIdx === 0) {
        targetPara = allParas[0];
      } else if (pIdx === totalPages - 1 && allParas.length > 1) {
        targetPara = allParas[Math.max(0, allParas.length - 2)];
      } else {
        var mappedIdx = clamp(Math.floor((pIdx / totalPages) * allParas.length), 0, allParas.length - 1);
        targetPara = allParas[mappedIdx];
      }

      for (var k = 0; k < items.length; k++) {
        var it = items[k];
        maxRid++;
        docPrCounter++;
        var rId = 'rId' + maxRid;
        var mediaName = 'seal_stamp_' + maxRid + '.png';
        var pngBytes = dataUrlToUint8(it.canvas.toDataURL('image/png'));
        zip.file('word/media/' + mediaName, pngBytes);

        var relEl = relsDoc.createElementNS('http://schemas.openxmlformats.org/package/2006/relationships', 'Relationship');
        relEl.setAttribute('Id', rId);
        relEl.setAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image');
        relEl.setAttribute('Target', 'media/' + mediaName);
        relsDoc.documentElement.appendChild(relEl);

        var xEmu = Math.round(it.xMm * EMU_PER_MM);
        var yEmu = Math.round(it.yMm * EMU_PER_MM);
        var wEmu = Math.max(36000, Math.round(it.wMm * EMU_PER_MM));
        var hEmu = Math.max(36000, Math.round(it.hMm * EMU_PER_MM));

        var drawingXml =
          '<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
          'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
          'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
          'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
          'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
            '<w:rPr><w:noProof/></w:rPr>' +
            '<w:drawing>' +
              '<wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="' + (251659264 + k) + '" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
                '<wp:simplePos x="0" y="0"/>' +
                '<wp:positionH relativeFrom="page"><wp:posOffset>' + xEmu + '</wp:posOffset></wp:positionH>' +
                '<wp:positionV relativeFrom="page"><wp:posOffset>' + yEmu + '</wp:posOffset></wp:positionV>' +
                '<wp:extent cx="' + wEmu + '" cy="' + hEmu + '"/>' +
                '<wp:effectExtent l="0" t="0" r="0" b="0"/>' +
                '<wp:wrapNone/>' +
                '<wp:docPr id="' + docPrCounter + '" name="SealStamp' + docPrCounter + '"/>' +
                '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
                '<a:graphic>' +
                  '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
                    '<pic:pic>' +
                      '<pic:nvPicPr>' +
                        '<pic:cNvPr id="' + docPrCounter + '" name="' + mediaName + '"/>' +
                        '<pic:cNvPicPr/>' +
                      '</pic:nvPicPr>' +
                      '<pic:blipFill>' +
                        '<a:blip r:embed="' + rId + '"/>' +
                        '<a:stretch><a:fillRect/></a:stretch>' +
                      '</pic:blipFill>' +
                      '<pic:spPr>' +
                        '<a:xfrm><a:off x="0" y="0"/><a:ext cx="' + wEmu + '" cy="' + hEmu + '"/></a:xfrm>' +
                        '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>' +
                      '</pic:spPr>' +
                    '</pic:pic>' +
                  '</a:graphicData>' +
                '</a:graphic>' +
              '</wp:anchor>' +
            '</w:drawing>' +
          '</w:r>';

        var fragDoc = parser.parseFromString(drawingXml, 'application/xml');
        var importedRun = xmlDoc.importNode(fragDoc.documentElement, true);
        targetPara.appendChild(importedRun);
      }
    }

    zip.file(relsPath, serializer.serializeToString(relsDoc));
    zip.file('word/document.xml', serializer.serializeToString(xmlDoc));

    return await zip.generateAsync({
      type: 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      compression: 'DEFLATE'
    });
  }

  /* ── 10. 导出引擎 D：高清图片导出（单页直出 PNG，多页自动打包 ZIP 并返回当前页预览供手机长按） ── */
  async function exportImages(docModel, stamps, seamCfg, activePageIndex) {
    var seamSlices = computeSeamSlices(seamCfg, docModel.pages);
    var curIdx = clamp(activePageIndex || 0, 0, docModel.pages.length - 1);

    if (docModel.pages.length === 1) {
      var singleCanvas = await renderCompositePageCanvas(docModel, 0, stamps, seamSlices, false);
      var dataUrl = singleCanvas.toDataURL('image/png');
      var blob = new Blob([dataUrlToUint8(dataUrl)], { type: 'image/png' });
      return {
        isZip: false,
        blob: blob,
        ext: 'png',
        previewDataUrl: dataUrl
      };
    }

    var zip = new global.JSZip();
    var previewUrl = '';
    for (var i = 0; i < docModel.pages.length; i++) {
      var c = await renderCompositePageCanvas(docModel, i, stamps, seamSlices, false);
      var url = c.toDataURL('image/png');
      if (i === curIdx) previewUrl = url;
      zip.file(docModel.baseName + '_已盖章_第' + (i + 1) + '页.png', dataUrlToUint8(url));
    }
    var zBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    return {
      isZip: true,
      blob: zBlob,
      ext: 'zip',
      previewDataUrl: previewUrl
    };
  }

  global.SealDocEngine = {
    SIZE_PRESETS: SIZE_PRESETS,
    SealVault: SealVault,
    loadPdfDocument: loadPdfDocument,
    renderSinglePdfPageToCanvas: renderSinglePdfPageToCanvas,
    loadDocxDocument: loadDocxDocument,
    loadImageDocuments: loadImageDocuments,
    buildDemoContractPdfBytes: buildDemoContractPdfBytes,
    computeSeamSlices: computeSeamSlices,
    renderStampBoxToCanvas: renderStampBoxToCanvas,
    exportVectorPdf: exportVectorPdf,
    exportFlattenedPdf: exportFlattenedPdf,
    exportNativeDocx: exportNativeDocx,
    exportImages: exportImages
  };
})(window);

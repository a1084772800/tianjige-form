/* 文件这一半（全部在浏览器本机完成，不连任何后台）
 * 打开 PDF / Word / 图片 → 每页按真实毫米出图 → 找落款处 → 盖好章导出 PDF、扫描版、Word、图片
 */
(function (global) {
  'use strict';
  var BASE = 'assets/seal/vendor/', PT = 72 / 25.4, EMU = 36000, MAX_PX = 16e6;
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function mk(w, h, white) { var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); if (white) { var t = c.getContext('2d'); t.fillStyle = '#fff'; t.fillRect(0, 0, c.width, c.height); } return c; }
  function drop(c) { if (c) c.width = c.height = 1; }
  function urlBytes(u) { var b = atob(u.split(',')[1] || ''), o = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) o[i] = b.charCodeAt(i); return o; }
  function toBlob(c, type, q) { return new Promise(function (ok, no) { c.toBlob(function (b) { b ? ok(b) : no(new Error('这一页太大，这台设备画不下')); }, type, q); }); }
  async function toBytes(c, type, q) { return new Uint8Array(await (await toBlob(c, type, q)).arrayBuffer()); }
  var pics = {};
  function loadImg(u) { return new Promise(function (ok, no) { var im = new Image(); im.onload = function () { ok(im); }; im.onerror = function () { no(new Error('这张图打不开')); }; im.src = u; }); }
  function pic(u) { if (!pics[u]) { var ks = Object.keys(pics); if (ks.length > 24) delete pics[ks[0]]; pics[u] = loadImg(u); } return pics[u]; }

  /* 大的库用到才载 */
  var LIB = { pdfjs: ['pdf.min.js', 'pdfjsLib'], pdflib: ['pdf-lib.min.js', 'PDFLib'], zip: ['jszip.min.js', 'JSZip'], docx: ['docx-preview.min.js', 'docx'] }, got = {};
  function need(k) {
    var g = LIB[k][1]; if (global[g]) return Promise.resolve(global[g]);
    return got[k] || (got[k] = new Promise(function (ok, no) { var s = document.createElement('script'); s.src = BASE + LIB[k][0]; s.onload = function () { ok(global[g]); }; s.onerror = function () { got[k] = null; s.remove(); no(new Error('网络断了一下，组件没载全。再试一次')); }; document.head.appendChild(s); }));
  }

  /* ───────── 一、本机印章夹（浏览器自带的库，不出这台设备） ───────── */
  var DB = 'SealStudioLocalVault_v1', ST = 'seals', LS = 'seal_studio_vault_v1';
  function db() { return new Promise(function (ok, no) { if (!global.indexedDB) return no(new Error('no idb')); var r = global.indexedDB.open(DB, 1); r.onupgradeneeded = function (e) { var d = e.target.result; if (!d.objectStoreNames.contains(ST)) d.createObjectStore(ST, { keyPath: 'id' }); }; r.onsuccess = function (e) { ok(e.target.result); }; r.onerror = function () { no(r.error || new Error('idb')); }; }); }
  function tx(mode, fn) { return db().then(function (d) { return new Promise(function (ok, no) { var t = d.transaction(ST, mode), r = fn(t.objectStore(ST)); t.oncomplete = function () { ok(r && r.result); }; t.onerror = t.onabort = function () { no(t.error || new Error('idb')); }; }); }); }
  function lsAll() { try { return JSON.parse(localStorage.getItem(LS) || '[]'); } catch (_) { return []; } }
  function lsPut(a) { try { localStorage.setItem(LS, JSON.stringify(a.slice(0, 20))); return true; } catch (_) { return false; } }
  var vault = {
    list: function () { return tx('readonly', function (s) { return s.getAll(); }).catch(lsAll).then(function (a) { return (a || []).slice().sort(function (x, y) { return (y.createdAt || 0) - (x.createdAt || 0); }); }); },
    save: function (r) { return tx('readwrite', function (s) { return s.put(r); }).then(function () { return true; }).catch(function () { return lsPut([r].concat(lsAll().filter(function (x) { return x.id !== r.id; }))); }); },
    remove: function (id) { return tx('readwrite', function (s) { return s.delete(id); }).catch(function () {}).then(function () { lsPut(lsAll().filter(function (x) { return x.id !== id; })); }); }
  };

  /* ───────── 二、打开文件：每页都给出毫米尺寸和 draw(像素宽) ───────── */
  function fit(w, h, px) { var k = px / w; if (px * h * k > MAX_PX) k = Math.sqrt(MAX_PX / (w * h)); return k; }

  async function openPdf(buf, name, askPw) {
    var L = await need('pdfjs'); L.GlobalWorkerOptions.workerSrc = BASE + 'pdf.worker.min.js';
    var raw = new Uint8Array(buf.slice(0)), quit = false, task = L.getDocument({ data: new Uint8Array(buf.slice(0)), cMapUrl: BASE + 'cmaps/', cMapPacked: true });
    task.onPassword = function (cb, why) { Promise.resolve(askPw ? askPw(why === 2) : null).then(function (p) { if (p === null || p === undefined || p === '') { quit = true; task.destroy(); } else cb(p); }); };
    var pdf; try { pdf = await task.promise; } catch (e) { throw new Error(quit ? '这份 PDF 有打开密码，没输就打不开' : '这份 PDF 打不开，可能没下载完整'); }
    var pages = [], locked = false; try { locked = (await pdf.getPermissions()) !== null; } catch (_) {}
    for (var i = 1; i <= pdf.numPages; i++) pages.push(pdfPage(L, await pdf.getPage(i)));
    return { kind: 'pdf', name: name, raw: raw, locked: locked, pages: pages };
  }
  function pdfPage(L, pg) {
    var vp = pg.getViewport({ scale: 1 });
    return { wMm: vp.width / PT, hMm: vp.height / PT, vp: vp,
      draw: async function (px) { var k = fit(vp.width, vp.height, px), v = pg.getViewport({ scale: k }), c = mk(v.width, v.height, true); await pg.render({ canvasContext: c.getContext('2d'), viewport: v }).promise; return c; },
      lines: async function () { /* 把零碎的字块拼成行，每个字记住自己在哪 */
        var tc = await pg.getTextContent(), rows = [];
        tc.items.forEach(function (t) { if (!t.str || !t.str.trim()) return; var m = L.Util.transform(vp.transform, t.transform), h = Math.hypot(m[2], m[3]) || 10; if (Math.abs(m[1]) > Math.abs(m[0]) * .3) return; rows.push({ s: t.str, x: m[4], y: m[5] - h * .36, w: t.width, h: h }); });
        rows.sort(function (a, b) { return a.y - b.y || a.x - b.x; }); var out = [], cur = null;
        rows.forEach(function (r) { if (!cur || Math.abs(r.y - cur.y) > Math.max(r.h, cur.h) * .5) { cur = { y: r.y, h: r.h, it: [] }; out.push(cur); } cur.it.push(r); });
        return out.map(function (l) { l.it.sort(function (a, b) { return a.x - b.x; }); var s = '', xs = [], end = null; l.it.forEach(function (r) { if (end !== null && r.x - end > r.h * .3) { var n = Math.min(40, Math.round((r.x - end) / (r.h * .5))); for (var j = 0; j < n; j++) { s += ' '; xs.push((end + (r.x - end) * j / n) / PT); } } for (j = 0; j < r.s.length; j++) { s += r.s[j]; xs.push((r.x + r.w * j / r.s.length) / PT); } end = r.x + r.w; }); return { text: s, xs: xs, end: end / PT, y: l.y / PT, h: l.h / PT }; });
      } };
  }

  async function openImages(files) {
    var pages = []; for (var i = 0; i < files.length; i++) {
      var f = files[i], im; try { im = await loadImg(URL.createObjectURL(f)); } catch (e) { throw new Error(heic(f)); }
      pages.push(imgPage(im, f));
    }
    return { kind: 'image', name: files[0].name || '图片.jpg', pages: pages };
  }
  function heic(f) { return /hei[cf]/i.test((f && (f.name + f.type)) || '') ? '这是苹果手机的 HEIC 照片，这个浏览器打不开。用手机直接打开本页来选，或先转成 JPG' : '这张图打不开，换一张试试'; }
  function imgPage(im, f) { var W = im.naturalWidth, H = im.naturalHeight, w = W > H * 1.15 ? 297 : 210;
    return { wMm: w, hMm: w * H / W, file: f, natural: W, draw: async function (px) { var k = fit(W, H, px), c = mk(W * k, H * k, true), t = c.getContext('2d'); t.imageSmoothingQuality = 'high'; t.drawImage(im, 0, 0, c.width, c.height); return c; }, lines: async function () { return []; } }; }

  /* ── Word：在一个干净的小框里按真实页宽排好，再让浏览器自己把每一页画成图 ── */
  var SONG = ['SimSun', '宋体', 'Songti SC', 'STSong', 'Noto Serif CJK SC', 'Source Han Serif SC', 'Noto Serif SC', 'SealSong'], FAM = {
    song: SONG, fang: ['FangSong', '仿宋', 'FangSong_GB2312', 'STFangsong'].concat(SONG), kai: ['KaiTi', '楷体', 'KaiTi_GB2312', 'Kaiti SC', 'STKaiti'].concat(SONG),
    hei: ['SimHei', '黑体', 'Heiti SC', 'STHeiti', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC'], yahei: ['Microsoft YaHei', '微软雅黑', 'PingFang SC', 'Noto Sans CJK SC'], deng: ['DengXian', '等线', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC'] };
  function famKey(n) { n = n.toLowerCase(); return /宋|song|simsun|mingliu|明朝|ming/.test(n) && !/仿宋|fangsong/.test(n) ? 'song' : /仿宋|fangsong/.test(n) ? 'fang' : /楷|kai/.test(n) ? 'kai' : /雅黑|yahei/.test(n) ? 'yahei' : /等线|dengxian/.test(n) ? 'deng' : /黑体|hei/.test(n) ? 'hei' : null; }
  function famStack(v) { if (/var\(/.test(v)) return v; var out = [], last = 'sans-serif', cjk = false; v.split(',').forEach(function (n) { n = n.trim().replace(/^["']|["']$/g, ''); if (!n || /^(serif|sans-serif|monospace)$/.test(n)) return; var k = famKey(n); if (k) { cjk = true; if (k === 'song' || k === 'fang' || k === 'kai') last = 'serif'; FAM[k].forEach(function (x) { if (out.indexOf(x) < 0) out.push(x); }); } else if (out.indexOf(n) < 0) out.push(n); }); if (!cjk) { SONG.forEach(function (x) { out.push(x); }); last = 'serif'; } return out.map(function (n) { return "'" + n.replace(/'/g, '') + "'"; }).join(', ') + ', ' + last; }

  async function openDocx(buf, name) {
    var Z = await need('zip'), raw = new Uint8Array(buf.slice(0)), zip, pagesHint = 0, wps = false; try { zip = await Z.loadAsync(raw); } catch (e) { throw new Error('这份 Word 打不开。旧版 .doc 请先另存为 .docx 或 PDF'); }
    if (!zip.file('word/document.xml')) throw new Error('这不是标准的 Word 文件，请另存为 .docx 或 PDF 再试');
    var app = zip.file('docProps/app.xml'); if (app) { app = await app.async('string'); var m = /<Pages>(\d+)</.exec(app); if (m) pagesHint = +m[1]; wps = /<Application>[^<]*(WPS|Kingsoft)/i.test(app); }
    var D = await need('docx'), fr = document.createElement('iframe'); fr.setAttribute('aria-hidden', 'true'); fr.tabIndex = -1; fr.style.cssText = 'position:fixed;left:-30000px;top:0;width:1600px;height:1200px;border:0;visibility:hidden'; document.body.appendChild(fr);
    try {
      var fd = fr.contentDocument; fd.open(); fd.write('<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"></body></html>'); fd.close();
      var host;
      var part = async function (n) { var f = zip.file('word/' + n); return f ? new DOMParser().parseFromString(await f.async('string'), 'application/xml') : null; }, win = fr.contentWindow;
      var xml = { doc: await part('document.xml'), styles: await part('styles.xml'), settings: await part('settings.xml'), wps: wps }, sb = pageStyles(xml.styles); markBreaks(xml.doc, sb); var fl = await lift(zip, xml.doc), boxes = fl.filter(function (f) { return f.txt; }), zipped = async function (x) { zip.file('word/document.xml', new XMLSerializer().serializeToString(x)); return zip.generateAsync({ type: 'arraybuffer', compression: 'STORE' }); };
      var render = async function (data, x) { var h = fd.createElement('div'); fd.body.appendChild(h); await D.renderAsync(data, h, h, { className: 'docx', inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: true, useBase64URL: true, renderChanges: false, renderComments: false }); fixFonts(fd, h); fixBlank(h); fixBold(win, h); fixLines(win, h, { doc: x, styles: xml.styles, settings: xml.settings, wps: wps }); return h; };
      host = await render(await zipped(xml.doc), xml.doc);
      if (boxes.length) { var bx = boxDoc(xml.doc, boxes), bh = await render(await zipped(bx), bx), as = Array.prototype.slice.call(bh.querySelectorAll('section.docx>article')); boxes.forEach(function (f, i) { if (!as[i]) return; f.art = as[i]; var s = as[i].parentNode.cloneNode(false); s.style.cssText += ';width:' + f.w.toFixed(2) + 'px;min-height:0;padding:' + f.pad.map(function (v) { return v.toFixed(2) + 'px'; }).join(' '); bh.appendChild(s).appendChild(f.art); }); }
      fixTables(win, host, xml); joinSections(host, xml.doc, sb);
      Array.prototype.forEach.call(host.querySelectorAll('td'), function (td) { if (td.rowSpan < 2) return; var tr = td.parentNode, end = tr.parentNode.rows[tr.sectionRowIndex + td.rowSpan - 1], q = end && (end.cells[td.cellIndex] || end.cells[0]), a = win.getComputedStyle(td); if (!q || a.borderBottomStyle !== 'none') return; q = win.getComputedStyle(q); if (q.borderBottomStyle !== 'none') td.style.borderBottom = q.borderBottomWidth + ' ' + q.borderBottomStyle + ' ' + q.borderBottomColor; });
      var css = Array.prototype.map.call(host.querySelectorAll('style'), function (s) { return s.textContent; }).join('\n'); if (fd.fonts) { try { await fd.fonts.load('16px SealSpace', ' '); } catch (_) {} await fd.fonts.ready; } await sleep(30);
      var secs = Array.prototype.slice.call(host.querySelectorAll('section.docx')); if (!secs.length) throw new Error('这份 Word 里没读到内容，请另存为 PDF 再试');
      var pages = [], paras = [], hs = host.querySelectorAll('section.docx>article p'), xs = bodyParas(xml.doc), nPs = xs.length; fl.forEach(function (f) { f.p = hs[hs.length === nPs ? f.k : Math.min(hs.length - 1, Math.round(f.k * hs.length / nPs))]; }); if (hs.length === nPs) xs.forEach(function (p, i) { hs[i].sealK = p.sealK; hs[i].sealPart = !!p.sealPart; if (p.sealFull) pullUp(win, hs[i]); });
      var zs = plan(win, secs, pagesHint); secs.forEach(function (sec, i) { layoutSection(win, sec, zs[i], css, pages, paras, fl); });
      return { kind: 'docx', name: name, raw: raw, pages: pages, paras: paras };
    } finally { fr.remove(); }
  }
  /* 浮动的图和文本框（不占行的那种）：渲染库把它们当成行里的图来排，整页底图一来，字被盖住、页也分错。
   * 先从正文里拿出来，版排好了再按 Word 记的位置摆回去：垫底的放在字下面，别的浮在上面 */
  var NW = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', NP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing', NA = 'http://schemas.openxmlformats.org/drawingml/2006/main', NR = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', webp: 'image/webp', svg: 'image/svg+xml' };
  function els(e, ns, n) { return Array.prototype.slice.call(e.getElementsByTagNameNS(ns, n)); }
  function kid(e, n) { for (e = e && e.firstElementChild; e; e = e.nextElementSibling) if (e.localName === n) return e; return null; }
  function up(e, n) { for (e = e.parentNode; e; e = e.parentNode) if (e.localName === n) return e; return null; }
  function axis(a, n) { var q = kid(a, n), c; if (!q) Array.prototype.forEach.call(a.children, function (e) { if (e.localName === 'AlternateContent') q = els(e, NP, n).pop() || q; }); return { rel: q ? q.getAttribute('relativeFrom') : 'page', at: (c = kid(q, 'align')) ? c.textContent.trim() : '', off: (c = kid(q, 'posOffset')) ? +c.textContent / 9525 : 0 }; }
  function tint(e) { var f = kid(e, 'solidFill'), c = f && f.firstElementChild, v = c && c.getAttribute('val'); return !c ? '' : c.localName === 'srgbClr' ? '#' + v : c.localName === 'prstClr' ? v : /^(bg1|lt1)$/.test(v) ? '#fff' : /^(tx1|dk1|windowText)$/.test(v) ? '#000' : ''; }
  async function lift(zip, x) {
    var ps = bodyParas(x), rel = {}, out = [], rf = zip.file('word/_rels/document.xml.rels'), an = els(x, NP, 'anchor').filter(function (a) { return kid(a, 'wrapNone') && !up(a, 'Fallback') && !up(a, 'txbxContent'); }); if (!an.length) return out;
    if (rf) Array.prototype.forEach.call(new DOMParser().parseFromString(await rf.async('string'), 'application/xml').documentElement.children, function (r) { rel[r.getAttribute('Id')] = r.getAttribute('Target') || ''; });
    for (var i = 0; i < an.length; i++) {
      var a = an[i], g = els(a, NA, 'graphicData')[0], b = g && g.firstElementChild, e = kid(a, 'extent'), f = { k: ps.indexOf(up(a, 'p')), H: axis(a, 'positionH'), V: axis(a, 'positionV'), w: e.getAttribute('cx') / 9525, h: e.getAttribute('cy') / 9525, z: +a.getAttribute('relativeHeight') || 0, behind: /^(1|true)$/.test(a.getAttribute('behindDoc') || '') }, sp = kid(b, 'spPr'), xf = kid(sp, 'xfrm'); if (!b || f.k < 0) continue;
      f.rot = xf ? (+xf.getAttribute('rot') || 0) / 60000 : 0; f.fx = xf && /^(1|true)$/.test(xf.getAttribute('flipH') || '') ? -1 : 1; f.fy = xf && /^(1|true)$/.test(xf.getAttribute('flipV') || '') ? -1 : 1;
      if (b.localName === 'pic') {
        var bl = els(b, NA, 'blip')[0], t = bl && rel[bl.getAttributeNS(NR, 'embed')], m = t && MIME[(/\.(\w+)$/.exec(t) || [])[1]], q = t && zip.file(t.charAt(0) === '/' ? t.slice(1) : 'word/' + t), c = els(b, NA, 'srcRect')[0], cut = function (n) { return c ? (+c.getAttribute(n) || 0) / 1e5 : 0; }; if (!m || !q) continue;
        try { f.im = await loadImg(URL.createObjectURL(new Blob([await q.async('arraybuffer')], { type: m }))); } catch (_) { continue; } f.cut = [cut('l'), cut('t'), cut('r'), cut('b')];
      } else if (b.localName === 'wsp') {
        var bp = kid(b, 'bodyPr'), ln = kid(sp, 'ln'), side = function (n, d) { var v = bp && bp.getAttribute(n); return (v === null || v === undefined || v === '' ? d : +v) / 9525; }; if (bp && !/^(horz)?$/.test(bp.getAttribute('vert') || '')) continue;
        f.txt = els(b, NW, 'txbxContent')[0] || null; f.pad = [side('tIns', 45720), side('rIns', 91440), side('bIns', 45720), side('lIns', 91440)]; f.va = (bp && bp.getAttribute('anchor')) || 't'; f.fill = tint(sp); f.line = tint(ln); f.lw = Math.max(.8, (ln && +ln.getAttribute('w') || 9525) / 9525); f.geo = (kid(sp, 'prstGeom') || { getAttribute: function () { return ''; } }).getAttribute('prst') || ''; if (!f.txt && (!(f.fill || f.line) || !/^(rect|roundRect|ellipse|line|straightConnector1)$/.test(f.geo))) continue;
      } else continue;
      out.push(f); var alt = up(a, 'AlternateContent'), u = alt || up(a, 'drawing') || a; u.parentNode.removeChild(u);
    }
    return out.sort(function (p, q) { return p.z - q.z; });
  }
  /* 文本框里的字：另拼一份 Word，一个框一节，纸就是框的大小，用同一套办法排 */
  function boxDoc(x, boxes) {
    var d = document.implementation.createDocument(null, null, null), mkw = function (n, at) { var e = d.createElementNS(NW, 'w:' + n); Object.keys(at || {}).forEach(function (k) { e.setAttributeNS(NW, 'w:' + k, at[k]); }); return e; }, body = mkw('body'), g = els(x, NW, 'docGrid').pop(); d.appendChild(d.importNode(x.documentElement, false)).appendChild(body);
    boxes.forEach(function (f, i) {
      Array.prototype.forEach.call(f.txt.children, function (c) { body.appendChild(d.importNode(c, true)); }); var p = body.lastElementChild, pr, tw = function (v) { return Math.round(v * 15); }, sc = mkw('sectPr');
      if (!p || p.localName !== 'p' || (i && p === boxes[i - 1].end)) p = body.appendChild(mkw('p')); f.end = p; pr = kid(p, 'pPr') || p.insertBefore(mkw('pPr'), p.firstChild); sc.appendChild(mkw('pgSz', { w: tw(f.w), h: tw(f.h) + i })); sc.appendChild(mkw('pgMar', { top: tw(f.pad[0]), right: tw(f.pad[1]), bottom: tw(f.pad[2]), left: tw(f.pad[3]), header: 0, footer: 0, gutter: 0 })); if (g) sc.appendChild(d.importNode(g, true)); pr.appendChild(sc);
    });
    els(d, NW, 'lastRenderedPageBreak').concat(els(d, NW, 'br').filter(function (e) { return e.getAttributeNS(NW, 'type') === 'page'; })).forEach(function (e) { e.parentNode.removeChild(e); }); body.appendChild(d.importNode(els(d, NW, 'sectPr').pop(), true)); return d;
  }
  /* 正文最外层的段和表，内容控件拆开看 */
  function tops(x) { var out = []; (function walk(e) { Array.prototype.forEach.call(e ? e.children : [], function (c) { if (c.localName === 'sdt') walk(kid(c, 'sdtContent')); else if (c.localName === 'p' || c.localName === 'tbl') out.push(c); }); })(els(x, NW, 'body')[0]); return out; }
  function yes(e) { return !!e && !/^(0|false|off)$/.test(e.getAttributeNS(NW, 'val') || '1'); }
  function newPage(e) { return e.localName === 'br' && e.getAttributeNS(NW, 'type') === 'page'; }
  function sidOf(p) { var s = kid(kid(p, 'pPr'), 'pStyle'); return s ? s.getAttributeNS(NW, 'val') : ''; }
  /* 样式里写着「段前分页」的 */
  function pageStyles(st) { var all = {}, out = {}; if (st) els(st, NW, 'style').forEach(function (s) { var b = kid(s, 'basedOn'), q = kid(kid(s, 'pPr'), 'pageBreakBefore'); all[s.getAttributeNS(NW, 'styleId')] = { up: b && b.getAttributeNS(NW, 'val'), on: q ? yes(q) : null }; }); Object.keys(all).forEach(function (k) { var s = all[k], n = 0; while (s && s.on === null && n++ < 12) s = all[s.up]; if (s && s.on) out[k] = true; }); return out; }
  /* 从哪里另起一页：手动换页、段前分页、Word 上次存盘记下的换页处，统一成「这一段末尾换页」。段中间换页的拆成两段，记住原来是第几段 */
  function markBreaks(x, sb) {
    bodyParas(x).forEach(function (p, i) { p.sealK = i; }); var full = false, prev = null, mkw = function (n) { return x.createElementNS(NW, 'w:' + n); };
    var brk = function (p, soft) { var r = mkw('r'), b = mkw('br'); b.setAttributeNS(NW, 'w:type', 'page'); if (soft) b.setAttribute('seal', 'soft'); r.appendChild(b); p.appendChild(r); full = false; };
    var before = function (p, soft) { if (!full) return; if (!prev || prev.localName !== 'p' || kid(kid(prev, 'pPr'), 'sectPr')) { var q = mkw('p'), pr = q.appendChild(mkw('pPr')), sp = pr.appendChild(mkw('spacing')); sp.setAttributeNS(NW, 'w:line', '20'); sp.setAttributeNS(NW, 'w:lineRule', 'exact'); q.sealK = p.sealK; q.sealPart = true; p.parentNode.insertBefore(q, p); prev = q; } brk(prev, soft); };
    var solid = function (e) { return /^(drawing|pict|object|AlternateContent|sym)$/.test(e.localName) || (e.localName !== 'rPr' && !!e.textContent.trim()); };
    tops(x).forEach(function (p) {
      if (p.localName === 'tbl') { full = true; prev = p; return; } var pr = kid(p, 'pPr'); if (sb[sidOf(p)]) full = false; else if (yes(kid(pr, 'pageBreakBefore'))) before(p);
      for (var turn = 0; turn < 40; turn++) {
        var hit = null, seen = false, kids = Array.prototype.slice.call(p.children); for (var i = 0; i < kids.length && !hit; i++) { if (kids[i].localName !== 'r') { if (kids[i].localName !== 'pPr' && solid(kids[i])) seen = true; continue; } for (var e = kids[i].firstElementChild; e; e = e.nextElementSibling) { if (e.localName === 'lastRenderedPageBreak' || (newPage(e) && !e.sealOk)) { hit = e; break; } if (solid(e)) seen = true; } }
        if (!hit) { if (seen) full = true; break; }
        var r = hit.parentNode, soft = hit.localName === 'lastRenderedPageBreak', q = p.cloneNode(false), qr = r.cloneNode(false), n; if (soft && !seen) { r.removeChild(hit); before(p, true); continue; } if (soft && !full && !seen) { r.removeChild(hit); continue; }
        if (kid(r, 'rPr')) qr.appendChild(kid(r, 'rPr').cloneNode(true)); while ((n = hit.nextSibling)) qr.appendChild(n); r.removeChild(hit); q.appendChild(qr); while ((n = r.nextSibling)) q.appendChild(n); if (seen) full = true;
        if (!soft && !Array.prototype.some.call(q.children, solid)) { brk(p, false); p.lastElementChild.firstElementChild.sealOk = true; while (q.firstChild) p.appendChild(q.firstChild); break; }
        pr = kid(p, 'pPr'); if (pr) { var c = pr.cloneNode(true), sc = kid(pr, 'sectPr'), nu = kid(c, 'numPr'), ind = kid(c, 'ind'), sb0 = kid(c, 'spacing'); if (sc) pr.removeChild(sc); if (soft) { if (nu) c.removeChild(nu); if (ind) ['firstLine', 'firstLineChars', 'hanging', 'hangingChars'].forEach(function (k) { ind.removeAttributeNS(NW, k); }); if (sb0) ['before', 'beforeLines', 'beforeAutospacing'].forEach(function (k) { sb0.removeAttributeNS(NW, k); }); } q.insertBefore(c, q.firstChild); }
        q.sealK = p.sealK; q.sealPart = true; p.parentNode.insertBefore(q, p.nextSibling); full = true; brk(p, soft); p.lastElementChild.firstElementChild.sealOk = true; p.sealFull = soft; p = q;
      }
      if (kid(kid(p, 'pPr'), 'sectPr')) full = false; prev = p;
    });
  }
  /* 每一段内容各在一个框里：连续分节的接到前一个框后面，空壳丢掉；后面跟着「上次存盘换页」的，记住它本来正好一页 */
  function joinSections(host, x, sb) {
    var sp = els(x, NW, 'sectPr').filter(function (s) { return s.parentNode.localName !== 'sectPrChange' && !up(s, 'txbxContent'); }), kinds = [], n = 0, secs = Array.prototype.slice.call(host.querySelectorAll('section.docx'));
    tops(x).forEach(function (p) { if (p.localName !== 'p') return; if (sb[sidOf(p)]) kinds.push({}); if (kid(kid(p, 'pPr'), 'sectPr')) { kinds.push({ s: sp[++n] }); return; } var b = null; Array.prototype.forEach.call(p.children, function (r) { if (!b && r.localName === 'r') b = Array.prototype.filter.call(r.children, newPage)[0] || null; }); if (b) kinds.push({ soft: b.getAttribute('seal') === 'soft' }); });
    var ok = secs.length === kinds.length + 1, cur = null;
    secs.forEach(function (sec, i) {
      var a = sec.querySelector('article'), k = ok && i ? kinds[i - 1] : null, t = k && k.s && kid(k.s, 'type'); if (!a || !a.querySelector('p')) { if (secs.length > 1) sec.remove(); return; }
      if (cur && t && t.getAttributeNS(NW, 'val') === 'continuous') { var to = cur.querySelector('article'), mix = (a.style.columnCount || '') !== (to.style.columnCount || ''); if (mix) { to = to.appendChild(a.ownerDocument.createElement('div')); to.style.cssText = a.style.cssText; } while (a.firstChild) to.appendChild(a.firstChild); sec.remove(); } else cur = sec;
      if (ok && kinds[i] && kinds[i].soft) cur.setAttribute('data-tight', '1');
    });
    var tr = els(x, NW, 'tr').filter(function (r) { return !up(r, 'txbxContent') && !up(r, 'Fallback'); }), hr = host.querySelectorAll('section.docx>article tr'); if (tr.length === hr.length) tr.forEach(function (r, i) { if (yes(kid(kid(r, 'trPr'), 'cantSplit'))) hr[i].setAttribute('data-keep', '1'); });
  }
  /* 只有一个空格的小字体（284 字节）：宋体、仿宋这些字的空格在 Word 里是半个字宽，替代字体的空格窄一半，签字栏会整行错位 */
  var SPACE = '@font-face{font-family:SealSpace;src:url(data:font/woff2;base64,d09GMgABAAAAAAE0AAoAAAAAAoAAAADrAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAAPAocNgE2AiQDBgsGAAQgBWYHJhvdAciuCuzGxztM6TViGTzCD9Wxt45BxPNfV++53e+vS/lUKLxqACQCn2AoZKGkfLOM3hDHcdKvpeVxSCkq4YTkGWgSR+hqhcBqtuPdCAY8GvKA/0YTiQMrwJQSGGjAAQWY25jgsBPUmI0VQeMGvajnO8wUkw563WJwK/7jJgjwoBs6rhnVyj3mSjSD2zSBy6ePCRQADRSCwgxQINRmtquH0QgE4a36y8M/6l/w6YvaA3lvI7oGQoeWbw/pppApZ4KmCK3xVHkRECsENAsrXWolzo7em727yyCWGq9Rg0AwpP1CIUftDTgmMDgAAAA=) format("woff2")}';
  function fixFonts(fd, host) {
    var own = {}, fat = {}, no = 0, styles = Array.prototype.slice.call(host.querySelectorAll('style')), faces = styles.filter(function (s) { return /^\s*@font-face/.test(s.textContent); }), big = faces.reduce(function (n, s) { return n + s.textContent.length; }, 0) > 6e6;
    faces.forEach(function (s) { if (big) { s.remove(); return; } s.textContent = s.textContent.replace(/font-family\s*:\s*([^;}]+)/i, function (a, n) { n = n.trim().replace(/^["']|["']$/g, ''); return 'font-family:' + (own[n] = own[n] || 'SealOwn' + ++no); }); if (/font-weight\s*:\s*(bold|[6-9]00)/i.test(s.textContent)) fat[/SealOwn\d+/.exec(s.textContent)[0]] = 1; }); host.sealFat = fat;
    var swap = function (v) { var ns = v.split(',').map(function (n) { return n.replace(/["']/g, '').trim(); }), mine = ns.map(function (n) { return own[n]; }).filter(Boolean); return (famKey(ns[0]) ? 'SealSpace, ' : '') + (/^(华文|ST[A-Z])/.test(ns[0]) ? 'SealST, ' : '') + mine.map(function (n) { return n + ', '; }).join('') + famStack(v); };
    styles.forEach(function (s) { if (faces.indexOf(s) >= 0) return; s.textContent = s.textContent.replace(/(font-family\s*:\s*|--[\w-]*font\s*:\s*)([^;}]+)/gi, function (a, k, v) { return k + swap(v); }); });
    Array.prototype.forEach.call(host.querySelectorAll('[style*="font-family"]'), function (e) { e.style.fontFamily = swap(e.style.fontFamily); });
    var st = fd.createElement('style'); st.textContent = SPACE; host.insertBefore(st, host.firstChild);
  }
  /* 表格左右摆在哪：比正文宽的居中表两边都伸出去，不是只往右伸；没写缩进的，Word 让格子里的字对齐正文，表线往左伸一点（2013 以后的新格式不伸） */
  function fixTables(win, host, xml) {
    var ts = host.querySelectorAll('section.docx>article table'), xs = els(xml.doc, NW, 'tbl').filter(function (t) { return !up(t, 'txbxContent') && !up(t, 'Fallback'); }), same = xs.length === ts.length, neu = !!xml.settings && els(xml.settings, NW, 'compatSetting').some(function (c) { return c.getAttributeNS(NW, 'name') === 'compatibilityMode' && +c.getAttributeNS(NW, 'val') >= 15; }), at = function (e, n) { return e ? e.getAttributeNS(NW, n) : null; };
    Array.prototype.forEach.call(ts, function (t, i) {
      var pr = same ? kid(xs[i], 'tblPr') : null, gs = same ? els(kid(xs[i], 'tblGrid') || xs[i], NW, 'gridCol').map(function (g) { return +at(g, 'w') || 0; }) : [], tl = kid(pr, 'tblLayout');
      /* 写明固定列宽的，照列宽排；不写死的话，格子里放得宽的东西会把别的列挤扁 */
      if (tl && at(tl, 'type') === 'fixed' && gs.length && gs.every(Boolean) && t.querySelectorAll(':scope>colgroup>col').length === gs.length) { t.style.tableLayout = 'fixed'; t.style.width = gs.reduce(function (a, b) { return a + b; }, 0) / 15 + 'px'; }
      var td = t.parentNode.closest('td'); if (td) { /* 套在格子里的，比格子宽就按比例收进来 */
        var ts0 = win.getComputedStyle(td), room = td.clientWidth - (parseFloat(ts0.paddingLeft) || 0) - (parseFloat(ts0.paddingRight) || 0), cols = t.querySelectorAll(':scope>colgroup>col'), all = gs.reduce(function (a, b) { return a + b; }, 0);
        if (all && cols.length === gs.length && t.getBoundingClientRect().width > room + 2) { Array.prototype.forEach.call(cols, function (c, j) { c.style.width = (gs[j] / all * 100).toFixed(3) + '%'; }); t.style.tableLayout = 'fixed'; t.style.width = '100%'; } return; }
      var fl = kid(pr, 'tblpPr'), box = t.parentNode, cs = win.getComputedStyle(box), cw = box.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0), tw = t.getBoundingClientRect().width, jc = at(kid(pr, 'jc'), 'val') || (/margin-left:\s*auto/.test(t.getAttribute('style') || '') ? 'center' : ''), ind = kid(pr, 'tblInd'), c = t.rows[0] && t.rows[0].cells[0], x = 0;
      if (parseInt(cs.columnCount, 10) > 1) return; if (fl) { jc = at(fl, 'tblpXSpec') || ''; x = (+at(fl, 'tblpX') || 0) / 15 - (at(fl, 'horzAnchor') === 'page' ? parseFloat(win.getComputedStyle(t.closest('section')).paddingLeft) || 0 : 0); } else x = (ind && at(ind, 'type') !== 'pct' ? (+at(ind, 'w') || 0) / 15 : 0) - (neu || !c ? 0 : parseFloat(win.getComputedStyle(c).paddingLeft) || 0);
      x = jc === 'center' ? (cw - tw) / 2 : /^(right|end)$/.test(jc) ? cw - tw : x; t.style.marginLeft = x.toFixed(2) + 'px'; t.style.marginRight = '0';
    });
  }
  /* 「“　　”」「（　　）」这种留空：Word 不让后引号、后括号跑到行首，整个留空一起挪到下一行；浏览器会从空格后面断开 */
  function fixBlank(host) {
    Array.prototype.forEach.call(host.querySelectorAll('section.docx p'), function (p) { var t = p.textContent, re = /[“‘（【《〈(\[] {2,30}[”’）】》〉)\]]/g, m, on = [], w, n, at = 0; if (t.length > 4000) return; while ((m = re.exec(t))) on.push([m.index + 1, m.index + m[0].length - 1]); if (!on.length) return; w = p.ownerDocument.createTreeWalker(p, 4);
      while ((n = w.nextNode())) { var a = at, d = n.data; at += d.length; on.forEach(function (q) { var i = Math.max(q[0], a), j = Math.min(q[1], a + d.length); if (i < j) d = d.slice(0, i - a) + '\u00a0'.repeat(j - i) + d.slice(j - a); }); if (d !== n.data) n.data = d; } });
  }
  /* 没带粗体那一份的字体，粗体是浏览器自己描的：苹果内核把每个字撑宽 1 像素，一行会多折一次；谷歌内核粗得看不出。统一成正常字重加描边，字宽不变 */
  function fixBold(win, host) {
    var t = host.appendChild(host.ownerDocument.createElement('span')), memo = {}, wide = function (f, w) { t.style.fontFamily = f; t.style.fontWeight = w; return t.getBoundingClientRect().width; }; t.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font-size:32px'; t.textContent = '国国国国国国国国';
    Array.prototype.forEach.call(host.querySelectorAll('section.docx span'), function (s) { if (!s.firstChild || s.firstChild.nodeType !== 3) return; var c = win.getComputedStyle(s), f = c.fontFamily, own = /SealOwn\d+/.exec(f); if (+c.fontWeight < 600) return; if (!(f in memo)) memo[f] = own ? !host.sealFat[own[0]] : wide(f, 700) - wide(f, 400) > 2; if (memo[f]) { s.style.fontWeight = '400'; s.style.webkitTextStroke = '.034em'; } }); t.remove();
  }
  var LATIN = { calibri: 1.2207, cambria: 1.1724, 'times new roman': 1.1494, arial: 1.1494, 'comic sans ms': 1.3936, consolas: 1.1709, tahoma: 1.207, verdana: 1.2153, georgia: 1.1362, 'courier new': 1.1328, 'segoe ui': 1.33 };
  /* 行距：渲染库按「字号的几倍」排，Word 按「这种字天生的行高」排，还要对齐文档网格。照 Word 的算法重算一遍 */
  function fixLines(win, host, xml) {
    var W = NW, val = function (e, n) { return e ? e.getAttributeNS(W, n || 'val') : null; }, on = function (e) { return e ? !/^(0|false|off)$/.test(val(e) || '1') : null; };
    var secs = xml.doc.getElementsByTagNameNS(W, 'docGrid'), g = secs[secs.length - 1], pitch = g && /^(lines|linesAndChars|snapToChars)$/.test(val(g, 'type') || '') ? (+val(g, 'linePitch') || 0) / 15 : 0, styles = {}, def = '', base = null;
    if (xml.styles) { Array.prototype.forEach.call(xml.styles.getElementsByTagNameNS(W, 'style'), function (s) { var id = val(s, 'styleId'); styles[id] = { up: val(kid(s, 'basedOn')), snap: on(kid(kid(s, 'pPr'), 'snapToGrid')) }; if (val(s, 'type') === 'paragraph' && /^(1|true|on)$/.test(val(s, 'default') || '')) def = id; }); var d = xml.styles.getElementsByTagNameNS(W, 'pPrDefault')[0]; base = on(kid(kid(d, 'pPr'), 'snapToGrid')); }
    var inTbl = xml.settings && on(xml.settings.getElementsByTagNameNS(W, 'adjustLineHeightInTable')[0]) === true, ps = bodyParas(xml.doc), hs = Array.prototype.slice.call(host.querySelectorAll('section.docx>article p')), same = ps.length === hs.length;
    var mark = function (t) { return t.replace(/line-height\s*:\s*([\d.]+)\s*(?=[;}]|$)/g, 'line-height:normal;--lx:$1;--la:0').replace(/line-height\s*:\s*calc\(100% \+ ([\d.]+)(pt|px)\)/g, function (a, n, u) { return 'line-height:normal;--lx:1;--la:' + (u === 'pt' ? n * 4 / 3 : n); }); };
    Array.prototype.forEach.call(host.querySelectorAll('style'), function (s) { s.textContent = mark(s.textContent); });
    Array.prototype.forEach.call(host.querySelectorAll('[style*="line-height"]'), function (e) { var o = e.getAttribute('style'), n = mark(o); if (n !== o) e.setAttribute('style', n); });
    var todo = []; Array.prototype.forEach.call(host.querySelectorAll('section.docx p'), function (p) {
      var z = p.lastChild; while (z && z.lastChild) z = z.lastChild; if (z && z.nodeName === 'BR') z.parentNode.appendChild(p.ownerDocument.createTextNode('\u200b'));
      var i = same ? hs.indexOf(p) : -1, w = i >= 0 ? ps[i] : null, pr = kid(w, 'pPr'), txt = p.textContent; if (w && !txt.trim()) { var sz = +val(kid(kid(pr, 'rPr'), 'sz')); if (sz) p.style.fontSize = sz / 2 + 'pt'; }
      var c = win.getComputedStyle(p); if (c.lineHeight !== 'normal') return; var fs = 0, sp = [], han = /[\u2e80-\u9fff\uf900-\uffef]/.test(txt), fam = c.fontFamily; Array.prototype.forEach.call(p.querySelectorAll('span'), function (s) { if (!s.firstChild || s.firstChild.nodeType !== 3) return; var k = win.getComputedStyle(s), z = parseFloat(k.fontSize); sp.push([s, k.fontSize, k.fontFamily]); if (z > fs && s.textContent.trim()) { fs = z; fam = k.fontFamily; } }); if (!fs) fs = parseFloat(c.fontSize);
      var key = null, lat = 0, one = fam.split(',').map(function (n) { return n.replace(/["']/g, '').trim(); }); one.some(function (n) { if (!lat) lat = LATIN[n.toLowerCase()] || 0; return (key = famKey(n)); }); var snap = pitch > 0, ea = /SealST/.test(fam) ? 1.69 : key === 'yahei' ? (xml.wps ? 1.32 : 1.72) : xml.wps && key !== 'deng' ? 1.141 : 1.3, nat = fs * (han ? (xml.wps ? Math.max(ea, lat) : ea) : /^SealSpace/.test(one[0]) || /^[^a-z]*$/i.test(one[0]) ? ea : lat || 1.17);
      if (snap && w) { var s = on(kid(pr, 'snapToGrid')), id = val(kid(pr, 'pStyle')) || def, n = 0; while (s === null && id && styles[id] && n++ < 12) { s = styles[id].snap; id = styles[id].up; } if (s === null) s = base; if (s === false) snap = false; } if (snap && !inTbl && p.closest('table')) snap = false;
      var lx = parseFloat(c.getPropertyValue('--lx')) || 1; if (snap && (!xml.wps || Math.abs(lx - 1) < .01)) nat = Math.ceil(nat / pitch - (xml.wps ? .005 : .03)) * pitch; todo.push([p, Math.max(nat * lx, parseFloat(c.getPropertyValue('--la')) || 0), fs + 'px', fam, sp]);
    });
    todo.forEach(function (t) {
      var p = t[0], h = t[1].toFixed(2) + 'px'; p.style.lineHeight = h; if (!p.textContent) { if (!p.querySelector('img,svg')) p.style.minHeight = h; return; }
      if (t[4].length) { t[4].forEach(function (q) { q[0].style.fontSize = q[1]; q[0].style.fontFamily = q[2]; }); p.style.fontSize = t[2]; p.style.fontFamily = t[3]; }
      Array.prototype.forEach.call(p.querySelectorAll('span,a'), function (e) { e.style.lineHeight = '0'; });
    });
    if (Math.abs(todo.reduce(function (n, t) { return n + (t[1] % 1); }, 0)) > 1) todo.map(function (t) { var fl = Math.floor(t[1]), n = t[0].offsetHeight / fl; return t[0].textContent && fl !== t[1] && Math.abs(n - Math.round(n)) < .001 ? [t[0], Math.round(n) * t[1]] : null; }).forEach(function (q) { if (q) q[0].style.minHeight = q[1].toFixed(2) + 'px'; });
  }
  function bodyParas(x) { var W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', body = x.getElementsByTagNameNS(W, 'body')[0]; return Array.prototype.filter.call(body.getElementsByTagNameNS(W, 'p'), function (p) { for (var e = p.parentNode; e && e !== body; e = e.parentNode) if (e.localName === 'txbxContent' || e.localName === 'Fallback') return false; return true; }); }
  function pullUp(win, p) { var mh = p.style.minHeight; p.style.minHeight = ''; var h = p.offsetHeight, k = 0, ss = [p].concat(Array.prototype.slice.call(p.querySelectorAll('span'))).map(function (e) { return [e, e.style.letterSpacing, parseFloat(win.getComputedStyle(e).letterSpacing) || 0]; }); while (k++ < 7) { ss.forEach(function (q) { q[0].style.letterSpacing = (q[2] - .16 * k).toFixed(2) + 'px'; }); if (p.offsetHeight < h - 6) { p.style.textAlignLast = 'justify'; if (mh) p.style.minHeight = (parseFloat(mh) * p.offsetHeight / h).toFixed(2) + 'px'; return; } } p.style.minHeight = mh; ss.forEach(function (q) { q[0].style.letterSpacing = q[1]; }); }
  /* 要缩小时排得宽一点、整体缩着画：字号不变，量的时候和画的时候行高才一样 */
  function cutUp(win, sec, zoom) {
    var art = sec.querySelector('article'), cs = win.getComputedStyle(sec), W = sec.offsetWidth, H = parseFloat(cs.minHeight) || W * 297 / 210; [['display', 'flow-root'], ['width', (100 / zoom).toFixed(3) + '%'], ['transform', 'scale(' + zoom + ')'], ['transformOrigin', '0 0']].forEach(function (q) { art.style[q[0]] = zoom === 1 ? '' : q[1]; });
    var top = art.getBoundingClientRect().top - sec.getBoundingClientRect().top, avail = Math.max(60, H - top - (parseFloat(cs.paddingBottom) || 0)), cols = parseInt(win.getComputedStyle(art).columnCount, 10) > 1, cuts = [0], aTop = art.getBoundingClientRect().top, ht = art.getBoundingClientRect().height; if (cols && ht > avail) H += ht - avail, avail = ht;
    if (ht > avail + 2) { var bx = lineBoxes(win, art, aTop, avail), y0 = 0, last = bx.length ? bx.reduce(function (m, b) { return Math.max(m, b[1]); }, 0) : ht; while (last - y0 > avail + 1 && cuts.length < 400) { var lim = y0 + avail, cut = lim; for (var i = 0; i < bx.length; i++) if (bx[i][1] > lim + .5) { if (bx[i][0] > y0 + 8) cut = Math.min(cut, bx[i][0]); break; } cuts.push(cut); y0 = cut; } }
    return { art: art, W: W, H: H, top: top, avail: avail, aTop: aTop, ht: ht, cuts: cuts };
  }
  /* 各家字体的行高差一点点，会多出几行、多出一页。Word 记着总页数，也记着上次在哪换页：多了就挑离「少一页」最近的那一节，整体稍微缩一点 */
  function plan(win, secs, hint) {
    var g = secs.map(function (s) { var m = cutUp(win, s, 1); return { s: s, n: m.cuts.length, r: m.avail * (m.cuts.length - 1) / m.ht, a: m.avail, h: m.ht, z: 1 }; }), sum = function () { return g.reduce(function (a, q) { return a + q.n; }, 0); };
    var less = function (q) { for (var z = Math.min(.996, Math.sqrt(q.r) + .004); z >= .875; z -= .006) { var m = cutUp(win, q.s, z); if (m.cuts.length < q.n) { q.z = z; q.n = m.cuts.length; q.r = q.a * (q.n - 1) / q.h; return; } } q.r = 0; };
    g.forEach(function (q) { if (q.n > 1 && q.r > .84 && q.s.hasAttribute('data-tight')) less(q); }); for (var t = 0; hint && sum() > hint && t < 60; t++) { var b = null; g.forEach(function (q) { if (q.n > 1 && q.r > .8 && (!b || q.r > b.r)) b = q; }); if (!b) break; less(b); }
    return g.map(function (q) { return q.z; });
  }
  /* 一行末尾挂到页边外的空格，带下划线的会伸出一截横线：换成不占宽的，断行不变 */
  function trimHang(win, art) {
    var g = win.document.createRange(), one = function (n, i) { g.setStart(n, i); g.setEnd(n, i + 1); return g.getBoundingClientRect(); };
    Array.prototype.forEach.call(art.querySelectorAll('p'), function (p) {
      if (!/[ \u3000][^]*\S/.test(p.textContent)) return; var w = win.document.createTreeWalker(p, 4), n, on = [], R = p.getBoundingClientRect().right + 1; while ((n = w.nextNode())) if (/[ \u3000]/.test(n.data)) on.push(n);
      on.forEach(function (n) { g.selectNodeContents(n); if (g.getBoundingClientRect().right <= R || !/underline/.test(win.getComputedStyle(n.parentNode).textDecorationLine || win.getComputedStyle(n.parentNode).textDecoration)) return; n.data = n.data.replace(/[ \u3000]+/g, function (m, at) { return at + m.length === n.data.length && !after(p, n) ? m : one(n, at + m.length - 1).right > R ? '\u200b' : m; }); });
    });
    function after(p, n) { g.setStartAfter(n); g.setEndAfter(p.lastChild); return /\S/.test(g.toString()); }
  }
  function layoutSection(win, sec, zoom, css, pages, paras, fl) {
    var g = cutUp(win, sec, zoom), art = g.art; trimHang(win, art); var W = g.W, H = g.H, top = g.top, aTop = g.aTop, ht = g.ht, cuts = g.cuts, mm = 25.4 / 96;
    var pOf = function (y) { for (var i = cuts.length - 1; i > 0; i--) if (y >= cuts[i] - 1) return i; return 0; }, sl = sec.getBoundingClientRect().left, put = putBack(win, sec, art, fl || [], { W: W, H: H, top: top, aTop: aTop, sl: sl, cuts: cuts, pOf: pOf });
    var base = pages.length, shut = cuts.length < 2 ? [] : Array.prototype.filter.call(art.querySelectorAll('table'), function (t) { return !t.parentNode.closest('td') && t.rows[0] && t.rows[0].cells[0]; }).map(function (t) { var r = t.getBoundingClientRect(), k = win.getComputedStyle(t.rows[Math.min(1, t.rows.length - 1)].cells[0]); return [r.top - aTop, r.bottom - aTop, r.left - sl, r.width, k.borderLeftStyle === 'none' ? '' : (parseFloat(k.borderLeftWidth) || 1) + 'px ' + k.borderLeftStyle + ' ' + k.borderLeftColor]; }).filter(function (q) { return q[4]; }); cuts.forEach(function (y, i) { var y1 = i + 1 < cuts.length ? cuts[i + 1] : Math.max(ht, y + 1), c = sec.cloneNode(true); [y, i + 1 < cuts.length ? y1 : 0].forEach(function (v) { if (v) shut.forEach(function (q) { if (v <= q[0] + 1 || v >= q[1] - 1) return; var d = c.appendChild(sec.ownerDocument.createElement('div')); d.setAttribute('style', 'position:absolute;z-index:2;left:' + q[2].toFixed(2) + 'px;width:' + q[3].toFixed(2) + 'px;top:' + (top + v - y - (v === y ? 0 : 1)).toFixed(2) + 'px;height:0;border-top:' + q[4]); }); }); pages.push(docxPage(c, css, W, H, y, y1, zoom, pages.length, put[i])); });
    put.forEach(function (a, i) { a.forEach(function (q) { var f = q.f; if (!f.art || f.rot) return; var s2 = f.art.parentNode.getBoundingClientRect().left, t2 = f.art.getBoundingClientRect().top; Array.prototype.forEach.call(f.art.querySelectorAll('p'), function (p) { paraLines(win, p, t2).forEach(function (l) { pages[base + i].text.push({ text: l.text, xs: l.xs.map(function (x) { return (x - s2 + q.x) * mm; }), end: (l.end - s2 + q.x) * mm, y: (q.y + f.pad[0] + f.dy + l.y) * mm, h: l.h * mm }); }); }); }); });
    Array.prototype.forEach.call(art.querySelectorAll('p'), function (p) { var r = p.getBoundingClientRect(), y = r.top - aTop, k = pOf(y); paras.push({ page: base + k, y: (top + y - cuts[k]) * mm, h: r.height * mm, cell: !!p.closest('table'), k: p.sealK, part: !!p.sealPart }); var ls = paraLines(win, p, aTop); ls.forEach(function (l) { var q = pOf(l.y); pages[base + q].text.push({ text: l.text, xs: l.xs.map(function (x) { return (x - sl) * mm; }), end: (l.end - sl) * mm, y: (top + l.y - cuts[q]) * mm, h: l.h * mm }); }); });
  }
  /* 拿出来的图和文本框各在哪一页、什么位置：照 Word 记的，按纸、按页边、按那一栏、按那一段算 */
  function putBack(win, sec, art, fl, g) {
    var cs = win.getComputedStyle(sec), num = function (n) { return parseFloat(cs[n]) || 0; }, ml = num('paddingLeft'), mr = num('paddingRight'), mb = num('paddingBottom'), out = g.cuts.map(function () { return []; });
    fl.forEach(function (f) {
      if (!f.p || !art.contains(f.p)) return; var r = f.p.getBoundingClientRect(), y = r.top - g.aTop, k = g.pOf(y), py = g.top + y - g.cuts[k], td = f.p.closest('td'), tr = td && td.getBoundingClientRect(), col = td ? [tr.left - g.sl + (parseFloat(win.getComputedStyle(td).paddingLeft) || 0), tr.width] : [ml, g.W - ml - mr], q = { f: f };
      var h = { page: [0, g.W], margin: [ml, g.W - ml - mr], leftMargin: [0, ml], insideMargin: [0, ml], rightMargin: [g.W - mr, mr], outsideMargin: [g.W - mr, mr], character: [r.left - g.sl, 0] }[f.H.rel] || col, v = { page: [0, g.H], margin: [g.top, g.H - g.top - mb], topMargin: [0, g.top], insideMargin: [0, g.top], bottomMargin: [g.H - mb, mb], outsideMargin: [g.H - mb, mb] }[f.V.rel] || [py, 0];
      var at = function (a, b, s) { return a.at === 'center' ? b[0] + (b[1] - s) / 2 : /^(right|bottom|outside)$/.test(a.at) ? b[0] + b[1] - s : b[0] + (a.at ? 0 : a.off); };
      if (f.art) { var room = f.h - f.pad[0] - f.pad[2] - f.art.getBoundingClientRect().height; f.dy = f.va === 'ctr' ? Math.max(0, room / 2) : f.va === 'b' ? Math.max(0, room) : 0; }
      q.x = at(f.H, h, f.w); q.y = at(f.V, v, f.h); if (!f.im) q.el = boxEl(q); out[k].push(q);
    });
    return out;
  }
  /* 一个文本框或形状：底色、边线、里面的字 */
  function boxEl(q) {
    var f = q.f, d = document.createElement('div'), css = 'position:absolute;left:' + q.x.toFixed(2) + 'px;top:' + q.y.toFixed(2) + 'px;width:' + f.w.toFixed(2) + 'px;height:' + f.h.toFixed(2) + 'px;' + (f.rot ? 'transform:rotate(' + f.rot + 'deg);' : '');
    if (/^(line|straightConnector1)$/.test(f.geo)) { var N = 'http://www.w3.org/2000/svg', v = document.createElementNS(N, 'svg'), l = document.createElementNS(N, 'line'), set = function (e, o) { Object.keys(o).forEach(function (k) { e.setAttribute(k, o[k]); }); }; set(v, { width: Math.max(1, f.w), height: Math.max(1, f.h), style: 'position:absolute;left:0;top:0;overflow:visible' }); set(l, { x1: f.fx < 0 ? f.w : 0, y1: f.fy < 0 ? f.h : 0, x2: f.fx < 0 ? 0 : f.w, y2: f.fy < 0 ? 0 : f.h, stroke: f.line || '#000', 'stroke-width': f.lw }); v.appendChild(l); d.appendChild(v); }
    else css += (f.fill ? 'background:' + f.fill + ';' : '') + (f.geo === 'ellipse' ? 'border-radius:50%;' : f.geo === 'roundRect' ? 'border-radius:' + (Math.min(f.w, f.h) / 6).toFixed(1) + 'px;' : '') + (f.line ? 'box-shadow:0 0 0 ' + f.lw / 2 + 'px ' + f.line + ',inset 0 0 0 ' + f.lw / 2 + 'px ' + f.line + ';' : '');
    d.setAttribute('style', css); if (f.art) { var s = f.art.parentNode.cloneNode(true); s.style.cssText += ';position:absolute;left:0;top:0;margin:0;box-shadow:none;background:none;overflow:visible;min-height:0;height:auto;width:' + f.w.toFixed(2) + 'px;padding-top:' + (f.pad[0] + f.dy).toFixed(2) + 'px'; d.appendChild(s); } return d;
  }
  /* 一段里每一行从哪到哪。照字真在的位置算：苹果的浏览器行高只取整数，省下的都堆在段尾，拿段高平分会切到半行字 */
  function rowsOf(win, c, aTop) {
    var r = c.getBoundingClientRect(), g = win.document.createRange(); g.selectNodeContents(c); var rs = Array.prototype.slice.call(g.getClientRects()).concat(Array.prototype.map.call(c.querySelectorAll('img,svg,canvas'), function (e) { return e.getBoundingClientRect(); })).filter(function (q) { return q.height > 1; }).map(function (q) { return [q.top - aTop, q.bottom - aTop]; }).sort(function (a, b) { return a[0] - b[0]; }), cur = null, ls = []; if (!rs.length || rs.length > 4000) return [[r.top - aTop, r.bottom - aTop]];
    rs.forEach(function (q) { if (cur && q[0] < cur[1] - 1) cur[1] = Math.max(cur[1], q[1]); else ls.push(cur = q); }); var n = ls.length, mid = function (q) { return (q[0] + q[1]) / 2; }, t0 = r.top - aTop, t1 = r.bottom - aTop, one = n > 1 ? (mid(ls[n - 1]) - mid(ls[0])) / (n - 1) : r.height, c0 = n > 1 ? mid(ls[0]) : (t0 + t1) / 2; return ls.every(function (q, i) { return Math.abs(mid(q) - c0 - i * one) < one * .3; }) ? ls.map(function (q, i) { return [i ? c0 + (i - .5) * one : t0, i < n - 1 ? c0 + (i + .5) * one : t1]; }) : ls;
  }
  /* 不能从中间切开的一块一块：正文一行一块；表格的行能跨页的，各格里的字行并在一起算，互相压着的算一块 */
  function lineBoxes(win, art, aTop, avail) {
    var out = [], table = function (t) {
      var a = []; Array.prototype.forEach.call(t.rows, function (tr) { var q = tr.getBoundingClientRect(), y0 = q.top - aTop, y1 = q.bottom - aTop, ls = []; if (tr.hasAttribute('data-keep') || y1 - y0 < 46) { a.push([y0, y1]); return; } Array.prototype.forEach.call(tr.querySelectorAll('p'), function (p) { if (p.getBoundingClientRect().height) ls.push.apply(ls, rowsOf(win, p, aTop)); }); if (!ls.length) { a.push([y0, y1]); return; }
        var lo = Math.min.apply(null, ls.map(function (l) { return l[0]; })), hi = Math.max.apply(null, ls.map(function (l) { return l[1]; })); ls.forEach(function (l) { a.push([l[0] === lo && lo - y0 < 40 ? y0 : l[0], l[1] === hi && y1 - hi < 40 ? y1 : l[1]]); }); });
      a.sort(function (p, q) { return p[0] - q[0]; }); var cur = null; a.forEach(function (q) { if (cur && q[0] < cur[1] - 1) cur[1] = Math.max(cur[1], q[1]); else out.push(cur = q); });
    };
    (function walk(el) { Array.prototype.forEach.call(el.children, function (c) { var r = c.getBoundingClientRect(); if (!r.height) return; if (c.tagName === 'TABLE') table(c); else if (c.tagName === 'P') out.push.apply(out, rowsOf(win, c, aTop)); else if (c.children.length && r.height > avail * .5) walk(c); else out.push([r.top - aTop, r.bottom - aTop]); }); })(art);
    return out.sort(function (a, b) { return a[0] - b[0]; });
  }
  /* 一段里每一行的字和位置（找落款用；只细看带冒号或「章」字的段） */
  function paraLines(win, p, aTop) {
    var s = p.textContent; if (!/[:：章]/.test(s) || s.length > 400) { var r0 = p.getBoundingClientRect(); return s.trim() ? [{ text: s.slice(0, 400), xs: [r0.left], end: r0.right, y: r0.top - aTop + Math.min(r0.height, 20) / 2, h: 14 }] : []; }
    var w = win.document.createTreeWalker(p, 4), n, g = win.document.createRange(), rows = []; while ((n = w.nextNode())) for (var i = 0; i < n.data.length; i++) { g.setStart(n, i); g.setEnd(n, i + 1); var r = g.getBoundingClientRect(); if (!r.height) continue; var y = r.top + r.height / 2 - aTop, l = rows[rows.length - 1]; if (!l || Math.abs(l.y - y) > r.height * .6) rows.push(l = { text: '', xs: [], y: y, h: r.height, end: 0 }); l.text += n.data[i]; l.xs.push(r.left); l.end = r.right; }
    return rows;
  }
  function docxPage(sec, css, W, H, y0, y1, zoom, idx, put) {
    /* 只留这一页要的那一截：正文包一层、往上推，页眉页脚照原样 */
    sec.style.cssText += ';margin:0;box-shadow:none;overflow:hidden;min-height:0;height:' + H + 'px'; var art = sec.querySelector('article'), box = document.createElement('div'); box.setAttribute('style', 'flex:0 0 auto;display:flow-root;clip-path:inset(0 -2000px);margin-bottom:auto;position:relative;z-index:1;height:' + (y1 - y0).toFixed(2) + 'px'); art.parentNode.insertBefore(box, art); box.appendChild(art); if (y0) art.style.marginTop = (-y0).toFixed(2) + 'px';
    var mm = 25.4 / 96, lays = null, over = put.filter(function (q) { return !q.f.behind && (q.f.im || q.f.fill); }).map(function (q) { return { x: q.x * mm, y: q.y * mm, w: q.f.w * mm, h: q.f.h * mm }; }), pg = { wMm: W * mm, hMm: H * mm, text: [], over: over, lines: async function () { return pg.text; }, draw: async function (px) {
      if (!lays) { lays = layers(sec, css, W, put); sec = put = null; }
      var k = fit(W, H, px), w = Math.round(W * k), h = Math.round(H * k), ims = []; for (var i = 0; i < lays.length; i++) ims.push(lays[i].html ? await shoot(lays[i].html, W, H, w, h, k) : null);
      var c = mk(w, h, true), t = c.getContext('2d'), paint = function () { t.fillRect(0, 0, w, h); lays.forEach(function (q, i) { if (ims[i]) t.drawImage(ims[i], 0, 0, w, h); else photo(t, q, k); }); };
      paint(); if (!/Chrom/.test(navigator.userAgent)) { await sleep(180); paint(); } return c;
    } }; return pg;
  }
  /* 一页从下往上几层：垫底的 → 正文 → 浮在上面的。图片直接画，框和字走排版 */
  function layers(sec, css, W, put) {
    var page = function (kids, bg) { var root = document.createElement('div'), st = document.createElement('style'); root.className = 'docx-wrapper'; root.setAttribute('style', 'display:block;padding:0;position:relative;background:' + bg + ';width:' + W + 'px'); st.textContent = css; root.appendChild(st); kids.forEach(function (e) { root.appendChild(e); }); return { html: new XMLSerializer().serializeToString(root).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '') }; };
    var out = [], side = function (behind) { var run = [], end = function () { if (run.length) out.push(page(run, 'none')); run = []; }; put.forEach(function (q) { if (q.f.behind !== behind) return; if (q.f.im) { end(); out.push(q); } else run.push(q.el); }); end(); };
    side(true); if (out.length) sec.style.background = 'none'; out.push(page([sec], out.length ? 'none' : '#fff')); side(false); return out;
  }
  async function shoot(html, W, H, w, h, k) {
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><foreignObject x="0" y="0" width="' + w + '" height="' + h + '"><div xmlns="http://www.w3.org/1999/xhtml" style="width:' + W + 'px;height:' + H + 'px;transform:scale(' + k + ');transform-origin:0 0">' + html + '</div></foreignObject></svg>';
    var im = new Image(); im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await (im.decode ? im.decode() : new Promise(function (r, j) { im.onload = r; im.onerror = j; })); return im;
  }
  function photo(t, q, k) { var f = q.f, im = f.im, c = f.cut, iw = im.naturalWidth, ih = im.naturalHeight; t.save(); t.imageSmoothingQuality = 'high'; t.translate((q.x + f.w / 2) * k, (q.y + f.h / 2) * k); t.rotate(f.rot * Math.PI / 180); t.scale(f.fx, f.fy); t.drawImage(im, iw * c[0], ih * c[1], iw * (1 - c[0] - c[2]), ih * (1 - c[1] - c[3]), -f.w / 2 * k, -f.h / 2 * k, f.w * k, f.h * k); t.restore(); }

  function open(files, askPw) {
    files = Array.prototype.slice.call(files); var f = files[0], n = (f.name || '').toLowerCase();
    if (/\.pdf$/.test(n) || f.type === 'application/pdf') return f.arrayBuffer().then(function (b) { return openPdf(b, f.name || '文件.pdf', askPw); });
    if (/\.docx$/.test(n) || /wordprocessingml/.test(f.type)) return f.arrayBuffer().then(function (b) { return openDocx(b, f.name || '文件.docx'); });
    if (/\.(doc|wps|rtf|odt)$/.test(n)) return Promise.reject(new Error('旧版 Word 请先另存为 .docx 或 PDF，再选进来'));
    if (/\.(xls|xlsx|et|ppt|pptx|dps)$/.test(n)) return Promise.reject(new Error('表格和幻灯片请先另存为 PDF，再选进来'));
    var im = files.filter(function (x) { return /^image\//.test(x.type) || /\.(png|jpe?g|webp|bmp|gif|hei[cf])$/i.test(x.name || ''); }); if (!im.length) return Promise.reject(new Error('只认 PDF、Word（.docx）和图片')); return openImages(im);
  }

  /* ───────── 三、找落款处：最后面那一组「供方：／乙方（盖章）：」 ───────── */
  function spaced(s) { return s.split('|').map(function (w) { return w.split('').join('\\s*'); }).join('|'); }
  var WHO = '甲方|乙方|丙方|供方|需方|买方|卖方|买受人|出卖人|采购方|销售方|供货方|购货方|委托方|受托方|委托人|受托人|出租方|承租方|出租人|承租人|发包方|承包方|发包人|承包人|借款人|出借人|贷款人|担保人|投标人|招标人|申请人|授权单位|授权公司|授权方|授权人|承诺单位|承诺方|承诺人|申请单位|证明单位|出具单位|报价单位|报价方|收款单位|付款单位|单位名称|公司名称|开票单位';
  var RE = new RegExp('(?:(' + spaced(WHO) + ')\\s*(?:[（(]([^（）()]{0,16})[）)])?|((?:' + spaced('单位|公司|企业|法人|签字|签署') + ')?\\s*(?:' + spaced('盖章|签章|公章') + ')\\s*(?:处)?))\\s*(?:[（(][^（）()]{0,16}[）)])?\\s*[:：]', 'g');
  var NEAR = new RegExp(spaced('单位地址|地址|委托代理|法定代表|法人代表|授权代表|代表人|代表|负责人|经办人|电话|开户|银行|账号|帐号|税号|日期|签字|盖章|年月日'));
  var DAY = /日\s*期|年[\s\d_＿—\-]*月[\s\d_＿—\-]*日/;
  async function signs(doc) {
    var n = doc.pages.length, from = Math.max(0, n - 12), all = [], out = []; for (var i = from; i < n; i++) { var ls = await doc.pages[i].lines(); ls.forEach(function (l) { all.push({ p: i, l: l }); }); }
    all.forEach(function (a) { var m, hit = []; RE.lastIndex = 0; while ((m = RE.exec(a.l.text))) if (!/被\s*$/.test(a.l.text.slice(0, m.index))) hit.push(m); hit.forEach(function (m, k) { if (a.l.xs.length < 2) return; var e = m.index + m[0].length, stop = k + 1 < hit.length ? hit[k + 1].index : a.l.text.length, rest = a.l.text.slice(e, stop).replace(/[\s_＿—\-　]/g, ''), seal = /章/.test(m[0].replace(/\s/g, '')), near = all.filter(function (b) { return b.p === a.p && b.l.y > a.l.y + 1 && b.l.y < a.l.y + 62 && NEAR.test(b.l.text); }).length;
      out.push({ who: (m[1] || m[3] || '盖章处').replace(/\s/g, ''), page: a.p, x: a.l.xs[m.index], x1: e < a.l.xs.length ? a.l.xs[e - 1] + a.l.h * .8 : a.l.end, y: a.l.y, empty: !rest, seal: seal, sc: Math.min(near, 5) * 2 + (seal ? 4 : 0) + (a.p + a.l.y / doc.pages[a.p].hMm) / n * 4 }); }); });
    if (!out.length) return []; var top = out.slice().sort(function (a, b) { return b.sc - a.sc; })[0]; if (top.sc < 4) return [];
    var grp = out.filter(function (o) { return o.page === top.page && o.sc > top.sc - 5 && (Math.abs(o.y - top.y) < 9 || (Math.abs(o.x - top.x) < 14 && Math.abs(o.y - top.y) < 95)); }), seen = {};
    grp = grp.sort(function (a, b) { return Math.abs(a.y - b.y) < 9 ? a.x - b.x : a.y - b.y; }).filter(function (o) { return seen[o.who] ? false : (seen[o.who] = true); }).slice(0, 4);
    /* 一页一份的（授权书、证明）：好几页都有同样的落款，下面又跟着日期，每页都要盖 */
    grp.forEach(function (s) { var on = {}; out.forEach(function (o) { if (o.who !== s.who || o.empty !== s.empty || o.y < doc.pages[o.page].hMm * .35 || !all.some(function (b) { return b.p === o.page && b.l.y > o.y - 3 && b.l.y < o.y + 45 && DAY.test(b.l.text); })) return; if (!on[o.page] || on[o.page].y < o.y) on[o.page] = o; }); var k = Object.keys(on); if (k.length > 1 && on[s.page]) s.each = k.map(function (i) { return on[i]; }).sort(function (a, b) { return a.page - b.page; }); });
    return grp;
  }
  /* 章心放哪：写明「盖章」的盖在它后面；只写了哪一方的，压在那一栏头几行上 */
  function spot(doc, s, w, h) { var p = doc.pages[s.page], cx = s.seal ? s.x1 + Math.max(10, w * .34) : Math.max(s.x + 28, s.x1 + w * .3), cy = s.seal ? s.y + 3 : s.y + 12; return { x: clamp(cx, w / 2 + 4, p.wMm - w / 2 - 4) - w / 2, y: clamp(cy, h / 2 + 4, p.hMm - h / 2 - 4) - h / 2 }; }

  /* ───────── 四、每页上有哪些章（页面显示和导出都用这一份） ───────── */
  function range(s, n) { s = String(s || '').trim(); var on = {}, i; if (!s) { for (i = 0; i < n; i++) on[i] = 1; } else s.split(/[,，、\s]+/).forEach(function (g) { var m = /^(\d+)(?:\s*[-~－—到]\s*(\d+))?$/.exec(g); if (!m) return; var a = +m[1], b = +(m[2] || m[1]); for (i = Math.min(a, b); i <= Math.max(a, b); i++) if (i >= 1 && i <= n) on[i - 1] = 1; }); return Object.keys(on).map(Number).sort(function (a, b) { return a - b; }); }
  /* 骑缝章：一枚章竖着切开分给各页；页数多到每条不足 2.5 毫米时，分几叠各盖一枚 */
  function seamParts(doc, seam) {
    if (!seam || !seam.on || !seam.url) return []; var ps = range(seam.pages, doc.pages.length), n = ps.length; if (n < 2) return []; var per = Math.max(2, Math.floor(seam.w / 2.5)), g = Math.ceil(n / per), out = [];
    ps.forEach(function (pi, k) { var gi = Math.floor(k * g / n), a = Math.ceil(gi * n / g), b = Math.ceil((gi + 1) * n / g), m = b - a, q = seam.pad ? .08 : 0, r0 = q + (k - a) / m * (1 - 2 * q), sw = seam.w / m * (1 - 2 * q), p = doc.pages[pi], y = clamp(p.hMm * seam.at - seam.h / 2, 0, Math.max(0, p.hMm - seam.h)), cx = seam.side === 'left' ? 0 : p.wMm - sw; out.push({ page: pi, src: seam.url, x: cx - r0 * seam.w, y: y, w: seam.w, h: seam.h, rot: 0, alpha: seam.alpha === undefined ? 1 : seam.alpha, mul: true, seam: true, clip: { x: cx, y: y, w: sw, h: seam.h } }); });
    return out;
  }
  function itemsOn(doc, stamps, seam, i) { return stamps.filter(function (s) { return s.page === i; }).map(function (s) { return { src: s.url, x: s.x, y: s.y, w: s.w, h: s.h, rot: s.rot || 0, alpha: s.alpha === undefined ? 1 : s.alpha, mul: s.kind !== 'text', grain: s.grain || 0 }; }).concat(seamParts(doc, seam).filter(function (s) { return s.page === i; })); }
  /* 斑驳（默认 0）：按固定种子掉一点墨 */
  async function ink(it) { if (!it.grain) return it.src; var key = 'g' + it.grain + it.src; if (pics[key]) return pics[key]; var im = await pic(it.src), c = mk(im.naturalWidth, im.naturalHeight), t = c.getContext('2d'); t.drawImage(im, 0, 0); var d = t.getImageData(0, 0, c.width, c.height), a = d.data, s = 20261224; for (var i = 3; i < a.length; i += 4) { if (!a[i]) continue; s = (s * 1664525 + 1013904223) >>> 0; var r = (s >>> 16) / 65535; a[i] = a[i] * (r < it.grain * .65 ? .28 + r : 1 - r * it.grain * .45); } t.putImageData(d, 0, 0); return (pics[key] = c.toDataURL('image/png')); }

  /* ───────── 五、导出 ───────── */
  function sheetPx(p) { return Math.round(p.wMm / 25.4 * 300); }
  async function merged(doc, i, stamps, seam, px, scan) {
    var p = doc.pages[i], c = await p.draw(px), t = c.getContext('2d'), k = c.width / p.wMm, its = itemsOn(doc, stamps, seam, i);
    for (var j = 0; j < its.length; j++) { var it = its[j], im = await pic(await ink(it)); t.save(); t.imageSmoothingEnabled = true; t.imageSmoothingQuality = 'high'; if (it.clip) { t.beginPath(); t.rect(it.clip.x * k, it.clip.y * k, it.clip.w * k, it.clip.h * k); t.clip(); } t.globalAlpha = it.alpha; t.globalCompositeOperation = it.mul ? 'multiply' : 'source-over'; t.translate((it.x + it.w / 2) * k, (it.y + it.h / 2) * k); t.rotate(it.rot * Math.PI / 180); t.drawImage(im, -it.w / 2 * k, -it.h / 2 * k, it.w * k, it.h * k); t.restore(); }
    if (scan) { t.save(); t.globalCompositeOperation = 'multiply'; t.fillStyle = '#fbfaf6'; t.fillRect(0, 0, c.width, c.height); t.restore(); }
    return c;
  }
  /* JPEG 原图能不能直接放进 PDF：带转向标记的不行 */
  function upright(b) { if (b[0] !== 255 || b[1] !== 216) return false; for (var i = 2; i + 9 < b.length;) { if (b[i] !== 255) return true; var m = b[i + 1], n = b[i + 2] * 256 + b[i + 3]; if (m === 0xE1 && b[i + 4] === 69 && b[i + 5] === 120) { var o = i + 10, le = b[o] === 73, u = function (p, k) { var v = 0; for (var q = 0; q < k; q++) v += b[p + q] * Math.pow(256, le ? q : k - 1 - q); return v; }, d = o + u(o + 4, 4), c = u(d, 2); for (var q = 0; q < c; q++) if (u(d + 2 + q * 12, 2) === 0x112) return u(d + 10 + q * 12, 2) === 1; return true; } if (m === 0xDA) return true; i += 2 + n; } return true; }

  async function toPdf(doc, stamps, seam, say) {
    var P = await need('pdflib'), src = null, n = doc.pages.length; if (doc.kind === 'pdf' && !doc.locked) { try { src = await P.PDFDocument.load(doc.raw, { updateMetadata: false }); if (src.getPageCount() !== n) src = null; } catch (e) { src = null; } }
    var out = src || await P.PDFDocument.create(), emb = {}, gs = {};
    for (var i = 0; i < n; i++) {
      var p = doc.pages[i], pg, at; if (say) say((i + .3) / n);
      if (src) { pg = src.getPage(i); at = (function (vp) { return function (x, y) { return vp.convertToPdfPoint(x * PT, y * PT); }; })(p.vp); }
      else {
        var w = p.wMm * PT, h = p.hMm * PT, bytes = null; if (p.file && /jpe?g/i.test(p.file.type)) { bytes = new Uint8Array(await p.file.arrayBuffer()); if (!upright(bytes)) bytes = null; }
        if (!bytes) { var c = await p.draw(p.natural ? Math.min(p.natural, 3600) : sheetPx(p)); bytes = await toBytes(c, 'image/jpeg', .95); drop(c); }
        pg = out.addPage([w, h]); pg.drawImage(await out.embedJpg(bytes), { x: 0, y: 0, width: w, height: h }); at = (function (h) { return function (x, y) { return [x * PT, h - y * PT]; }; })(h);
      }
      var its = itemsOn(doc, stamps, seam, i); for (var j = 0; j < its.length; j++) { var it = its[j], u = await ink(it); if (!emb[u]) emb[u] = await out.embedPng(urlBytes(u)); place(P, out, pg, emb[u], it, at, gs); }
      if (say) say((i + 1) / n); if (i % 3 === 2) await sleep(0);
    }
    return new Blob([await out.save()], { type: 'application/pdf' });
  }
  /* 章单独一层、正片叠底。三个角各自换算成 PDF 坐标，再合成一个变换：转过的页、裁过边的页照样对 */
  function place(P, out, pg, im, it, at, gs) {
    var a = it.rot * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), cx = it.x + it.w / 2, cy = it.y + it.h / 2; function cor(u, v) { var dx = (u - .5) * it.w, dy = (v - .5) * it.h; return at(cx + dx * c - dy * s, cy + dx * s + dy * c); }
    var o = cor(0, 1), r = cor(1, 1), t = cor(0, 0), key = it.mul + '' + it.alpha; if (!gs[key]) gs[key] = out.context.register(out.context.obj({ Type: 'ExtGState', BM: it.mul ? 'Multiply' : 'Normal', ca: it.alpha, CA: it.alpha }));
    var ops = [P.pushGraphicsState()]; if (it.clip) { var k = it.clip, q = [at(k.x, k.y), at(k.x + k.w, k.y), at(k.x + k.w, k.y + k.h), at(k.x, k.y + k.h)]; ops.push(P.moveTo(q[0][0], q[0][1]), P.lineTo(q[1][0], q[1][1]), P.lineTo(q[2][0], q[2][1]), P.lineTo(q[3][0], q[3][1]), P.closePath(), P.clip(), P.endPath()); }
    ops.push(P.setGraphicsState(pg.node.newExtGState('SealGs', gs[key])), P.concatTransformationMatrix(r[0] - o[0], r[1] - o[1], t[0] - o[0], t[1] - o[1], o[0], o[1]), P.drawObject(pg.node.newXObject('Seal', im.ref)), P.popGraphicsState()); pg.pushOperators.apply(pg, ops);
  }
  async function toScan(doc, stamps, seam, say) {
    var P = await need('pdflib'), out = await P.PDFDocument.create(), n = doc.pages.length;
    for (var i = 0; i < n; i++) { var p = doc.pages[i], c = await merged(doc, i, stamps, seam, sheetPx(p), true), b = await toBytes(c, 'image/jpeg', .88), w = p.wMm * PT, h = p.hMm * PT, pg = out.addPage([w, h]); drop(c); pg.drawImage(await out.embedJpg(b), { x: 0, y: 0, width: w, height: h }); if (say) say((i + 1) / n); await sleep(0); }
    return new Blob([await out.save()], { type: 'application/pdf' });
  }
  async function toImages(doc, stamps, seam, say) {
    var n = doc.pages.length, jpg = doc.kind === 'image', type = jpg ? 'image/jpeg' : 'image/png', list = []; for (var i = 0; i < n; i++) { var p = doc.pages[i], c = await merged(doc, i, stamps, seam, Math.max(p.natural || 0, sheetPx(p)), false); var b = await toBlob(c, type, .95); if (b.size > 3e6 && !jpg) { var j = await toBlob(c, 'image/jpeg', .93); if (j.size < b.size * .6) b = j; } list.push(b); drop(c); if (say) say((i + 1) / n); await sleep(0); }
    var ext = function (b) { return /png/.test(b.type) ? 'png' : 'jpg'; }; if (n === 1) return { blob: list[0], ext: ext(list[0]), shots: list };
    var Z = await need('zip'), z = new Z(); list.forEach(function (b, i) { z.file('第' + (i + 1) + '页.' + ext(b), b); }); return { blob: await z.generateAsync({ type: 'blob' }), ext: 'zip', shots: list };
  }
  /* 转好角度、切好边、调好浓淡的一小张图（放进 Word 用） */
  async function bake(it, k) { var im = await pic(await ink(it)), a = it.rot * Math.PI / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a)), b = it.clip || { w: it.w * c + it.h * s, h: it.w * s + it.h * c }; if (!it.clip) { b.x = it.x + it.w / 2 - b.w / 2; b.y = it.y + it.h / 2 - b.h / 2; } var cv = mk(b.w * k, b.h * k), t = cv.getContext('2d'); t.imageSmoothingQuality = 'high'; t.globalAlpha = it.alpha; t.translate((it.x + it.w / 2 - b.x) * k, (it.y + it.h / 2 - b.y) * k); t.rotate(a); t.drawImage(im, -it.w / 2 * k, -it.h / 2 * k, it.w * k, it.h * k); var u = await toBytes(cv, 'image/png'); drop(cv); return { bytes: u, x: b.x, y: b.y, w: b.w, h: b.h }; }

  async function toDocx(doc, stamps, seam) {
    var Z = await need('zip'), zip = await Z.loadAsync(doc.raw), dp = new DOMParser(), xs = new XMLSerializer(), W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', RT = 'http://schemas.openxmlformats.org/package/2006/relationships', CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
    var ct = dp.parseFromString(await zip.file('[Content_Types].xml').async('string'), 'application/xml'); if (!Array.prototype.some.call(ct.getElementsByTagNameNS(CT, 'Default'), function (d) { return (d.getAttribute('Extension') || '').toLowerCase() === 'png'; })) { var df = ct.createElementNS(CT, 'Default'); df.setAttribute('Extension', 'png'); df.setAttribute('ContentType', 'image/png'); ct.documentElement.insertBefore(df, ct.documentElement.firstChild); zip.file('[Content_Types].xml', xs.serializeToString(ct)); }
    var rp = 'word/_rels/document.xml.rels', rf = zip.file(rp), rel = dp.parseFromString(rf ? await rf.async('string') : '<Relationships xmlns="' + RT + '"/>', 'application/xml'), x = dp.parseFromString(await zip.file('word/document.xml').async('string'), 'application/xml'), body = x.getElementsByTagNameNS(W, 'body')[0];
    var ps = bodyParas(x), same = !!doc.paras.length && doc.paras.every(function (q) { return q.k >= 0 && q.k < ps.length; }); if (!ps.length) { var np = x.createElementNS(W, 'w:p'); body.insertBefore(np, body.firstChild); ps = [np]; }
    var hi = 251650000; Array.prototype.forEach.call(x.getElementsByTagName('wp:anchor'), function (a) { hi = Math.max(hi, Math.min(2147000000, +a.getAttribute('relativeHeight') || 0)); });
    var id = 90000, no = 0; Array.prototype.forEach.call(x.getElementsByTagName('wp:docPr'), function (d) { id = Math.max(id, +d.getAttribute('id') || 0); });
    for (var i = 0; i < doc.pages.length; i++) { var its = itemsOn(doc, stamps, seam, i); for (var j = 0; j < its.length; j++) {
      var it = its[j], b = await bake(it, Math.min(24, 1100 / Math.max(it.w, it.h))), host = null, fromY = 'page', dy = b.y, cy = b.y + b.h / 2; no++; id++;
      /* 钉在离章最近的那一段上：对方电脑里排版有出入，章也跟着落款走。骑缝章钉在页上 */
      if (same) { var best = 1e9; doc.paras.forEach(function (q, k) { if (q.page !== i) return; var d = it.seam ? k * 1e-3 + (q.cell ? 500 : 0) : Math.abs(q.y - cy) + (q.cell ? 60 : 0); if (q.part) d += 900; if (d < best) { best = d; host = k; } }); if (host !== null) { var hq = doc.paras[host]; if (!it.seam && !hq.part) { fromY = 'paragraph'; dy = b.y - hq.y; } host = hq.k; } }
      if (host === null) host = i === 0 ? 0 : i === doc.pages.length - 1 ? ps.length - 1 : clamp(Math.floor(i / doc.pages.length * ps.length), 0, ps.length - 1);
      var file = 'seal_' + no + '_' + Date.now().toString(36) + '.png', rid = 'rIdSeal' + no + Date.now().toString(36), r = rel.createElementNS(RT, 'Relationship'); zip.file('word/media/' + file, b.bytes); r.setAttribute('Id', rid); r.setAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'); r.setAttribute('Target', 'media/' + file); rel.documentElement.appendChild(r);
      var ex = Math.round(b.w * EMU), ey = Math.round(b.h * EMU), art = function (from, y, behind) { return '<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="' + (hi + no * 1024) + '" behindDoc="' + behind + '" locked="0" layoutInCell="0" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>' + Math.round(b.x * EMU) + '</wp:posOffset></wp:positionH><wp:positionV relativeFrom="' + from + '"><wp:posOffset>' + Math.round(y * EMU) + '</wp:posOffset></wp:positionV><wp:extent cx="' + ex + '" cy="' + ey + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="' + id + '" name="印章 ' + no + '"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="' + id + '" name="' + file + '"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="' + rid + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + ex + '" cy="' + ey + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing>'; };
      /* Word 和 WPS 认第一种：钉在落款那一段，衬在字下面。微信、苹果的预览只会看第二种：按整页定位，浮在上面 */
      var run = '<w:r xmlns:w="' + W + '" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:rPr><w:noProof/></w:rPr><mc:AlternateContent><mc:Choice Requires="wp14">' + art(fromY, dy, it.mul && !(doc.pages[i].over || []).some(function (r) { return r.x < b.x + b.w && r.x + r.w > b.x && r.y < b.y + b.h && r.y + r.h > b.y; }) ? 1 : 0) + '</mc:Choice><mc:Fallback>' + art('page', b.y, 0) + '</mc:Fallback></mc:AlternateContent></w:r>';
      ps[host].appendChild(x.importNode(dp.parseFromString(run, 'application/xml').documentElement, true));
    } }
    zip.file(rp, xs.serializeToString(rel)); zip.file('word/document.xml', xs.serializeToString(x));
    return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', compression: 'DEFLATE' });
  }

  /* 日期、文字：画成一小张透明图，跟章走同一条路 */
  function textArt(s, mm, color) { var k = 24, f = 'normal ' + Math.round(mm * k) + 'px ' + SONG.map(function (n) { return '"' + n + '"'; }).join(',') + ',serif', t = mk(8, 8).getContext('2d'); t.font = f; var w = Math.max(10, t.measureText(s).width) + mm * k * .3, h = mm * k * 1.4, c = mk(w, h); t = c.getContext('2d'); t.font = f; t.fillStyle = color || '#1b1d21'; t.textBaseline = 'middle'; t.fillText(s, mm * k * .15, h * .52); return { url: c.toDataURL('image/png'), w: c.width / k, h: c.height / k }; }

  global.SealDoc = { need: need, vault: vault, open: open, signs: signs, spot: spot, seamParts: seamParts, itemsOn: itemsOn, ink: ink, textArt: textArt, loadImg: loadImg, heic: heic, toBlob: toBlob, shot: merged, range: range, toPdf: toPdf, toScan: toScan, toImages: toImages, toDocx: toDocx, openPdf: openPdf };
})(window);

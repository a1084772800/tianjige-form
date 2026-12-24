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
    var Z = await need('zip'), raw = new Uint8Array(buf.slice(0)), zip, pagesHint = 0; try { zip = await Z.loadAsync(raw); } catch (e) { throw new Error('这份 Word 打不开。旧版 .doc 请先另存为 .docx 或 PDF'); }
    if (!zip.file('word/document.xml')) throw new Error('这不是标准的 Word 文件，请另存为 .docx 或 PDF 再试');
    var app = zip.file('docProps/app.xml'); if (app) { var m = /<Pages>(\d+)</.exec(await app.async('string')); if (m) pagesHint = +m[1]; }
    var D = await need('docx'), fr = document.createElement('iframe'); fr.setAttribute('aria-hidden', 'true'); fr.tabIndex = -1; fr.style.cssText = 'position:fixed;left:-30000px;top:0;width:1600px;height:1200px;border:0;visibility:hidden'; document.body.appendChild(fr);
    try {
      var fd = fr.contentDocument; fd.open(); fd.write('<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0"></body></html>'); fd.close();
      var host = fd.createElement('div'); fd.body.appendChild(host);
      await D.renderAsync(raw.buffer.slice(0), host, host, { className: 'docx', inWrapper: true, breakPages: true, ignoreLastRenderedPageBreak: false, useBase64URL: true, renderChanges: false, renderComments: false });
      fixFonts(fd, host); var part = async function (n) { var f = zip.file('word/' + n); return f ? new DOMParser().parseFromString(await f.async('string'), 'application/xml') : null; };
      fixLines(fr.contentWindow, host, { doc: await part('document.xml'), styles: await part('styles.xml'), settings: await part('settings.xml') });
      Array.prototype.forEach.call(host.querySelectorAll('td'), function (td) { if (td.rowSpan < 2) return; var tr = td.parentNode, end = tr.parentNode.rows[tr.sectionRowIndex + td.rowSpan - 1], q = end && (end.cells[td.cellIndex] || end.cells[0]), a = fr.contentWindow.getComputedStyle(td); if (!q || a.borderBottomStyle !== 'none') return; q = fr.contentWindow.getComputedStyle(q); if (q.borderBottomStyle !== 'none') td.style.borderBottom = q.borderBottomWidth + ' ' + q.borderBottomStyle + ' ' + q.borderBottomColor; });
      var css = Array.prototype.map.call(host.querySelectorAll('style'), function (s) { return s.textContent; }).join('\n'); if (fd.fonts) { try { await fd.fonts.load('16px SealSpace', ' '); } catch (_) {} await fd.fonts.ready; } await sleep(30);
      var secs = Array.prototype.slice.call(host.querySelectorAll('section.docx')); if (!secs.length) throw new Error('这份 Word 里没读到内容，请另存为 PDF 再试');
      var pages = [], paras = [];
      secs.forEach(function (sec) { layoutSection(fr.contentWindow, sec, secs.length, pagesHint, css, pages, paras); });
      return { kind: 'docx', name: name, raw: raw, pages: pages, paras: paras };
    } finally { fr.remove(); }
  }
  /* 只有一个空格的小字体（284 字节）：宋体、仿宋这些字的空格在 Word 里是半个字宽，替代字体的空格窄一半，签字栏会整行错位 */
  var SPACE = '@font-face{font-family:SealSpace;src:url(data:font/woff2;base64,d09GMgABAAAAAAE0AAoAAAAAAoAAAADrAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAAPAocNgE2AiQDBgsGAAQgBWYHJhvdAciuCuzGxztM6TViGTzCD9Wxt45BxPNfV++53e+vS/lUKLxqACQCn2AoZKGkfLOM3hDHcdKvpeVxSCkq4YTkGWgSR+hqhcBqtuPdCAY8GvKA/0YTiQMrwJQSGGjAAQWY25jgsBPUmI0VQeMGvajnO8wUkw563WJwK/7jJgjwoBs6rhnVyj3mSjSD2zSBy6ePCRQADRSCwgxQINRmtquH0QgE4a36y8M/6l/w6YvaA3lvI7oGQoeWbw/pppApZ4KmCK3xVHkRECsENAsrXWolzo7em727yyCWGq9Rg0AwpP1CIUftDTgmMDgAAAA=) format("woff2")}';
  function fixFonts(fd, host) {
    var swap = function (v) { var first = v.split(',')[0].replace(/["']/g, '').trim(); return (famKey(first) ? 'SealSpace, ' : '') + famStack(v); };
    Array.prototype.forEach.call(host.querySelectorAll('style'), function (s) { s.textContent = s.textContent.replace(/(font-family\s*:\s*|--[\w-]*font\s*:\s*)([^;}]+)/gi, function (a, k, v) { return k + swap(v); }); });
    Array.prototype.forEach.call(host.querySelectorAll('[style*="font-family"]'), function (e) { e.style.fontFamily = swap(e.style.fontFamily); });
    var st = fd.createElement('style'); st.textContent = SPACE; host.insertBefore(st, host.firstChild);
  }
  /* 行距：渲染库按「字号的几倍」排，Word 按「这种字天生的行高」排，还要对齐文档网格。照 Word 的算法重算一遍 */
  function fixLines(win, host, xml) {
    var W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', kid = function (e, n) { for (e = e && e.firstElementChild; e; e = e.nextElementSibling) if (e.localName === n) return e; return null; }, val = function (e, n) { return e ? e.getAttributeNS(W, n || 'val') : null; }, on = function (e) { return e ? !/^(0|false|off)$/.test(val(e) || '1') : null; };
    var secs = xml.doc.getElementsByTagNameNS(W, 'docGrid'), g = secs[secs.length - 1], pitch = g && /^(lines|linesAndChars|snapToChars)$/.test(val(g, 'type') || '') ? (+val(g, 'linePitch') || 0) / 15 : 0, styles = {}, def = '', base = null;
    if (xml.styles) { Array.prototype.forEach.call(xml.styles.getElementsByTagNameNS(W, 'style'), function (s) { var id = val(s, 'styleId'); styles[id] = { up: val(kid(s, 'basedOn')), snap: on(kid(kid(s, 'pPr'), 'snapToGrid')) }; if (val(s, 'type') === 'paragraph' && /^(1|true|on)$/.test(val(s, 'default') || '')) def = id; }); var d = xml.styles.getElementsByTagNameNS(W, 'pPrDefault')[0]; base = on(kid(kid(d, 'pPr'), 'snapToGrid')); }
    var inTbl = xml.settings && on(xml.settings.getElementsByTagNameNS(W, 'adjustLineHeightInTable')[0]) === true, ps = bodyParas(xml.doc), hs = Array.prototype.slice.call(host.querySelectorAll('section.docx>article p')), same = ps.length === hs.length;
    var mark = function (t) { return t.replace(/line-height\s*:\s*([\d.]+)\s*(?=[;}]|$)/g, 'line-height:normal;--lx:$1;--la:0').replace(/line-height\s*:\s*calc\(100% \+ ([\d.]+)(pt|px)\)/g, function (a, n, u) { return 'line-height:normal;--lx:1;--la:' + (u === 'pt' ? n * 4 / 3 : n); }); };
    Array.prototype.forEach.call(host.querySelectorAll('style'), function (s) { s.textContent = mark(s.textContent); });
    Array.prototype.forEach.call(host.querySelectorAll('[style*="line-height"]'), function (e) { var o = e.getAttribute('style'), n = mark(o); if (n !== o) e.setAttribute('style', n); });
    var todo = []; Array.prototype.forEach.call(host.querySelectorAll('section.docx p'), function (p) {
      var i = same ? hs.indexOf(p) : -1, w = i >= 0 ? ps[i] : null, pr = kid(w, 'pPr'), txt = p.textContent; if (w && !txt.trim()) { var sz = +val(kid(kid(pr, 'rPr'), 'sz')); if (sz) p.style.fontSize = sz / 2 + 'pt'; }
      var c = win.getComputedStyle(p); if (c.lineHeight !== 'normal') return; var fs = 0, han = /[\u2e80-\u9fff\uf900-\uffef]/.test(txt), fam = c.fontFamily; Array.prototype.forEach.call(p.querySelectorAll('span'), function (s) { if (!s.firstChild || s.firstChild.nodeType !== 3 || !s.textContent.trim()) return; var k = win.getComputedStyle(s), z = parseFloat(k.fontSize); if (z > fs) { fs = z; fam = k.fontFamily; } }); if (!fs) fs = parseFloat(c.fontSize);
      var key = null; fam.split(',').some(function (n) { return (key = famKey(n.replace(/["']/g, '').trim())); }); var nat = fs * (!han && !/^(SealSpace|["']?[^a-z]*$)/i.test(fam.split(',')[0]) ? 1.17 : key === 'yahei' ? 1.72 : 1.3), snap = pitch > 0;
      if (snap && w) { var s = on(kid(pr, 'snapToGrid')), id = val(kid(pr, 'pStyle')) || def, n = 0; while (s === null && id && styles[id] && n++ < 12) { s = styles[id].snap; id = styles[id].up; } if (s === null) s = base; if (s === false) snap = false; } if (snap && !inTbl && p.closest('table')) snap = false;
      var lx = parseFloat(c.getPropertyValue('--lx')) || 1; if (snap && Math.abs(lx - 1) < .01) nat = Math.ceil(nat / pitch - .03) * pitch; todo.push([p, Math.max(nat * lx, parseFloat(c.getPropertyValue('--la')) || 0)]);
    });
    todo.forEach(function (t) { t[0].style.lineHeight = t[1].toFixed(2) + 'px'; });
  }
  function bodyParas(x) { var W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', body = x.getElementsByTagNameNS(W, 'body')[0]; return Array.prototype.filter.call(body.getElementsByTagNameNS(W, 'p'), function (p) { for (var e = p.parentNode; e && e !== body; e = e.parentNode) if (e.localName === 'txbxContent' || e.localName === 'Fallback') return false; return true; }); }
  function layoutSection(win, sec, nSec, hint, css, pages, paras) {
    var art = sec.querySelector('article'), cs = win.getComputedStyle(sec), W = sec.offsetWidth, H = parseFloat(cs.minHeight) || W * 297 / 210, mm = 25.4 / 96, one = nSec === hint; if (!art) return;
    var top = art.getBoundingClientRect().top - sec.getBoundingClientRect().top, avail = Math.max(60, H - top - (parseFloat(cs.paddingBottom) || 0)), cols = parseInt(win.getComputedStyle(art).columnCount, 10) > 1, zoom = 1, cuts = [0];
    var ht = art.offsetHeight; if (cols && ht > avail) H += ht - avail, avail = ht;
    /* 各家字体的行高差一点点：Word 说是一页、这里多出几行的，整体缩一点放回一页 */
    var want = nSec === 1 && hint ? hint : one ? 1 : 0; if (want && ht > avail * want + 2 && ht < avail * want * 1.09) { zoom = Math.max(.9, Math.sqrt(avail * want / ht) - .002); art.style.zoom = zoom; for (var z = 0; z < 6 && art.getBoundingClientRect().height > avail * want; z++) { zoom -= .008; art.style.zoom = zoom; } }
    var aTop = art.getBoundingClientRect().top; ht = art.getBoundingClientRect().height;
    if (ht > avail + 2) { var bx = lineBoxes(win, art, aTop, avail), y0 = 0, last = bx.length ? bx[bx.length - 1][1] : ht; while (last - y0 > avail + 1 && cuts.length < 400) { var lim = y0 + avail, cut = lim; for (var i = 0; i < bx.length; i++) if (bx[i][1] > lim + .5) { if (bx[i][0] > y0 + 8) cut = Math.min(cut, bx[i][0]); break; } cuts.push(cut); y0 = cut; } }
    var base = pages.length; cuts.forEach(function (y, i) { var y1 = i + 1 < cuts.length ? cuts[i + 1] : Math.max(ht, y + 1), c = sec.cloneNode(true); pages.push(docxPage(c, css, W, H, y, y1, zoom, pages.length)); });
    var pOf = function (y) { for (var i = cuts.length - 1; i > 0; i--) if (y >= cuts[i] - 1) return i; return 0; }, sl = sec.getBoundingClientRect().left;
    Array.prototype.forEach.call(art.querySelectorAll('p'), function (p) { var r = p.getBoundingClientRect(), y = r.top - aTop, k = pOf(y); paras.push({ page: base + k, y: (top + y - cuts[k]) * mm, h: r.height * mm, cell: !!p.closest('table') }); var ls = paraLines(win, p, aTop); ls.forEach(function (l) { var q = pOf(l.y); pages[base + q].text.push({ text: l.text, xs: l.xs.map(function (x) { return (x - sl) * mm; }), end: (l.end - sl) * mm, y: (top + l.y - cuts[q]) * mm, h: l.h * mm }); }); });
  }
  function lineBoxes(win, art, aTop, avail) {
    var out = []; (function walk(el) { Array.prototype.forEach.call(el.children, function (c) { var r = c.getBoundingClientRect(); if (!r.height) return;
      if (c.tagName === 'TABLE') { Array.prototype.forEach.call(c.rows, function (tr) { var q = tr.getBoundingClientRect(); out.push([q.top - aTop, q.bottom - aTop]); }); return; }
      if (c.tagName === 'P') { var g = win.document.createRange(); g.selectNodeContents(c); var rs = Array.prototype.filter.call(g.getClientRects(), function (q) { return q.height > 1; }).map(function (q) { return [q.top - aTop, q.bottom - aTop]; }).sort(function (a, b) { return a[0] - b[0]; }), cur = null; if (!rs.length || rs.length > 4000) { out.push([r.top - aTop, r.bottom - aTop]); return; } rs.forEach(function (q) { if (cur && q[0] < cur[1] - 1) cur[1] = Math.max(cur[1], q[1]); else out.push(cur = q); }); return; }
      if (c.children.length && r.height > avail * .5) walk(c); else out.push([r.top - aTop, r.bottom - aTop]); }); })(art);
    return out.sort(function (a, b) { return a[0] - b[0]; });
  }
  /* 一段里每一行的字和位置（找落款用；只细看带冒号或「章」字的段） */
  function paraLines(win, p, aTop) {
    var s = p.textContent; if (!/[:：章]/.test(s) || s.length > 400) { var r0 = p.getBoundingClientRect(); return s.trim() ? [{ text: s.slice(0, 400), xs: [r0.left], end: r0.right, y: r0.top - aTop + Math.min(r0.height, 20) / 2, h: 14 }] : []; }
    var w = win.document.createTreeWalker(p, 4), n, g = win.document.createRange(), rows = []; while ((n = w.nextNode())) for (var i = 0; i < n.data.length; i++) { g.setStart(n, i); g.setEnd(n, i + 1); var r = g.getBoundingClientRect(); if (!r.height) continue; var y = r.top + r.height / 2 - aTop, l = rows[rows.length - 1]; if (!l || Math.abs(l.y - y) > r.height * .6) rows.push(l = { text: '', xs: [], y: y, h: r.height, end: 0 }); l.text += n.data[i]; l.xs.push(r.left); l.end = r.right; }
    return rows;
  }
  function docxPage(sec, css, W, H, y0, y1, zoom, idx) {
    /* 只留这一页要的那一截：正文包一层、往上推，页眉页脚照原样 */
    sec.style.cssText += ';margin:0;box-shadow:none;overflow:hidden;min-height:0;height:' + H + 'px'; var art = sec.querySelector('article'), box = document.createElement('div'); box.setAttribute('style', 'flex:0 0 auto;overflow:hidden;margin-bottom:auto;position:relative;z-index:1;height:' + (y1 - y0).toFixed(2) + 'px'); art.parentNode.insertBefore(box, art); box.appendChild(art); if (y0) art.style.marginTop = -y0 + 'px';
    var markup = null, pg = { wMm: W * 25.4 / 96, hMm: H * 25.4 / 96, text: [], lines: async function () { return pg.text; }, draw: async function (px) {
      if (!markup) { var root = document.createElement('div'), st = document.createElement('style'); root.className = 'docx-wrapper'; root.setAttribute('style', 'display:block;padding:0;background:#fff;width:' + W + 'px'); st.textContent = css; root.appendChild(st); root.appendChild(sec); markup = new XMLSerializer().serializeToString(root).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ''); sec = null; }
      var k = fit(W, H, px), w = Math.round(W * k), h = Math.round(H * k), svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + w + '" height="' + h + '"><foreignObject x="0" y="0" width="' + w + '" height="' + h + '"><div xmlns="http://www.w3.org/1999/xhtml" style="width:' + W + 'px;height:' + H + 'px;transform:scale(' + k + ');transform-origin:0 0">' + markup + '</div></foreignObject></svg>';
      var im = new Image(); im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await (im.decode ? im.decode() : new Promise(function (r, j) { im.onload = r; im.onerror = j; }));
      var c = mk(w, h, true), t = c.getContext('2d'); t.drawImage(im, 0, 0, w, h); if (!/Chrom/.test(navigator.userAgent)) { await sleep(180); t.fillRect(0, 0, w, h); t.drawImage(im, 0, 0, w, h); } return c;
    } }; return pg;
  }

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
  var WHO = '甲方|乙方|丙方|供方|需方|买方|卖方|买受人|出卖人|采购方|销售方|供货方|购货方|委托方|受托方|委托人|受托人|出租方|承租方|出租人|承租人|发包方|承包方|发包人|承包人|借款人|出借人|贷款人|担保人|投标人|招标人|申请人|授权人|承诺人|报价单位|报价方|收款单位|付款单位|单位名称|公司名称|开票单位';
  var RE = new RegExp('(?:(' + spaced(WHO) + ')\\s*(?:[（(]([^（）()]{0,16})[）)])?|((?:' + spaced('单位|公司|企业|法人|签字|签署') + ')?\\s*(?:' + spaced('盖章|签章|公章') + ')\\s*(?:处)?))\\s*(?:[（(][^（）()]{0,16}[）)])?\\s*[:：]', 'g');
  var NEAR = new RegExp(spaced('单位地址|地址|委托代理|法定代表|法人代表|授权代表|代表人|代表|负责人|经办人|电话|开户|银行|账号|帐号|税号|日期|签字|盖章|年月日'));
  async function signs(doc) {
    var n = doc.pages.length, from = Math.max(0, n - 12), all = [], out = []; for (var i = from; i < n; i++) { var ls = await doc.pages[i].lines(); ls.forEach(function (l) { all.push({ p: i, l: l }); }); }
    all.forEach(function (a) { var m, hit = []; RE.lastIndex = 0; while ((m = RE.exec(a.l.text))) hit.push(m); hit.forEach(function (m, k) { if (a.l.xs.length < 2) return; var e = m.index + m[0].length, stop = k + 1 < hit.length ? hit[k + 1].index : a.l.text.length, rest = a.l.text.slice(e, stop).replace(/[\s_＿—\-　]/g, ''), seal = /章/.test(m[0].replace(/\s/g, '')), near = all.filter(function (b) { return b.p === a.p && b.l.y > a.l.y + 1 && b.l.y < a.l.y + 62 && NEAR.test(b.l.text); }).length;
      out.push({ who: (m[1] || m[3] || '盖章处').replace(/\s/g, ''), page: a.p, x: a.l.xs[m.index], x1: e < a.l.xs.length ? a.l.xs[e - 1] + a.l.h * .8 : a.l.end, y: a.l.y, empty: !rest, seal: seal, sc: Math.min(near, 5) * 2 + (seal ? 4 : 0) + (a.p + a.l.y / doc.pages[a.p].hMm) / n * 4 }); }); });
    if (!out.length) return []; var top = out.slice().sort(function (a, b) { return b.sc - a.sc; })[0]; if (top.sc < 4) return [];
    var grp = out.filter(function (o) { return o.page === top.page && o.sc > top.sc - 5 && (Math.abs(o.y - top.y) < 9 || (Math.abs(o.x - top.x) < 14 && Math.abs(o.y - top.y) < 95)); }), seen = {};
    return grp.sort(function (a, b) { return Math.abs(a.y - b.y) < 9 ? a.x - b.x : a.y - b.y; }).filter(function (o) { return seen[o.who] ? false : (seen[o.who] = true); }).slice(0, 4);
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
    var n = doc.pages.length, jpg = doc.kind === 'image', type = jpg ? 'image/jpeg' : 'image/png', list = []; for (var i = 0; i < n; i++) { var p = doc.pages[i], c = await merged(doc, i, stamps, seam, Math.max(p.natural || 0, sheetPx(p)), false); list.push(await toBlob(c, type, .95)); drop(c); if (say) say((i + 1) / n); await sleep(0); }
    var ext = jpg ? 'jpg' : 'png'; if (n === 1) return { blob: list[0], ext: ext, shots: list };
    var Z = await need('zip'), z = new Z(); list.forEach(function (b, i) { z.file('第' + (i + 1) + '页.' + ext, b); }); return { blob: await z.generateAsync({ type: 'blob' }), ext: 'zip', shots: list };
  }
  /* 转好角度、切好边、调好浓淡的一小张图（放进 Word 用） */
  async function bake(it, k) { var im = await pic(await ink(it)), a = it.rot * Math.PI / 180, c = Math.abs(Math.cos(a)), s = Math.abs(Math.sin(a)), b = it.clip || { w: it.w * c + it.h * s, h: it.w * s + it.h * c }; if (!it.clip) { b.x = it.x + it.w / 2 - b.w / 2; b.y = it.y + it.h / 2 - b.h / 2; } var cv = mk(b.w * k, b.h * k), t = cv.getContext('2d'); t.imageSmoothingQuality = 'high'; t.globalAlpha = it.alpha; t.translate((it.x + it.w / 2 - b.x) * k, (it.y + it.h / 2 - b.y) * k); t.rotate(a); t.drawImage(im, -it.w / 2 * k, -it.h / 2 * k, it.w * k, it.h * k); var u = await toBytes(cv, 'image/png'); drop(cv); return { bytes: u, x: b.x, y: b.y, w: b.w, h: b.h }; }

  async function toDocx(doc, stamps, seam) {
    var Z = await need('zip'), zip = await Z.loadAsync(doc.raw), dp = new DOMParser(), xs = new XMLSerializer(), W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main', RT = 'http://schemas.openxmlformats.org/package/2006/relationships', CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
    var ct = dp.parseFromString(await zip.file('[Content_Types].xml').async('string'), 'application/xml'); if (!Array.prototype.some.call(ct.getElementsByTagNameNS(CT, 'Default'), function (d) { return (d.getAttribute('Extension') || '').toLowerCase() === 'png'; })) { var df = ct.createElementNS(CT, 'Default'); df.setAttribute('Extension', 'png'); df.setAttribute('ContentType', 'image/png'); ct.documentElement.insertBefore(df, ct.documentElement.firstChild); zip.file('[Content_Types].xml', xs.serializeToString(ct)); }
    var rp = 'word/_rels/document.xml.rels', rf = zip.file(rp), rel = dp.parseFromString(rf ? await rf.async('string') : '<Relationships xmlns="' + RT + '"/>', 'application/xml'), x = dp.parseFromString(await zip.file('word/document.xml').async('string'), 'application/xml'), body = x.getElementsByTagNameNS(W, 'body')[0];
    var ps = bodyParas(x), same = ps.length === doc.paras.length; if (!ps.length) { var np = x.createElementNS(W, 'w:p'); body.insertBefore(np, body.firstChild); ps = [np]; }
    var id = 90000, no = 0; Array.prototype.forEach.call(x.getElementsByTagName('wp:docPr'), function (d) { id = Math.max(id, +d.getAttribute('id') || 0); });
    for (var i = 0; i < doc.pages.length; i++) { var its = itemsOn(doc, stamps, seam, i); for (var j = 0; j < its.length; j++) {
      var it = its[j], b = await bake(it, Math.min(24, 1100 / Math.max(it.w, it.h))), host = null, fromY = 'page', dy = b.y, cy = b.y + b.h / 2; no++; id++;
      /* 钉在离章最近的那一段上：对方电脑里排版有出入，章也跟着落款走。骑缝章钉在页上 */
      if (same) { var best = 1e9; doc.paras.forEach(function (q, k) { if (q.page !== i) return; var d = it.seam ? k * 1e-3 + (q.cell ? 500 : 0) : Math.abs(q.y - cy) + (q.cell ? 60 : 0); if (d < best) { best = d; host = k; } }); if (host !== null && !it.seam) { fromY = 'paragraph'; dy = b.y - doc.paras[host].y; } }
      if (host === null) host = i === 0 ? 0 : i === doc.pages.length - 1 ? ps.length - 1 : clamp(Math.floor(i / doc.pages.length * ps.length), 0, ps.length - 1);
      var file = 'seal_' + no + '_' + Date.now().toString(36) + '.png', rid = 'rIdSeal' + no + Date.now().toString(36), r = rel.createElementNS(RT, 'Relationship'); zip.file('word/media/' + file, b.bytes); r.setAttribute('Id', rid); r.setAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'); r.setAttribute('Target', 'media/' + file); rel.documentElement.appendChild(r);
      var ex = Math.round(b.w * EMU), ey = Math.round(b.h * EMU), art = function (from, y, behind) { return '<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="' + (251650000 + no) + '" behindDoc="' + behind + '" locked="0" layoutInCell="0" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>' + Math.round(b.x * EMU) + '</wp:posOffset></wp:positionH><wp:positionV relativeFrom="' + from + '"><wp:posOffset>' + Math.round(y * EMU) + '</wp:posOffset></wp:positionV><wp:extent cx="' + ex + '" cy="' + ey + '"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="' + id + '" name="印章 ' + no + '"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="' + id + '" name="' + file + '"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="' + rid + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + ex + '" cy="' + ey + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing>'; };
      /* Word 和 WPS 认第一种：钉在落款那一段，衬在字下面。微信、苹果的预览只会看第二种：按整页定位，浮在上面 */
      var run = '<w:r xmlns:w="' + W + '" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:rPr><w:noProof/></w:rPr><mc:AlternateContent><mc:Choice Requires="wp14">' + art(fromY, dy, it.mul ? 1 : 0) + '</mc:Choice><mc:Fallback>' + art('page', b.y, 0) + '</mc:Fallback></mc:AlternateContent></w:r>';
      ps[host].appendChild(x.importNode(dp.parseFromString(run, 'application/xml').documentElement, true));
    } }
    zip.file(rp, xs.serializeToString(rel)); zip.file('word/document.xml', xs.serializeToString(x));
    return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', compression: 'DEFLATE' });
  }

  /* 日期、文字：画成一小张透明图，跟章走同一条路 */
  function textArt(s, mm, color) { var k = 24, f = 'normal ' + Math.round(mm * k) + 'px ' + SONG.map(function (n) { return '"' + n + '"'; }).join(',') + ',serif', t = mk(8, 8).getContext('2d'); t.font = f; var w = Math.max(10, t.measureText(s).width) + mm * k * .3, h = mm * k * 1.4, c = mk(w, h); t = c.getContext('2d'); t.font = f; t.fillStyle = color || '#1b1d21'; t.textBaseline = 'middle'; t.fillText(s, mm * k * .15, h * .52); return { url: c.toDataURL('image/png'), w: c.width / k, h: c.height / k }; }

  global.SealDoc = { need: need, vault: vault, open: open, signs: signs, spot: spot, seamParts: seamParts, itemsOn: itemsOn, ink: ink, textArt: textArt, loadImg: loadImg, heic: heic, toBlob: toBlob, shot: merged, range: range, toPdf: toPdf, toScan: toScan, toImages: toImages, toDocx: toDocx, openPdf: openPdf };
})(window);

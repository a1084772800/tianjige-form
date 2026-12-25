/* 界面：三步走 —— 印章 → 文件 → 下载。参数都收在「精修」里，一样不碰也能用 */
(function () {
  'use strict';
  var D = window.SealDoc, X = window.SealExtract, $ = function (id) { return document.getElementById(id); }, noop = function () {};
  var wide = matchMedia('(min-width:960px)'), calm = matchMedia('(prefers-reduced-motion: reduce)').matches, WX = /MicroMessenger/i.test(navigator.userAgent), TOUCH = matchMedia('(pointer: coarse)').matches;
  var SIZES = { round: [[42, '公章'], [40, '合同章'], [38, '财务章']], oval: [[40, '发票章'], [45, '大号发票章']], square: [[20, '法人章'], [18, '小方章'], [25, '大方章']], free: [[36, '签名'], [28, '小号签名'], [50, '大号签名']] };
  var KIND = { round: '公章', oval: '发票章', square: '法人章', free: '签名' }, INKS = [['', '自动', 'conic-gradient(#C8161E 0 34%, #1B3FAE 0 67%, #15181D 0)'], ['#C8161E', '红', '#C8161E'], ['#1B3FAE', '蓝', '#1B3FAE'], ['#6A2BA8', '紫', '#6A2BA8'], ['#15181D', '黑', '#15181D']];
  function fresh() { return { color: '', rot: 0, level: 0, weight: 0, real: true, fix: true, bridge: true, straight: true, strokes: [] }; }
  var S = { step: 1, view: 'empty', busy: null, src: null, ses: null, it: null, box: null, opt: fresh(), mmW: 42, seal: null, brush: '', doc: null, signs: [], side: '', stamps: [], seam: { on: false, side: 'right', at: .5, pages: '', pad: 0, art: null }, sel: 0, undo: [], redo: [], zoom: 1, job: 0, djob: 0, out: null };
  window.SealApp = S; var uid = 0, P = [];
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; }
  function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (_) { return null; } }
  function rest(ms) { return new Promise(function (r) { setTimeout(r, ms || 0); }); }
  function show(d) { if (d.open) return; d.tabIndex = -1; d.showModal ? d.showModal() : d.setAttribute('open', ''); d.focus(); }
  function hide(d) { if (d.open) d.close ? d.close() : d.removeAttribute('open'); }
  var tt; function toast(s, bad) { var t = $('toast'); (document.querySelector('dialog[open]') || document.body).appendChild(t); t.textContent = s; t.className = 'toast' + (bad ? ' bad' : ''); void t.offsetWidth; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(function () { t.classList.remove('on'); }, Math.max(2600, s.length * 150)); }
  function oops(e) { if (window.console) console.warn(e); toast((e && e.message && /[\u4e00-\u9fff]/.test(e.message)) ? e.message : '这一步没成，再试一次', true); }
  function ask(title, o) { o = o || {}; return new Promise(function (ok) { var d = $('askDlg'), i = $('askInput'), done = false; $('askTitle').textContent = title; i.type = o.type || 'text'; i.value = o.value || ''; i.placeholder = o.hint || ''; var end = function (v) { if (done) return; done = true; hide(d); ok(v); }; $('askForm').onsubmit = function (e) { e.preventDefault(); end(i.value.trim()); }; $('askNo').onclick = function () { end(null); }; d.onclose = function () { if (!d.open) end(null); }; /* 上一次关窗的通知可能晚到，这时窗又开着，不理它 */ show(d); i.focus(); i.select(); }); }
  function askPw(again) { return ask(again ? '密码不对，再输一次' : '这份 PDF 有打开密码', { type: 'password' }); }

  /* ───────── 总状态：主按钮永远只写「下一步该做什么」 ───────── */
  function busy(text, f) { S.busy = text ? { text: text, f: f || 0 } : null; if (text && S.view === 'work') { $('workText').textContent = text; $('workBar').style.width = Math.round((f || 0) * 100) + '%'; } go(); }
  function mainOut() { return WX || S.doc && S.doc.kind === 'image' ? 'img' : 'pdf'; }
  function go() {
    var b = $('goBtn'), t = S.busy ? S.busy.text + (S.busy.f > 0 ? ' ' + Math.round(S.busy.f * 100) + '%' : '…') : !S.seal ? '选印章照片' : !S.doc ? '选要盖章的文件' : idle() ? '盖到文件上' : mainOut() === 'pdf' ? '下载 PDF' : WX ? '存成图片' : '下载图片';
    $('goText').textContent = t; b.style.setProperty('--p', S.busy ? S.busy.f : 0); b.setAttribute('aria-busy', S.busy ? 'true' : 'false'); $('moreBtn').hidden = !(S.seal && S.doc);
    var cur = wide.matches ? (!S.seal ? 1 : !S.doc ? 2 : 3) : S.step, done = [0, !!S.seal, !!(S.doc && (S.stamps.length || S.seam.on)), !!S.out];
    document.querySelectorAll('.steps button').forEach(function (e) { var n = +e.dataset.step; e.classList.toggle('on', n === cur); e.classList.toggle('done', n !== cur && done[n]); e.querySelector('i').textContent = n !== cur && done[n] ? '✓' : n; });
  }
  function step(n) { var was = $('app').dataset.step; S.step = n; $('app').dataset.step = n === 1 ? 1 : 2; if (!wide.matches && was !== $('app').dataset.step) { window.scrollTo(0, 0); if (n > 1 && S.doc) fitPages(); } selPaint(); go(); }
  function view(v) { S.view = v; $('sealDrop').hidden = v !== 'empty'; $('sealWork').hidden = v !== 'work'; $('sealReady').hidden = v !== 'ready'; }
  $('goBtn').onclick = function () { if (S.busy) return; if (!S.seal) { step(1); $('sealFile').click(); } else if (!S.doc) { step(2); $('docFile').click(); } else if (idle()) show($('useDlg')); else make(mainOut()); };

  /* ───────── 一、印章 ───────── */
  function isPdf(f) { return /\.pdf$/i.test(f.name || '') || f.type === 'application/pdf'; }
  function isWord(f) { return /\.(docx?|wps|rtf)$/i.test(f.name || '') || /word/.test(f.type || ''); }
  function draw(cv, src) { cv.width = src.width; cv.height = src.height; cv.getContext('2d').drawImage(src, 0, 0); }
  /* 认得出是不是同一张照片：同一张重新提，印章夹里只留一份 */
  async function sig(f) { try { var b = new Uint8Array(await f.arrayBuffer()), h = 2166136261, s = Math.max(1, b.length >> 13); for (var i = 0; i < b.length; i += s) h = Math.imul(h ^ b[i], 16777619); return (h >>> 0).toString(36) + '-' + b.length; } catch (_) { return ''; } }
  async function takeSeal(f) {
    if (isWord(f)) return toast('Word 不能当印章来源。截个图，或另存成 PDF 再选', true); var job = ++S.job; step(1); view('work'); $('workCv').width = 1; busy('打开照片', .02); if (window.SealSR) SealSR.load().catch(noop);
    try {
      if (isPdf(f)) { var d = await D.openPdf(await f.arrayBuffer(), f.name, askPw); if (job !== S.job) return; await hunt(d, job, await sig(f)); }
      else { var im; try { im = await D.loadImg(URL.createObjectURL(f)); } catch (_) { throw new Error(D.heic(f)); } if (job !== S.job) return; var cut = cutout(im); if (cut) return adopt(cut); S.src = { node: im, key: await sig(f) }; S.ses = X.open(im); }
      if (job === S.job) await opened();
    } catch (e) { if (job !== S.job) return; busy(); view(S.seal ? 'ready' : 'empty'); oops(e); }
  }
  /* PDF 里找章：先看最后一页，再两头往中间翻。纸边那一条骑缝章不算整枚 */
  function strip(c) { return (c.x < S.ses.W * .015 || c.x + c.w > S.ses.W * .985) && c.w < c.h * .75; }
  async function hunt(pdf, job, key) { var n = pdf.pages.length, order = []; for (var a = 0, z = n - 1; a <= z && order.length < 12; a++, z--) { order.push(z); if (a < z) order.push(a); } S.src = { pdf: pdf, page: n - 1, key: key }; for (var i = 0; i < order.length; i++) { busy('翻到第 ' + (order[i] + 1) + ' 页找印章', .04); var hit = await pdfPage(order[i]); if (job !== S.job || hit) return; } await pdfPage(n - 1); }
  async function pdfPage(i) { var p = S.src.pdf.pages[i], c = await p.draw(Math.round(p.wMm / 25.4 * 300)); S.src.page = i; S.src.mm = p.wMm / c.width; S.ses = X.open(c); S.ses.cands.sort(function (a, b) { return strip(a) - strip(b); }); return S.ses.cands.some(function (q) { return !strip(q); }); }
  async function opened() { if (S.ses.cands.length) return take(S.ses.cands[0]); busy(); view(S.seal ? 'ready' : 'empty'); frame('没认出印章。在它外面框一圈', 'box'); }
  /* 已经抠好的透明图：裁掉空边直接用 */
  function cutout(im) {
    var W = im.naturalWidth, H = im.naturalHeight, k = Math.min(1, 160 / Math.max(W, H)), c = el('canvas'); c.width = Math.max(1, W * k | 0); c.height = Math.max(1, H * k | 0); var t = c.getContext('2d', { willReadFrequently: true }); t.drawImage(im, 0, 0, c.width, c.height); var d = t.getImageData(0, 0, c.width, c.height).data, no = 0, n = d.length / 4; for (var i = 3; i < d.length; i += 4) if (d[i] < 40) no++; if (no < n * .25 || no > n * .995) return null;
    var q = Math.min(1, 1600 / Math.max(W, H)); c.width = Math.round(W * q); c.height = Math.round(H * q); t.drawImage(im, 0, 0, c.width, c.height); d = t.getImageData(0, 0, c.width, c.height).data; var x0 = c.width, y0 = c.height, x1 = 0, y1 = 0; for (var y = 0, p = 3; y < c.height; y++) for (var x = 0; x < c.width; x++, p += 4) if (d[p] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    var r = el('canvas'); r.width = x1 - x0 + 1; r.height = y1 - y0 + 1; r.getContext('2d', { willReadFrequently: true }).drawImage(c, -x0, -y0); return r;
  }
  function adopt(cv) { var a = cv.height / cv.width, kd = a > .9 && a < 1.1 ? 'round' : a > .6 && a < .85 ? 'oval' : 'free'; if (kd === 'round') { var q = cv.getContext('2d'), m = Math.round(cv.width * .04), e = cv.width - 1 - m, h = cv.height - 1 - m, hit = [[m, m], [e, m], [m, h], [e, h]].filter(function (p) { return q.getImageData(p[0], p[1], 1, 1).data[3] > 60; }).length; if (hit > 2) kd = 'square'; } S.it = S.ses = null; S.opt = fresh(); begin(kd, SIZES[kd][0][0]); S.seal.url = cv.toDataURL('image/png'); S.seal.w = S.mmW; S.seal.h = S.mmW * a; draw($('outCv'), cv); shown(false); toast('这张已经是透明底，直接就能用'); }
  /* 这张照片上这个位置以前提过：接着用原来那一份（名字、大小照旧），不往印章夹里多塞一枚 */
  function begin(kind, mm, box) {
    var key = box && S.src && S.src.key ? S.src.key + (S.src.pdf ? '/' + S.src.page : '') : '', at = key ? [(box.x + box.w / 2) / S.ses.W, (box.y + box.h / 2) / S.ses.H] : null;
    var old = key && kept.filter(function (r) { return r.src === key && r.spot && Math.abs(r.spot[0] - at[0]) < .05 && Math.abs(r.spot[1] - at[1]) < .05; })[0], same = old && old.preset === kind;
    S.mmW = same ? +old.widthMm || mm : mm; S.seal = { id: old ? old.id : 'seal_' + Date.now().toString(36) + (++uid), name: same ? old.name : named(KIND[kind]), kind: kind, w: S.mmW, h: S.mmW, url: '', at: old ? old.createdAt : 0, src: key, spot: at };
  }
  var kept = [], names = []; function named(n) { if (names.indexOf(n) < 0) return n; for (var i = 2; names.indexOf(n + ' ' + i) >= 0; i++); return n + ' ' + i; }
  function realMm(kind, box) { if (!S.src || !S.src.mm) return SIZES[kind][0][0]; var mm = Math.max(box.w, kind === 'round' || kind === 'square' ? box.h : 0) * S.src.mm, near = SIZES[kind].map(function (z) { return z[0]; }).sort(function (a, b) { return Math.abs(a - mm) - Math.abs(b - mm); })[0]; return Math.abs(near - mm) / mm < .06 ? near : clamp(Math.round(mm * 2) / 2, 8, 120); }

  async function take(box, o) {
    var job = ++S.job; o = o || {}; brush(''); view('work'); toTop(); var c = $('workCv'), m = Math.max(box.w, box.h) * .08, bw = box.w + m * 2, bh = box.h + m * 2, k = Math.min(1.5, 720 / Math.max(bw, bh)); c.width = Math.max(1, bw * k); c.height = Math.max(1, bh * k); var t = c.getContext('2d'); t.fillStyle = '#fff'; t.fillRect(0, 0, c.width, c.height); t.imageSmoothingQuality = 'high'; t.drawImage(S.ses.src, box.x - m, box.y - m, bw, bh, 0, 0, c.width, c.height); busy('找到印章', .04); await rest(30);
    try {
      var it = await X.pick(S.ses, box, { mode: o.mode, dir: o.dir, exact: o.exact, onStep: function (s, f) { if (job === S.job) busy(s, f); } }); if (job !== S.job) return; await rest(0);
      S.it = it; S.box = box; S.opt = fresh(); if (o.color) S.opt.color = o.color; begin(it.type, realMm(it.type, box), box); bake(true); if (job !== S.job) return;
      shown(true);
    } catch (e) { if (job !== S.job) return; busy(); view(S.seal && S.seal.url ? 'ready' : 'empty'); if (window.console) console.warn(e); frame('这一块没抠出来。在印章外面重新框一圈', 'box'); }
  }
  /* 按当前参数出成品。full＝拿去盖的那一份，拖滑杆时先出小的 */
  function bake(full) {
    var cv = X.render(S.it, S.opt, full ? 1600 : 800); draw($('outCv'), cv); if (!full) return; var per = S.mmW / S.it.size[0]; S.seal.url = cv.toDataURL('image/png'); S.seal.w = cv.width * per; S.seal.h = cv.height * per; draw($('orgCv'), X.original(S.it, S.opt, 800));
  }
  var rq = 0; function soon() { if (!rq) rq = requestAnimationFrame(function () { rq = 0; if (S.it) bake(false); }); }
  function settle() { if (!S.it) return; if (rq) { cancelAnimationFrame(rq); rq = 0; } bake(true); sync(); keep(); }
  function shown(fromPhoto) {
    busy(); view('ready'); $('cmpRow').hidden = $('lookRow').hidden = $('tuneBtn').hidden = $('orgCv').hidden = $('cutLine').hidden = !fromPhoto; tuneOpen(false); tunePaint(); sizes(); $('sealName').value = S.seal.name; alts();
    var px = fromPhoto && S.box ? Math.round(Math.max(S.box.w, S.box.h)) : 999, h = px < 300 ? '照片里这枚章只有 ' + px + ' 个点宽，放大看会有点糊。靠近重拍，让章占满大半个画面，就更清楚。' : fromPhoto && S.it.how === 'plain' && px < 700 ? '这台设备用不了补清，先按普通放大处理。换台手机或电脑打开，会更清楚。' : ''; $('sealHint').hidden = !h; $('sealHint').textContent = h;
    if (fromPhoto) sweep(); keep(); if (S.doc) { if (!S.stamps.some(function (s) { return s.kind === 'seal'; })) autoPlace(); else sync(); } go(); warm();
  }
  function toTop() { $('paneSeal').scrollTop = 0; if (!wide.matches) window.scrollTo(0, 0); }
  var sw = 0; function cmp(v) { $('cmpR').value = v; $('orgCv').style.clipPath = 'inset(0 0 0 ' + v + '%)'; $('orgCv').style.webkitClipPath = $('orgCv').style.clipPath; $('cutLine').style.left = v + '%'; $('cutLine').style.opacity = v > 0 && v < 100 ? 1 : 0; }
  function sweep() { cancelAnimationFrame(sw); if (calm) return cmp(100); cmp(0); var t0 = 0; sw = requestAnimationFrame(function f(t) { if (!t0) t0 = t + 260; var k = clamp((t - t0) / 950, 0, 1); k = k * k * (3 - 2 * k); cmp(k * 100); if (k < 1) sw = requestAnimationFrame(f); }); }
  $('cmpR').oninput = function () { cancelAnimationFrame(sw); cmp(+this.value); };
  function alts() { var b = $('alts'), cs = S.ses ? S.ses.cands : []; b.textContent = ''; b.hidden = cs.length < 2 || !S.it; if (b.hidden) return; cs.slice(0, 6).forEach(function (c) { var e = el('button', c === S.box ? 'on' : ''), v = el('canvas'), k = 120 / Math.max(c.w, c.h); e.type = 'button'; e.setAttribute('aria-label', '换成这一枚'); v.width = c.w * k; v.height = c.h * k; v.getContext('2d').drawImage(S.ses.src, c.x, c.y, c.w, c.h, 0, 0, v.width, v.height); e.appendChild(v); e.onclick = function () { if (c !== S.box) take(c); }; b.appendChild(e); }); }

  /* 实际大小 */
  function sizes() { var s = $('sizeSel'), list = SIZES[S.seal.kind] || SIZES.round, a = S.seal.h / S.seal.w; s.textContent = ''; list.forEach(function (z) { var o = el('option', '', z[1] + ' · ' + z[0] + (S.seal.kind === 'oval' ? '×' + Math.round(z[0] * a) : '') + ' 毫米'); o.value = z[0]; s.appendChild(o); }); var o = el('option', '', '自己填大小'); o.value = 'own'; s.appendChild(o); var std = list.some(function (z) { return Math.abs(z[0] - S.mmW) < .01; }); s.value = std ? S.mmW : 'own'; $('sizeOwn').hidden = std; $('sizeNum').value = Math.round(S.mmW * 10) / 10; }
  function setMm(mm) { if (!(mm >= 5 && mm <= 200) || !S.seal) return; var k = mm / S.mmW; S.mmW = mm; S.seal.w *= k; S.seal.h *= k; sync(); keep(); }
  $('sizeSel').onchange = function () { var own = this.value === 'own'; $('sizeOwn').hidden = !own; if (own) { $('sizeNum').focus(); $('sizeNum').select(); } else { $('sizeNum').value = this.value; setMm(+this.value); } };
  $('sizeNum').onchange = function () { setMm(clamp(+this.value || S.mmW, 8, 120)); };
  $('sealName').onchange = function () { S.seal.name = this.value.trim() || KIND[S.seal.kind]; this.value = S.seal.name; keep(); };

  /* 印章夹：提好自动存，下次直接用 */
  var kt; function keep() { $('savedRow').hidden = !!S.seal.nosave; clearTimeout(kt); if (S.seal.nosave) return; var s = S.seal; kt = setTimeout(function () { if (s.nosave || !s.url) return; D.vault.save({ id: s.id, name: s.name, dataUrl: s.url, widthMm: s.w, heightMm: s.h, preset: s.kind, src: s.src || '', spot: s.spot || null, createdAt: s.at || (s.at = Date.now()) }).then(function (ok) { if (s === S.seal) $('savedText').textContent = ok === false ? '这台设备存不下，先下载一份' : '已存进本机印章夹，下次直接用'; vault(); }); }, 120); }
  $('unsaveBtn').onclick = function () { S.seal.nosave = true; $('savedRow').hidden = true; D.vault.remove(S.seal.id).then(vault); toast('印章夹里那份删掉了，这一次还能接着用'); };
  function vault() { return D.vault.list().then(function (a) { a = a.filter(function (r) { return r && r.dataUrl; }); kept = a; names = a.map(function (r) { return r.name; }); $('vaultCard').hidden = !a.length; $('vaultN').textContent = a.length + ' 枚'; var u = $('vaultList'); u.textContent = ''; a.forEach(function (r) { var li = el('li'), b = el('button', 'use' + (S.seal && S.seal.id === r.id ? ' on' : '')), im = new Image(), x = el('button', 'del', '×'); b.type = x.type = 'button'; im.src = r.dataUrl; im.alt = ''; b.appendChild(im); b.appendChild(el('span', '', r.name || '印章')); b.onclick = function () { reuse(r); }; x.setAttribute('aria-label', '删掉' + (r.name || '印章')); x.onclick = function () { if (confirm('删掉「' + (r.name || '印章') + '」？')) { if (S.seal && S.seal.id === r.id) { S.seal.nosave = true; $('savedRow').hidden = true; } D.vault.remove(r.id).then(vault); } }; li.appendChild(b); li.appendChild(x); u.appendChild(li); }); }).catch(noop); }
  function reuse(r) { ++S.job; D.loadImg(r.dataUrl).then(function (im) { var a = im.naturalHeight / im.naturalWidth, p = String(r.preset || ''); S.it = S.ses = S.box = null; S.opt = fresh(); brush(''); var kd = SIZES[p] ? p : /legal/.test(p) ? 'square' : /sign/.test(p) ? 'free' : /invoice/.test(p) || Math.abs(a - .75) < .08 ? 'oval' : Math.abs(a - 1) < .1 ? 'round' : 'free', w = +r.widthMm || SIZES[kd][0][0]; S.seal = { id: r.id, name: r.name || KIND[kd], kind: kd, url: r.dataUrl, w: w, h: w * a, at: r.createdAt, src: r.src, spot: r.spot }; S.mmW = w; var c = $('outCv'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0); shown(false); if (S.doc) { if (idle()) show($('useDlg')); else if (!wide.matches) step(2); } }).catch(oops); }
  $('vaultClear').onclick = function () { if (!confirm('把本机存过的印章全删掉？')) return; D.vault.list().then(function (a) { return Promise.all(a.map(function (r) { return D.vault.remove(r.id); })); }).then(function () { if (S.seal) { S.seal.nosave = true; $('savedRow').hidden = true; } vault(); toast('清空了'); }); };

  /* 精修 */
  function tuneOpen(on) { $('tune').hidden = !on; $('sealReady').classList.toggle('tuning', on); document.documentElement.style.setProperty('--top', document.querySelector('.top').offsetHeight + 'px'); $('tuneBtn').setAttribute('aria-expanded', on); $('tuneBtn').textContent = on ? '收起精修' : '不满意？精修'; if (!on) brush(''); }
  $('tuneBtn').onclick = function () { var on = $('tune').hidden, w = wide.matches; tuneOpen(on); if (!on) return toTop(); var y = $('tune').getBoundingClientRect().top - $('view').offsetHeight - 14 - (w ? $('paneSeal').getBoundingClientRect().top : document.querySelector('.top').offsetHeight); (w ? $('paneSeal') : window).scrollBy({ top: y, behavior: calm ? 'auto' : 'smooth' }); };
  $('tuneDone').onclick = function () { tuneOpen(false); toTop(); };
  function tunePaint() { var o = S.opt; $('levelR').value = Math.round(o.level * 100); $('levelO').textContent = signed(o.level * 100); $('weightR').value = Math.round(o.weight * 100); $('weightO').textContent = signed(o.weight * 100); $('rotR').value = o.rot; $('rotO').textContent = o.rot + '°'; $('fixC').checked = o.fix; $('fixC').parentNode.hidden = o.real; document.querySelectorAll('[data-look]').forEach(function (b) { var on = (b.dataset.look === 'real') === !!o.real; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }); $('bridgeC').checked = o.bridge; $('straightC').checked = o.straight; var b = $('swatches'); b.textContent = ''; INKS.forEach(function (k) { var e = el('button', o.color === k[0] ? 'on' : ''); e.type = 'button'; e.style.background = k[2]; e.title = k[1]; e.setAttribute('aria-label', '颜色：' + k[1]); e.onclick = function () { tint(k[0]); }; b.appendChild(e); }); var e = el('button', 'src' + (o.color === 'src' ? ' on' : ''), '照片原色'); e.type = 'button'; e.onclick = function () { tint('src'); }; b.appendChild(e); var l = el('label', '', '自定义'), i = el('input'); i.type = 'color'; i.value = /^#/.test(o.color) ? o.color : '#C8161E'; i.onchange = function () { tint(this.value); }; l.appendChild(i); b.appendChild(l); }
  function signed(v) { v = Math.round(v); return v > 0 ? '+' + v : String(v); } function tint(c) { S.opt.color = c; tunePaint(); settle(); }
  [['levelR', 'level'], ['weightR', 'weight']].forEach(function (k) { $(k[0]).oninput = function () { S.opt[k[1]] = this.value / 100; $(k[1] + 'O').textContent = signed(+this.value); cancelAnimationFrame(sw); cmp(100); soon(); }; $(k[0]).onchange = settle; });
  $('rotR').oninput = function () { S.opt.rot = +this.value; $('rotO').textContent = S.opt.rot + '°'; cmp(100); soon(); }; $('rotR').onchange = settle;
  document.querySelectorAll('[data-rot]').forEach(function (b) { b.onclick = function () { var d = +b.dataset.rot; S.opt.rot = d ? ((S.opt.rot + d + 540) % 360) - 180 : 0; tunePaint(); settle(); }; });
  /* 样子：照片原样（默认）｜描清楚。两种摆位差一点点，涂抹过的不带过去 */
  document.querySelectorAll('[data-look]').forEach(function (b) { b.onclick = function () { var r = b.dataset.look === 'real'; if (!S.it || S.opt.real === r) return; S.opt.real = r; S.opt.strokes = []; cmp(100); tunePaint(); settle(); }; });
  [['fixC', 'fix'], ['bridgeC', 'bridge'], ['straightC', 'straight']].forEach(function (k) { $(k[0]).onchange = function () { S.opt[k[1]] = this.checked; if (k[1] === 'straight') S.opt.strokes = []; settle(); }; });
  document.querySelectorAll('#bgs button').forEach(function (b) { b.onclick = function () { $('view').dataset.bg = b.dataset.bg; document.querySelectorAll('#bgs button').forEach(function (x) { x.classList.toggle('on', x === b); }); cmp(100); }; });
  function brush(m) { S.brush = m; $('view').classList.toggle('brush', !!m); $('brushRow').hidden = !m; document.querySelectorAll('[data-brush]').forEach(function (b) { b.classList.toggle('on', b.dataset.brush === m); }); if (m) { cancelAnimationFrame(sw); cmp(100); } }
  document.querySelectorAll('[data-brush]').forEach(function (b) { b.onclick = function () { brush(S.brush === b.dataset.brush ? '' : b.dataset.brush); }; });
  $('brushR').oninput = function () { $('brushO').textContent = this.value; }; $('brushClear').onclick = function () { S.opt.strokes = []; settle(); };
  $('resetBtn').onclick = function () { S.opt = fresh(); brush(''); tunePaint(); settle(); };
  $('view').addEventListener('pointerdown', function (e) {
    if (!S.brush || !S.it) return; e.preventDefault(); var v = $('view'), c = $('outCv'), sk = { m: S.brush, r: 0, p: [] }, id = e.pointerId;
    var at = function (ev) { var b = v.getBoundingClientRect(), k = Math.min(b.width / c.width, b.height / c.height), x = (ev.clientX - b.left - b.width / 2) / k, y = (ev.clientY - b.top - b.height / 2) / k, a = S.opt.rot * Math.PI / 180, z = S.it.size; sk.r = $('brushR').value / 2 / k / z[0]; sk.p.push([(x * Math.cos(a) + y * Math.sin(a) + z[0] / 2) / z[0], (-x * Math.sin(a) + y * Math.cos(a) + z[1] / 2) / z[0]]); };
    at(e); S.opt.strokes.push(sk); soon(); drag(id, function (ev) { at(ev); soon(); }, settle);
  });
  /* 手指或鼠标按住以后的跟踪，挂在窗口上，出了边也不丢 */
  function drag(id, mv, up) { var m = function (e) { if (e.pointerId === id) { e.preventDefault(); mv(e); } }, u = function (e) { if (e.pointerId !== id) return; removeEventListener('pointermove', m); removeEventListener('pointerup', u); removeEventListener('pointercancel', u); up(e); }; addEventListener('pointermove', m, { passive: false }); addEventListener('pointerup', u); addEventListener('pointercancel', u); }

  /* 在照片上框一下；或点一下印泥颜色 */
  var B = null;
  function frame(title, mode) { if (!S.ses) return toast('这枚是印章夹里存的，没有照片可框。重新选一张照片', true); B = { mode: mode }; $('boxTitle').textContent = title; $('boxOk').hidden = mode === 'drop'; $('boxPager').hidden = !(S.src && S.src.pdf && S.src.pdf.pages.length > 1); show($('boxDlg')); boxDraw(); }
  function boxDraw() { var c = $('boxCv'), s = S.ses, k = Math.min(1, 1600 / Math.max(s.W, s.H)); c.width = Math.round(s.W * k); c.height = Math.round(s.H * k); c.getContext('2d').drawImage(s.src, 0, 0, c.width, c.height); if (S.src && S.src.pdf) $('boxPage').textContent = (S.src.page + 1) + ' / ' + S.src.pdf.pages.length; B.r = B.mode === 'box' && s.cands[0] ? s.cands[0] : null; rub(); }
  function rub() { var r = B.r, e = $('rub'); $('boxOk').disabled = !r; e.hidden = !r; if (!r) return; var c = $('boxCv').getBoundingClientRect(), v = $('boxView').getBoundingClientRect(), k = c.width / S.ses.W; e.style.cssText = 'left:' + (c.left - v.left + r.x * k) + 'px;top:' + (c.top - v.top + r.y * k) + 'px;width:' + r.w * k + 'px;height:' + r.h * k + 'px'; }
  $('boxView').addEventListener('pointerdown', function (e) {
    e.preventDefault(); var c = $('boxCv').getBoundingClientRect(), at = function (ev) { return [clamp((ev.clientX - c.left) / c.width, 0, 1) * S.ses.W, clamp((ev.clientY - c.top) / c.height, 0, 1) * S.ses.H]; }, a = at(e);
    if (B.mode === 'drop') { var r = X.dropper(S.ses, a[0], a[1]), cs = X.refind(S.ses, r.mode, r.dir), hit = cs.filter(function (q) { return a[0] >= q.x && a[0] <= q.x + q.w && a[1] >= q.y && a[1] <= q.y + q.h; })[0] || cs[0]; if (!hit) return toast('按这个颜色没找到成片的章，直接框一下更快', true); hide($('boxDlg')); S.ses.cands = cs; return take(hit, { mode: r.mode, dir: r.dir, color: r.mode === 'pick' ? r.hex : '' }); }
    drag(e.pointerId, function (ev) { var b = at(ev); B.r = { x: Math.min(a[0], b[0]), y: Math.min(a[1], b[1]), w: Math.abs(a[0] - b[0]), h: Math.abs(a[1] - b[1]), man: true }; rub(); }, function () { if (B.r && (B.r.w < S.ses.W * .015 || B.r.h < S.ses.H * .008)) { B.r = null; rub(); } });
  });
  $('boxOk').onclick = function () { var r = B.r; if (!r) return; hide($('boxDlg')); if (!r.man) return take(r); /* 人手框的那一块里再认一次是什么颜色 */ var ink = X.refind(S.ses, 'auto').filter(function (q) { var x = q.x + q.w / 2, y = q.y + q.h / 2; return x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h; })[0]; take(r, { exact: true, mode: ink ? ink.color : inkOf(r) }); };
  /* 自动认不出来的那一块：看里面是彩色多还是黑色多 */
  function inkOf(r) { var c = el('canvas'), k = Math.min(1, 160 / Math.max(r.w, r.h)); c.width = Math.max(1, r.w * k); c.height = Math.max(1, r.h * k); var t = c.getContext('2d', { willReadFrequently: true }); t.drawImage(S.ses.src, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height); var d = t.getImageData(0, 0, c.width, c.height).data, n = { red: 0, blue: 0, purple: 0, dark: 0 }; for (var i = 0; i < d.length; i += 4) { var R = d[i], G = d[i + 1], b = d[i + 2], mx = Math.max(R, G, b), mn = Math.min(R, G, b); if (mx - mn > 38) { if (R === mx && b < R * .72) n.red++; else if (b === mx && R < b * .72) n.blue++; else if (G === mn) n.purple++; } else if (mx < 110) n.dark++; } var best = ['red', 'blue', 'purple'].sort(function (p, q) { return n[q] - n[p]; })[0]; return n[best] > c.width * c.height * .006 ? best : 'dark'; }
  $('boxCancel').onclick = function () { hide($('boxDlg')); }; $('reboxBtn').onclick = function () { frame('在印章外面框一圈', 'box'); }; $('dropBtn').onclick = function () { frame('点一下印章上的颜色', 'drop'); };
  [['boxPrev', -1], ['boxNext', 1]].forEach(function (k) { $(k[0]).onclick = async function () { var i = clamp(S.src.page + k[1], 0, S.src.pdf.pages.length - 1); if (i === S.src.page) return; try { await pdfPage(i); boxDraw(); } catch (e) { oops(e); } }; });

  function pick(id) { return function () { $(id).click(); }; }
  $('pickSealBtn').onclick = $('changeSealBtn').onclick = pick('sealFile'); $('shootBtn').onclick = pick('shootFile'); $('shootBtn').hidden = !TOUCH; $('pickDocBtn').onclick = $('changeDocBtn').onclick = pick('docFile');
  ['sealFile', 'shootFile'].forEach(function (id) { $(id).onchange = function () { var f = this.files[0]; if (f) takeSeal(f); this.value = ''; }; }); $('docFile').onchange = function () { var f = Array.prototype.slice.call(this.files); this.value = ''; if (f.length) takeDoc(f); };
  function demo() { return window.SealDemo ? Promise.resolve(window.SealDemo) : new Promise(function (ok, no) { var s = el('script'); s.src = 'assets/seal/seal-demo.js?v=1225a'; s.onload = function () { ok(window.SealDemo); }; s.onerror = function () { no(new Error('示例没载下来，再点一次')); }; document.head.appendChild(s); }); }
  $('demoSealBtn').onclick = function () { demo().then(function (m) { ++S.job; if (window.SealSR) SealSR.load().catch(noop); view('work'); S.src = { node: m.photo(), key: 'demo' }; S.ses = X.open(S.src.node); return opened(); }).catch(oops); };
  $('demoDocBtn').onclick = function () { busy('打开示例', 0); demo().then(function (m) { return m.contract(); }).then(function (f) { return takeDoc([f]); }).catch(function (e) { busy(); oops(e); }); };
  function savePng(white) { D.loadImg(S.seal.url).then(function (im) { var c = el('canvas'), t = c.getContext('2d'); c.width = im.naturalWidth; c.height = im.naturalHeight; if (white) { t.fillStyle = '#fff'; t.fillRect(0, 0, c.width, c.height); } t.drawImage(im, 0, 0); return D.toBlob(c, 'image/png'); }).then(function (b) { done(b, S.seal.name + (white ? '_白底' : '_透明底') + '.png', b); }).catch(oops); }
  $('pngBtn').onclick = function () { savePng(false); }; $('whiteBtn').onclick = function () { savePng(true); };
  /* 趁他在看，把后面要用的先载好 */
  var warmed; function warm() { if (warmed) return; warmed = 1; setTimeout(async function () { var k = ['zip', 'docx', 'pdfjs', 'pdflib']; for (var i = 0; i < 4; i++) { try { await D.need(k[i]); } catch (_) {} await rest(120); } }, 1500); }

  /* ───────── 二、文件 ───────── */
  async function takeDoc(files) {
    var job = ++S.djob; step(2); $('docDrop').hidden = false; busy('正在打开文件', 0);
    try { var d = await D.open(files, askPw); if (job !== S.djob) return; var g = []; try { g = await D.signs(d); } catch (e) { if (window.console) console.warn(e); } if (job !== S.djob) return; P.forEach(function (p) { if (p.url) URL.revokeObjectURL(p.url); });
      S.doc = d; S.signs = g; S.side = ''; S.stamps = []; S.seam.on = false; S.sel = 0; S.undo = []; S.redo = []; S.zoom = 1; S.out = null; $('docDrop').hidden = true; $('docBox').hidden = false; $('docName').textContent = d.name; $('docInfo').textContent = d.pages.length + ' 页' + (d.kind === 'image' ? '，按 A4 纸宽算大小' : ''); $('seamBox').hidden = true; $('seamBtn').setAttribute('aria-expanded', 'false'); $('seamBtn').classList.remove('on'); build(); busy(); if (S.seal && S.seal.url) autoPlace(); else toast('文件好了，再选印章照片');
    } catch (e) { if (job !== S.djob) return; busy(); $('docDrop').hidden = !!S.doc; oops(e); }
  }
  function build() { var box = $('pages'); io.disconnect(); box.textContent = ''; Q = []; P = S.doc.pages.map(function (p, i) { var e = el('div', 'pg wait'); e.dataset.i = i; if (S.doc.pages.length > 1) e.appendChild(el('span', 'no', '第 ' + (i + 1) + ' 页')); box.appendChild(e); return { el: e, url: '', px: 0 }; }); fitPages(); P.forEach(function (p) { io.observe(p.el); }); var j = $('jumpSel'); j.textContent = ''; j.hidden = P.length < 4; P.forEach(function (_, i) { var o = el('option', '', '第 ' + (i + 1) + ' 页'); o.value = i; j.appendChild(o); }); whos(); }
  var hold = 0, tick = 0; $('jumpSel').onchange = function () { hold = Date.now() + 1200; P[+this.value].el.scrollIntoView({ block: 'start', behavior: calm ? 'auto' : 'smooth' }); };
  addEventListener('scroll', function () { if (tick || !S.doc || $('jumpSel').hidden) return; tick = setTimeout(function () { tick = 0; if (S.doc && Date.now() > hold) $('jumpSel').value = seen(); }, 120); }, { passive: true });
  function fitPages() { if (!S.doc) return; var box = $('pages'), cs = getComputedStyle(box), av = box.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight); if (av < 60) return; var mx = Math.max.apply(null, S.doc.pages.map(function (p) { return p.wMm; })), w = Math.min(av, 900) * S.zoom; S.doc.pages.forEach(function (p, i) { var x = w * p.wMm / mx; P[i].el.style.width = x.toFixed(1) + 'px'; P[i].el.style.height = (x * p.hMm / p.wMm).toFixed(1) + 'px'; }); }
  /* 页图滚到附近才画，一张一张来 */
  var Q = [], run = false, io = new IntersectionObserver(function (es) { es.forEach(function (e) { var i = +e.target.dataset.i; if (!P[i] || P[i].el !== e.target) return; P[i].near = e.isIntersecting; if (e.isIntersecting) want(i); }); }, { rootMargin: '900px 0px' });
  function want(i) { var p = P[i], px = clamp(Math.round(p.el.clientWidth * Math.min(devicePixelRatio || 1, 2.5)), 1100, 2600); if (p.px >= px * .8 || Q.indexOf(i) >= 0) return; Q.push(i); pump(px); }
  async function pump(px) { if (run) return; run = true; while (Q.length) { var i = Q.shift(), d = S.doc, p = P[i]; px = clamp(Math.round(p.el.clientWidth * Math.min(devicePixelRatio || 1, 2.5)), 1100, 2600); try { var c = await d.pages[i].draw(px), b = await D.toBlob(c, 'image/jpeg', .92); c.width = 1; if (d !== S.doc) continue; var im = new Image(), old = p.el.querySelector('.base'); im.className = 'base'; im.alt = '第 ' + (i + 1) + ' 页'; im.draggable = false; im.src = URL.createObjectURL(b); if (im.decode) await im.decode().catch(noop); p.el.insertBefore(im, p.el.firstChild); if (old) old.remove(); if (p.url) URL.revokeObjectURL(p.url); p.url = im.src; p.px = px; p.el.classList.remove('wait'); } catch (e) { p.px = 1e9; oops(e); } } run = false; }
  [['zoomIn', 1.25], ['zoomOut', .8]].forEach(function (k) { $(k[0]).onclick = function () { S.zoom = clamp(S.zoom * k[1], .4, 4); if (Math.abs(S.zoom - 1) < .06) S.zoom = 1; fitPages(); P.forEach(function (p, i) { if (p.near) want(i); }); }; });
  addEventListener('resize', function () { fitPages(); go(); });

  /* 盖在哪 */
  function spotOf(s) { var w = S.seal.w, h = S.seal.h; if (s) { var q = D.spot(S.doc, s, w, h); return { page: s.page, x: q.x, y: q.y }; } var i = S.doc.pages.length - 1, p = S.doc.pages[i]; return { page: i, x: clamp(p.wMm * .68 - w / 2, 2, Math.max(2, p.wMm - w - 2)), y: clamp(p.hMm * .76 - h / 2, 2, Math.max(2, p.hMm - h - 2)) }; }
  function autoPlace() { var g = S.signs, mine = ls('seal_side'), s = g.filter(function (q) { return q.who === mine; })[0] || g.filter(function (q) { return q.empty; })[0] || g[0] || null; mark(); if (s && s.each) eachPage(s); else addSeal(spotOf(s)); S.side = s ? s.who + (s.each ? '*' : '') : '右下角'; whos(); if (!wide.matches && S.step === 1) step(2); paintAll(); reveal(); toast(s ? s.each ? '这份有 ' + s.each.length + ' 页要盖，每页盖好一枚了，拖动可以挪' : '已盖在「' + s.who + '」落款处，拖动可以挪' : '没找到落款处，先放在最后一页右下，拖过去就行'); }
  /* 一页一份的（授权书、证明）：每页各盖一枚。手盖的不会一模一样，角度差 3 度以内，位置差 1 毫米上下 */
  function eachPage(s) { var r = function (n) { var v = Math.sin(n * 12.9898 + 4.1) * 43758.5453; return (v - Math.floor(v)) * 2 - 1; }, first = 0; s.each.forEach(function (e, i) { var a = addSeal(spotOf(e)); a.grp = true; a.rot = Math.round(r(i * 3 + 1) * 30) / 10; a.x += r(i * 3 + 2) * 1.2; a.y += r(i * 3 + 3) * 1.2; first = first || a.id; }); S.sel = first; }
  function addSeal(at) { var s = { id: ++uid, sid: S.seal.id, kind: 'seal', page: at.page, x: at.x, y: at.y, w: S.seal.w, h: S.seal.h, rot: 0, alpha: 1, grain: 0, url: S.seal.url, knd: S.seal.kind }; S.seal.used = true; S.stamps.push(s); S.sel = s.id; return s; }
  /* 文件上已经盖了别的章，这时又选好一枚新的 */
  function idle() { return !!(S.doc && S.seal && S.seal.url && !S.seal.used && S.stamps.some(function (s) { return s.kind === 'seal'; }) && !S.stamps.some(function (s) { return s.sid === S.seal.id; })); }
  function seals() { return S.stamps.filter(function (s) { return s.kind === 'seal'; }); }
  $('useNo').onclick = function () { S.seal.used = true; hide($('useDlg')); if (!wide.matches) step(2); go(); };
  $('useSwap').onclick = function () { hide($('useDlg')); mark(); var a = seals(), same = a.filter(function (s) { return s.knd === S.seal.kind; }), last = a[a.length - 1], was = {}; (same.length ? same : a.filter(function (s) { return s.sid === last.sid; })).forEach(function (s) { was[s.sid] = 1; s.sid = S.seal.id; s.knd = S.seal.kind; s.custom = false; S.sel = s.id; }); if (S.seam.art && was[S.seam.art.id]) S.seam.art = face(); S.seal.used = true; if (!wide.matches) step(2); sync(); reveal(); toast('已换成这一枚，点「撤销」能换回来'); };
  $('useAdd').onclick = function () {
    hide($('useDlg')); var a = seals(), last = a[a.length - 1], p = S.doc.pages[last.page], w = S.seal.w, h = S.seal.h, at = null;
    if (last.knd === S.seal.kind) S.signs.forEach(function (g) { var q = spotOf(g); if (!at && !a.some(function (s) { return s.page === q.page && Math.abs(s.x + s.w / 2 - q.x - w / 2) < 35 && Math.abs(s.y + s.h / 2 - q.y - h / 2) < 35; })) at = q; });
    if (!at) { var x = last.x + last.w + 3; if (x + w > p.wMm - 2) x = last.x - w - 3; at = { page: last.page, x: clamp(x, 2, Math.max(2, p.wMm - w - 2)), y: clamp(last.y + last.h / 2 - h / 2, 2, Math.max(2, p.hMm - h - 2)) }; }
    mark(); addSeal(at); S.side = ''; whos(); if (!wide.matches) step(2); paintAll(); reveal(); toast('加盖好了，拖动可以挪');
  };
  function whos() {
    var b = $('whos'), L = []; b.textContent = ''; b.hidden = !S.signs.length || !S.seal; if (b.hidden) return; b.appendChild(el('span', '', '盖在'));
    S.signs.forEach(function (s) { if (s.each) L.push({ t: '每页落款处（' + s.each.length + ' 处）', k: s.who + '*', s: s, all: true }, { t: '只盖这一页', k: s.who, s: s }); else L.push({ t: s.who, k: s.who, s: s }); }); L.push({ t: '右下角', k: '右下角', s: null });
    if (S.signs.filter(function (s) { return s.each; }).length > 1) L.forEach(function (q) { if (q.s && q.s.each) q.t = q.all ? '每页' + q.s.who + '（' + q.s.each.length + ' 处）' : '这一页' + q.s.who; });
    L.forEach(function (q) { var e = el('button', S.side === q.k ? 'on' : '', q.t); e.type = 'button'; e.onclick = function () { putAt(q); }; b.appendChild(e); });
  }
  /* 换地方：选中的那一枚挪过去。从「每页」换成单处，其余几枚收掉 */
  function putAt(q) {
    var i = seen(), s = cur(); if (!s || s.kind !== 'seal') s = seals().pop(); mark(); var sid = q.all || !s ? S.seal.id : s.sid; S.stamps = S.stamps.filter(function (x) { return x.sid !== sid || (x === s ? !q.all : !x.grp); });
    if (q.all) eachPage(q.s); else { var at = spotOf(q.s && q.s.each ? q.s.each.filter(function (e) { return e.page === i; })[0] || q.s : q.s); if (s) { s.grp = false; s.page = at.page; s.x = at.x + (S.seal.w - s.w) / 2; s.y = at.y + (S.seal.h - s.h) / 2; S.sel = s.id; } else addSeal(at); }
    S.side = q.k; if (q.s) ls('seal_side', q.s.who); whos(); paintAll(); reveal();
  }
  function cur() { return S.stamps.filter(function (s) { return s.id === S.sel; })[0] || null; }
  function seen() { var best = 0, bi = 0; P.forEach(function (p, i) { var r = p.el.getBoundingClientRect(), v = Math.min(r.bottom, innerHeight - 90) - Math.max(r.top, 90); if (v > best) { best = v; bi = i; } }); return bi; }
  function reveal() { var s = cur(); if (!s || !P[s.page]) return; var r = P[s.page].el.getBoundingClientRect(), y = r.top + (s.y + s.h / 2) / S.doc.pages[s.page].hMm * r.height, lo = wide.matches ? 240 : 150, hi = innerHeight - (wide.matches ? 150 : 270); if (y < lo || y > hi) window.scrollBy({ top: y - (lo + hi) / 2, behavior: calm ? 'auto' : 'smooth' }); }

  /* 撤销重做 */
  function snap() { return { st: S.stamps.map(function (s) { return Object.assign({}, s); }), seam: Object.assign({}, S.seam), side: S.side }; }
  function mark() { S.undo.push(snap()); if (S.undo.length > 60) S.undo.shift(); S.redo = []; hist(); }
  function hist() { $('undoBtn').disabled = !S.undo.length; $('redoBtn').disabled = !S.redo.length; }
  function back(a, b) { if (!a.length) return; b.push(snap()); var q = a.pop(); S.stamps = q.st; S.seam = q.seam; S.side = q.side; if (!cur()) S.sel = 0; hist(); sync(); seamPaint(); whos(); }
  $('undoBtn').onclick = function () { back(S.undo, S.redo); }; $('redoBtn').onclick = function () { back(S.redo, S.undo); };
  /* 章改过了：已经盖下去的跟着换，章心不动 */
  function sync() { if (S.seal) S.stamps.forEach(function (s) { if (s.sid !== S.seal.id) return; var cx = s.x + s.w / 2, cy = s.y + s.h / 2; if (!s.custom) s.w = S.seal.w; s.h = s.w * S.seal.h / S.seal.w; s.x = cx - s.w / 2; s.y = cy - s.h / 2; s.url = S.seal.url; }); if (S.seal && S.seam.art && S.seam.art.id === S.seal.id) S.seam.art = face(); if (S.doc) paintAll(); }
  /* 骑缝章认准打开时那一枚：后来又选了法人章，骑缝的不跟着变 */
  function seamNow() { var a = S.seam.art || S.seal; return a && S.seam.on ? Object.assign({}, S.seam, { url: a.url, w: a.w, h: a.h, alpha: 1 }) : null; }
  function face() { return { id: S.seal.id, url: S.seal.url, w: S.seal.w, h: S.seal.h }; }

  /* 把章画到页上 */
  function pos(e, s) { var p = S.doc.pages[s.page]; e.style.left = s.x / p.wMm * 100 + '%'; e.style.top = s.y / p.hMm * 100 + '%'; e.style.width = s.w / p.wMm * 100 + '%'; e.style.height = s.h / p.hMm * 100 + '%'; e.style.transform = s.rot ? 'rotate(' + s.rot + 'deg)' : ''; }
  /* 手柄要落在页里：章靠着边时，换到够得着的那个角 */
  function grips(s, pg) { var p = S.doc.pages[s.page], W = pg.clientWidth, H = pg.clientHeight, k = W / p.wMm, cx = (s.x + s.w / 2) * k, cy = (s.y + s.h / 2) * k, w = s.w * k / 2, h = s.h * k / 2, t = (s.rot || 0) * Math.PI / 180, c = Math.cos(t), n = Math.sin(t);
    var near = S.stamps.filter(function (q) { return q.page === s.page && q.id !== s.id; }), inside = [], pick = function (a) { a = a.map(function (q) { return [q[0], cx + q[1] * c - q[2] * n, cy + q[1] * n + q[2] * c]; }); inside = a.filter(function (q) { return q[1] > 11 && q[2] > 11 && q[1] < W - 11 && q[2] < H - 11; }); return (inside.filter(function (q) { return !near.some(function (o) { return Math.abs(q[1] - (o.x + o.w / 2) * k) < o.w * k / 2 + 6 && Math.abs(q[2] - (o.y + o.h / 2) * k) < o.h * k / 2 + 6; }); })[0] || inside[0] || a[0])[0]; };
    return [pick([['', 0, -h - 23], ['d', 0, h + 23], ['l', -w - 23, 0], ['r', w + 23, 0]]), pick(s.kind === 'text' ? [['e', w + 15, 0], ['w', -w - 15, 0]] : [['', w + 2, h + 2], ['bl', -w - 2, h + 2], ['tr', w + 2, -h - 2], ['tl', -w - 2, -h - 2]])]; }
  function paintAll() { if (!S.doc) return; var parts = D.seamParts(S.doc, seamNow()); P.forEach(function (pg, i) { pg.el.querySelectorAll('.st,.clip,.sbx').forEach(function (e) { e.remove(); }); var p = S.doc.pages[i];
      parts.filter(function (q) { return q.page === i; }).forEach(function (q) { var e = el('div', 'clip'), im = new Image(), k = q.clip; pos(e, { page: i, x: k.x, y: k.y, w: k.w, h: k.h }); im.src = q.src; im.alt = ''; im.style.cssText = 'left:' + (q.x - k.x) / k.w * 100 + '%;top:0;width:' + q.w / k.w * 100 + '%;height:100%'; e.appendChild(im); pg.el.appendChild(e); });
      S.stamps.forEach(function (s) { if (s.page !== i) return; var e = el('div', 'st' + (s.kind === 'text' ? ' text' : '')), im = new Image(); e.dataset.id = s.id; pos(e, s); im.alt = s.kind === 'text' ? s.text : '印章'; im.draggable = false; im.style.opacity = s.alpha; im.src = s.url; if (s.grain) D.ink({ src: s.url, grain: s.grain }).then(function (u) { im.src = u; }); e.appendChild(im); pg.el.appendChild(e);
        if (s.id === S.sel) { var b = el('div', 'sbx'), g = grips(s, pg.el); pos(b, s); b.appendChild(el('i', 'ro ' + g[0])); b.appendChild(el('i', 'sz ' + g[1])); pg.el.appendChild(b); } }); }); selPaint(); go(); }

  $('pages').addEventListener('pointerdown', function (e) {
    if (e.button) return; var h = e.target.closest('.sbx i'), st = e.target.closest('.st'), cl = e.target.closest('.clip'); if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    if (cl) { e.preventDefault(); return seamDrag(e, +cl.parentNode.dataset.i); } if (!h && !st) { if (S.sel) { S.sel = 0; paintAll(); } return; } e.preventDefault();
    if (st && +st.dataset.id !== S.sel) { S.sel = +st.dataset.id; paintAll(); } var s = cur(); if (!s) return;
    var pg = P[s.page].el, p = S.doc.pages[s.page], n = pg.querySelector('.st[data-id="' + s.id + '"]'), b = pg.querySelector('.sbx'), o = Object.assign({}, s), k = p.wMm / pg.clientWidth, x0 = e.clientX, y0 = e.clientY, sy = scrollY, sl = $('pages').scrollLeft, moved = false, last = e, roll = 0, mode = !h ? 'mv' : h.className.slice(0, 2);
    var ctr = function () { var r = pg.getBoundingClientRect(); return [r.left + (o.x + o.w / 2) / k, r.top + (o.y + o.h / 2) / k]; }, put = function () { pos(n, s); pos(b, s); };
    var act = function () { var ev = last; if (mode === 'mv') { s.x = o.x + (ev.clientX - x0 + $('pages').scrollLeft - sl) * k; s.y = o.y + (ev.clientY - y0 + scrollY - sy) * k; } else { var c = ctr(); if (mode === 'sz') { var f = Math.hypot(ev.clientX - c[0], ev.clientY - c[1]) / Math.max(8, Math.hypot(x0 - c[0], y0 - c[1])); s.w = clamp(o.w * f, 5, 150); s.h = s.w * o.h / o.w; s.x = o.x + (o.w - s.w) / 2; s.y = o.y + (o.h - s.h) / 2; s.custom = true; } else { var a = (Math.atan2(ev.clientY - c[1], ev.clientX - c[0]) - Math.atan2(y0 - c[1], x0 - c[0])) * 180 / Math.PI + o.rot; a = ((a + 540) % 360) - 180; var q = Math.round(a / 15) * 15; s.rot = Math.abs(a - q) < 3 ? q : Math.round(a); } selPaint(true); } put(); };
    var edge = function () { roll = 0; if (mode !== 'mv') return; var v = last.clientY < 110 ? -9 : last.clientY > innerHeight - 100 ? 9 : 0; if (v) { window.scrollBy(0, v); act(); roll = requestAnimationFrame(edge); } };
    drag(e.pointerId, function (ev) { last = ev; if (!moved) { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return; moved = true; s.x = o.x; mark(); $('pages').classList.add('drag'); pg.classList.add('from'); } act(); if (!roll) roll = requestAnimationFrame(edge); }, function () { cancelAnimationFrame(roll); $('pages').classList.remove('drag'); pg.classList.remove('from'); if (!moved) return; if (mode === 'mv') { land(s, pg, k); S.side = ''; whos(); } paintAll(); });
  });
  /* 松手：章心落在哪一页，就归哪一页 */
  function land(s, pg, k) { var r = pg.getBoundingClientRect(), cx = r.left + (s.x + s.w / 2) / k, cy = r.top + (s.y + s.h / 2) / k, best = 1e9, bi = s.page; P.forEach(function (p, i) { var q = p.el.getBoundingClientRect(), d = cy < q.top ? q.top - cy : cy > q.bottom ? cy - q.bottom : 0; if (d < best) { best = d; bi = i; } }); var q = P[bi].el.getBoundingClientRect(), d = S.doc.pages[bi], kk = d.wMm / q.width; s.page = bi; s.x = clamp((cx - q.left) * kk, 0, d.wMm) - s.w / 2; s.y = clamp((cy - q.top) * kk, 0, d.hMm) - s.h / 2; }
  function seamDrag(e, i) { var h = P[i].el.clientHeight, y0 = e.clientY, a0 = S.seam.at, m = false; drag(e.pointerId, function (ev) { if (!m) { mark(); m = true; } S.seam.at = clamp(a0 + (ev.clientY - y0) / h, .05, .95); seamPaint(); paintAll(); }, noop); }

  /* 选中一枚以后的小工具条 */
  function selPaint(live) { var s = S.doc && (wide.matches || S.step > 1) ? cur() : null, b = $('selbar'); b.hidden = !s; document.body.classList.toggle('has-sel', !!s); if (!s) return; $('selW').value = Math.round(s.w * 10) / 10; $('selRot').value = clamp(s.rot, -45, 45); if (live === true) return; $('selAlpha').value = Math.round(s.alpha * 100); $('selGrain').value = Math.round(s.grain * 100); $('selText').hidden = s.kind !== 'text'; $('grainLab').hidden = s.kind === 'text'; $('selAll').hidden = S.doc.pages.length < 2; if (s.kind === 'text' && document.activeElement !== $('selText')) $('selText').value = s.text; document.body.style.setProperty('--sb', b.offsetHeight + 'px'); }
  function setW(w) { var s = cur(); if (!s || !(w > 0)) return; w = clamp(w, 5, 150); mark(); var cx = s.x + s.w / 2, cy = s.y + s.h / 2, a = s.h / s.w; s.w = w; s.h = w * a; s.x = cx - s.w / 2; s.y = cy - s.h / 2; s.custom = true; paintAll(); }
  $('selW').onchange = function () { setW(+this.value); }; document.querySelectorAll('[data-nud]').forEach(function (b) { b.onclick = function () { var s = cur(); if (s) setW(Math.round(s.w) + +b.dataset.nud); }; });
  [['selRot', function (s, v) { s.rot = v; }], ['selAlpha', function (s, v) { s.alpha = v / 100; }], ['selGrain', function (s, v) { s.grain = v / 100; }]].forEach(function (k) { var held = false; $(k[0]).oninput = function () { var s = cur(); if (!s) return; if (!held) { mark(); held = true; } k[1](s, +this.value); if (k[0] === 'selGrain') return; var n = P[s.page].el; pos(n.querySelector('.st[data-id="' + s.id + '"]'), s); pos(n.querySelector('.sbx'), s); n.querySelector('.st[data-id="' + s.id + '"] img').style.opacity = s.alpha; }; $(k[0]).onchange = function () { held = false; paintAll(); }; });
  $('selText').onchange = function () { var s = cur(), t = this.value.trim(); if (!s || !t) return; mark(); var a = D.textArt(t, 4.2), k = s.h / a.h; s.text = t; s.url = a.url; s.w = a.w * k; paintAll(); };
  function copy() { var s = cur(); if (!s) return; mark(); var p = S.doc.pages[s.page], n = Object.assign({}, s, { id: ++uid, x: clamp(s.x + 8, 0, p.wMm - s.w), y: clamp(s.y + 8, 0, p.hMm - s.h) }); S.stamps.push(n); S.sel = n.id; paintAll(); }
  function del() { if (!cur()) return; mark(); S.stamps = S.stamps.filter(function (s) { return s.id !== S.sel; }); S.sel = 0; S.side = ''; whos(); paintAll(); }
  $('selCopy').onclick = copy; $('selDel').onclick = del;
  $('selAll').onclick = function () { var s = cur(), n = 0; if (!s) return; mark(); S.stamps = S.stamps.filter(function (x) { return x === s || !x.grp || x.sid !== s.sid; }); s.grp = true; S.side = ''; whos(); S.doc.pages.forEach(function (p, i) { if (i === s.page || S.stamps.some(function (q) { return q.page === i && q.url === s.url && Math.abs(q.x - s.x) < 1 && Math.abs(q.y - s.y) < 1; })) return; S.stamps.push(Object.assign({}, s, { id: ++uid, page: i, x: clamp(s.x, 0, Math.max(0, p.wMm - s.w)), y: clamp(s.y, 0, Math.max(0, p.hMm - s.h)) })); n++; }); paintAll(); toast(n ? '每一页都盖上了，位置一样' : '每一页都已经有了'); };

  $('addSealBtn').onclick = function () { if (!S.seal) return toast('先选印章照片'); var used = S.stamps.filter(function (s) { return s.kind === 'seal'; }), i = seen(), p = S.doc.pages[i], n = used.length; mark(); addSeal({ page: i, x: clamp(p.wMm / 2 - S.seal.w / 2 + n % 4 * 9, 0, p.wMm - S.seal.w), y: clamp(p.hMm * .45 - S.seal.h / 2 + n % 4 * 9, 0, p.hMm - S.seal.h) }); paintAll(); reveal(); };
  function addText(t) { var a = D.textArt(t, 4.2), s = S.stamps.filter(function (q) { return q.kind === 'seal'; }).pop(), i = s ? s.page : seen(), p = S.doc.pages[i], n = S.stamps.filter(function (q) { return q.kind === 'text'; }).length, x = s ? s.x + s.w / 2 - a.w / 2 : p.wMm / 2 - a.w / 2, y = (s ? s.y + s.h + 2 : p.hMm / 2) + n % 5 * 7; mark(); var o = { id: ++uid, kind: 'text', text: t, page: i, x: clamp(x, 2, p.wMm - a.w - 2), y: clamp(y, 2, p.hMm - a.h - 2), w: a.w, h: a.h, rot: 0, alpha: 1, grain: 0, url: a.url }; S.stamps.push(o); S.sel = o.id; paintAll(); reveal(); }
  $('dateBtn').onclick = function () { var d = new Date(); addText(d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日'); };
  $('textBtn').onclick = function () { ask('写什么字', { hint: '例如：同意 / 经办人姓名' }).then(function (t) { if (t) addText(t); }); };
  $('clearBtn').onclick = function () { if (!S.stamps.length && !S.seam.on) return; mark(); S.stamps = []; S.seam.on = false; S.sel = 0; S.side = ''; seamPaint(); whos(); paintAll(); toast('清空了，点「撤销」能找回来'); };

  /* 骑缝章 */
  function seamPaint() { var o = S.seam; $('seamBox').hidden = !o.on; $('seamBtn').classList.toggle('on', o.on); $('seamBtn').setAttribute('aria-expanded', o.on); $('seamSide').value = o.side; $('seamPad').value = o.pad; $('seamAt').value = Math.round(o.at * 100); if (document.activeElement !== $('seamPages')) $('seamPages').value = o.pages; }
  $('seamBtn').onclick = function () { if (!S.seal) return toast('先选印章照片'); if (S.doc.pages.length < 2) return toast('只有一页，用不上骑缝章'); mark(); S.seam.on = !S.seam.on; if (S.seam.on) S.seam.art = face(); seamPaint(); paintAll(); if (S.seam.on) toast(S.doc.kind === 'docx' ? '骑缝章盖好了。请下载 PDF，Word 里分页可能不一样' : '骑缝章盖好了，上下拖动可以挪'); };
  $('seamOff').onclick = function () { mark(); S.seam.on = false; seamPaint(); paintAll(); };
  [['seamSide', 'side', String], ['seamPad', 'pad', Number], ['seamPages', 'pages', String]].forEach(function (k) { $(k[0]).onchange = function () { mark(); S.seam[k[1]] = k[2](this.value); paintAll(); if (k[1] === 'pages' && D.range(S.seam.pages, S.doc.pages.length).length < 2) toast('骑缝章至少要两页', true); }; });
  var sh = false; $('seamAt').oninput = function () { if (!sh) { mark(); sh = true; } S.seam.at = this.value / 100; paintAll(); }; $('seamAt').onchange = function () { sh = false; };

  /* ───────── 三、下载 ───────── */
  var WHAT = { pdf: 'PDF', docx: 'Word', img: '图片', scan: '扫描版 PDF' };
  async function make(kind) {
    if (S.busy || !S.doc) return; if (!S.stamps.length && !S.seam.on) return toast('还没盖章。点「再盖一个」', true); if (kind === 'docx' && S.seam.on) toast('骑缝章建议用 PDF，Word 里分页可能不一样');
    var d = S.doc, st = S.stamps.map(function (s) { return Object.assign({}, s); }), sm = seamNow(), base = d.name.replace(/\.[^.]+$/, '') || '文件', say = function (f) { busy('正在生成', Math.min(.99, f)); if ($('outDlg').open) $('outTitle').textContent = '正在生成' + WHAT[kind] + ' ' + Math.round(f * 100) + '%'; }; $('outPick').hidden = true; $('outDone').hidden = true; say(.01); await rest(20);
    try {
      var b, name, pic = null, shots = null; if (kind === 'pdf') { b = await D.toPdf(d, st, sm, say); name = base + '_已盖章.pdf'; } else if (kind === 'scan') { b = await D.toScan(d, st, sm, say); name = base + '_已盖章_扫描版.pdf'; } else if (kind === 'docx') { b = await D.toDocx(d, st, sm); name = base + '_已盖章.docx'; } else { var r = await D.toImages(d, st, sm, say); b = r.blob; name = base + '_已盖章.' + r.ext; shots = r.shots; if (shots.length === 1) pic = r.blob; }
      if (!pic) { var first = st.length ? Math.min.apply(null, st.map(function (s) { return s.page; })) : 0, c = await D.shot(d, first, st, sm, 900, kind === 'scan'); pic = await D.toBlob(c, 'image/jpeg', .9); c.width = 1; } busy(); S.step = 3; done(b, name, pic, kind, shots); go();
    } catch (e) { busy(); hide($('outDlg')); oops(e); }
  }
  /* 微信里长按存图，只认写在页面里的图，不认临时地址 */
  function inline(b) { return new Promise(function (ok, no) { var r = new FileReader(); r.onload = function () { ok(r.result); }; r.onerror = no; r.readAsDataURL(b); }); }
  function done(b, name, pic, kind, shots) {
    if (S.out) S.out.urls.forEach(function (x) { URL.revokeObjectURL(x); }); var u = URL.createObjectURL(b), many = (WX || TOUCH) && shots && shots.length > 1 ? shots : null, box = $('outPics'), out = S.out = { blob: b, name: name, url: u, urls: [u] };
    box.textContent = ''; box.scrollTop = 0; box.className = many ? 'many' : ''; (many || [pic]).forEach(function (q, i) { var im = new Image(); im.alt = '盖好章的样子' + (many ? '，第 ' + (i + 1) + ' 页' : ''); if (WX) inline(q).then(function (d) { im.src = d; }, noop); else { im.src = URL.createObjectURL(q); out.urls.push(im.src); } box.appendChild(im); });
    $('outTitle').textContent = WX || many ? '做好了' : '下好了'; $('outName').textContent = many ? name.replace(/\.zip$/, '') + '，一共 ' + many.length + ' 张' : name; var a = $('outAgain'); a.href = u; a.download = name; a.textContent = many ? '打包下载' : '再下一次'; a.hidden = WX; $('outOther').hidden = $('outNext').hidden = !kind; $('outPick').hidden = true; $('outDone').hidden = false;
    var fs = null; try { fs = many ? many.map(function (q, i) { return new File([q], '第' + (i + 1) + '页.' + (/png/.test(q.type) ? 'png' : 'jpg'), { type: q.type }); }) : [new File([b], name, { type: b.type || 'application/octet-stream' })]; } catch (_) {} var can = !!(fs && navigator.canShare && navigator.canShare({ files: fs })); $('outShare').hidden = !can; $('outShare').classList.toggle('pri', can && !!(many || WX)); a.classList.toggle('pri', !(can && many)); $('outShare').textContent = TOUCH ? '发送或存到手机' : '发给别人'; $('outShare').onclick = function () { navigator.share({ files: fs }).catch(noop); };
    var h = many ? (can ? '点「发送或存到手机」，' + many.length + ' 张一次存完。长按单张也能存。' : '往下划，一张一张长按，选「保存图片」。') : pic === b ? (WX ? '长按上面的图，选「保存图片」。' : TOUCH ? '没看到下载？长按上面的图，也能存。' : '') : WX ? '微信里下不了这种文件。点右上角 ⋯，选「在浏览器打开」，再做一次。只要图片的话，点「换个格式」。' : kind === 'docx' && S.doc && S.doc.pages.length > 1 ? '用 Word、WPS 打开是准的。苹果手机里直接预览，章会跑位，发给别人用 PDF 更稳。' : ''; $('outHint').hidden = !h; $('outHint').textContent = h;
    show($('outDlg')); if (!WX && !many) a.click();
  }
  document.querySelectorAll('[data-out]').forEach(function (b) { b.onclick = function () { make(b.dataset.out); }; });
  function choose() { if (!S.doc || !S.seal) return toast(S.seal ? '先选要盖章的文件' : '先选印章照片'); $('outTitle').textContent = '下载成哪一种'; $('optDocx').hidden = S.doc.kind !== 'docx'; $('outPick').hidden = false; $('outDone').hidden = true; show($('outDlg')); }
  $('moreBtn').onclick = $('outOther').onclick = function () { if (!S.busy) choose(); }; $('outClose').onclick = function () { hide($('outDlg')); }; $('outDlg').addEventListener('close', function () { if (S.step === 3) { S.step = 2; } $('app').dataset.step = S.step === 1 ? 1 : 2; go(); });
  $('outNext').onclick = function () { hide($('outDlg')); step(2); $('docFile').click(); };
  document.querySelectorAll('.steps button').forEach(function (b) { b.onclick = function () { var n = +b.dataset.step; if (n < 3) { step(n); if (wide.matches) window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' }); } else if (!S.busy) choose(); }; });

  /* ───────── 拖进来、粘贴、键盘、明暗 ───────── */
  function route(fs, onSide) { fs = Array.prototype.slice.call(fs); if (!fs.length) return; var pic = !isPdf(fs[0]) && !isWord(fs[0]); if (onSide && !isWord(fs[0]) || pic && !S.seal) takeSeal(fs[0]); else takeDoc(fs); }
  var dn = 0; addEventListener('dragenter', function (e) { if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types, 'Files') >= 0) { dn++; $('dragMask').hidden = false; } }); addEventListener('dragleave', function () { dn = Math.max(0, dn - 1); if (!dn) $('dragMask').hidden = true; }); addEventListener('dragover', function (e) { e.preventDefault(); });
  addEventListener('drop', function (e) { e.preventDefault(); dn = 0; $('dragMask').hidden = true; if (e.dataTransfer) route(e.dataTransfer.files, wide.matches && e.clientX < $('paneSeal').getBoundingClientRect().right); });
  addEventListener('paste', function (e) { var fs = e.clipboardData && e.clipboardData.files; if (fs && fs.length) { e.preventDefault(); route(fs); } });
  ['sealDrop', 'docDrop'].forEach(function (id) { $(id).addEventListener('click', function (e) { if (!e.target.closest('button') && !S.busy) $(id === 'sealDrop' ? 'sealFile' : 'docFile').click(); }); });
  addEventListener('keydown', function (e) { if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range' || document.querySelector('dialog[open]')) return; var c = e.ctrlKey || e.metaKey, k = e.key.toLowerCase(), s = cur(); if (c && k === 'z') { e.preventDefault(); e.shiftKey ? back(S.redo, S.undo) : back(S.undo, S.redo); return; } if (c && k === 'y') { e.preventDefault(); back(S.redo, S.undo); return; } if (k === 'escape') { if (S.brush) brush(''); else if (S.sel) { S.sel = 0; paintAll(); } return; } if (!s || c || e.target.type === 'range') return; if (k === 'delete' || k === 'backspace') { e.preventDefault(); del(); return; } var m = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[k]; if (m) { e.preventDefault(); if (!e.repeat) mark(); var q = e.shiftKey ? 5 : .5; s.x += m[0] * q; s.y += m[1] * q; paintAll(); } });
  $('themeBtn').onclick = function () { var r = document.documentElement, t = r.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'; r.setAttribute('data-theme', t); ls('seal_studio_theme', t); };
  if (WX) { $('outPick').insertBefore($('optImg'), $('outPick').firstElementChild); $('optImg').querySelector('span').textContent = '每页一张，长按就能存'; document.querySelectorAll('#outPick .opt:not(#optImg) span').forEach(function (e) { e.textContent = '微信里下不了，要在浏览器打开'; }); }
  $('wxTip').hidden = !WX; wide.addEventListener ? wide.addEventListener('change', function () { fitPages(); selPaint(); go(); }) : 0;
  (window.requestIdleCallback || function (f) { setTimeout(f, 1800); })(function () { if (window.SealSR) SealSR.load().catch(noop); });
  view('empty'); vault(); go();
})();

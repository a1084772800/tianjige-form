/* 印章提取引擎（全部在浏览器本机算，不连任何后台）
 * 找章 → 裁原图 → 放大补清 → 量纸色和墨浓 → 按明暗定边、按颜色认章 → 扶正（斜拍拉回正圆、五角星朝上）→ 照片原样（默认：深浅、毛边、断口都在）或描清楚（重描外圈和五角星、一色）→ 出透明底高清图
 * 前半是纯计算（不碰页面，node 里也能跑），最后一段才用画布。
 */
(function (root) {
  'use strict';
  var PI2 = Math.PI * 2;
  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function sstep(a, b, x) { x = clamp((x - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); }
  function median(a) { if (!a.length) return NaN; var b = Array.prototype.slice.call(a).sort(function (x, y) { return x - y; }); return b[b.length >> 1]; }
  var LN = new Float32Array(256); for (var i0 = 0; i0 < 256; i0++) LN[i0] = Math.log(Math.max(i0, 5));

  /* ───────── 一、量纸色、认颜色 ───────── */

  /* 每个小格附近最亮那三成的平均色当纸色，返回每格三个通道的对数值；取用时双线性插值 */
  function paperField(img, cells) {
    var W = img.width, H = img.height, d = img.data, B = Math.max(4, Math.round(Math.min(W, H) / (cells || 26)));
    var gx = Math.max(1, Math.round(W / B)), gy = Math.max(1, Math.round(H / B)), N = 48, st = 4;
    var hist = new Float32Array(gx * gy * N * st), step = Math.max(1, Math.floor(B / 14));
    for (var y = 0; y < H; y += step) { var cy = Math.min(gy - 1, (y * gy / H) | 0);
      for (var x = 0; x < W; x += step) { var p = (y * W + x) * 4, r = d[p], g = d[p + 1], b = d[p + 2];
        var l = (r * 77 + g * 151 + b * 28) >> 8, k = ((cy * gx + Math.min(gx - 1, (x * gx / W) | 0)) * N + ((l * N) >> 8)) * st;
        hist[k]++; hist[k + 1] += r; hist[k + 2] += g; hist[k + 3] += b; } }
    var out = new Float32Array(gx * gy * 3), acc = new Float32Array(N * st);
    for (var cy2 = 0; cy2 < gy; cy2++) for (var cx = 0; cx < gx; cx++) {
      acc.fill(0);
      for (var j = -2; j <= 2; j++) for (var i = -2; i <= 2; i++) { var xx = cx + i, yy = cy2 + j; if (xx < 0 || yy < 0 || xx >= gx || yy >= gy) continue;
        var o = (yy * gx + xx) * N * st; for (var q = 0; q < N * st; q++) acc[q] += hist[o + q]; }
      var tot = 0; for (q = 0; q < N; q++) tot += acc[q * st];
      var skip = tot * .02, want = tot * .3, n = 0, R = 0, G = 0, Bl = 0;
      for (q = N - 1; q >= 0 && n < want; q--) { var c = acc[q * st]; if (!c) continue; if (skip >= c) { skip -= c; continue; }
        n += c; R += acc[q * st + 1]; G += acc[q * st + 2]; Bl += acc[q * st + 3]; skip = 0; }
      n = Math.max(n, 1); o = (cy2 * gx + cx) * 3; out[o] = R / n; out[o + 1] = G / n; out[o + 2] = Bl / n;
    }
    /* 实心大块的印泥里没有纸：颜色跟最亮那些格子差得远的格子不作数，用附近真纸的颜色补 */
    var cells = []; for (q = 0; q < gx * gy; q++) { R = Math.log(Math.max(6, out[q * 3])); G = Math.log(Math.max(6, out[q * 3 + 1])); Bl = Math.log(Math.max(6, out[q * 3 + 2])); cells.push([R - G, Bl - G, (R + G * 2 + Bl) / 4]); }
    var lit = cells.map(function (v) { return v[2]; }).sort(function (a, b) { return b - a; })[Math.floor(cells.length * .25)], top = cells.filter(function (v) { return v[2] >= lit; }), m0 = median(top.map(function (v) { return v[0]; })), m1 = median(top.map(function (v) { return v[1]; }));
    var ok = cells.map(function (v) { return Math.hypot(v[0] - m0, v[1] - m1) < .26; }), src = out.slice(); if (ok.some(function (v) { return !v; })) for (cy2 = 0; cy2 < gy; cy2++) for (cx = 0; cx < gx; cx++) { if (ok[cy2 * gx + cx]) continue; var ws = 0, acc3 = [0, 0, 0];
      for (yy = 0; yy < gy; yy++) for (xx = 0; xx < gx; xx++) { q = yy * gx + xx; if (!ok[q]) continue; var wq = 1 / Math.pow((xx - cx) * (xx - cx) + (yy - cy2) * (yy - cy2), 1.5); ws += wq; for (var c3 = 0; c3 < 3; c3++) acc3[c3] += wq * src[q * 3 + c3]; } if (ws > 0) for (c3 = 0; c3 < 3; c3++) out[(cy2 * gx + cx) * 3 + c3] = acc3[c3] / ws; }
    var sm = new Float32Array(out.length);
    for (cy2 = 0; cy2 < gy; cy2++) for (cx = 0; cx < gx; cx++) for (var ch = 0; ch < 3; ch++) { var s = 0, w = 0;
      for (j = -1; j <= 1; j++) for (i = -1; i <= 1; i++) { xx = clamp(cx + i, 0, gx - 1); yy = clamp(cy2 + j, 0, gy - 1); var ww = (2 - Math.abs(i)) * (2 - Math.abs(j)); s += ww * out[(yy * gx + xx) * 3 + ch]; w += ww; }
      sm[(cy2 * gx + cx) * 3 + ch] = Math.log(Math.max(8, s / w)); }
    return { gx: gx, gy: gy, v: sm };
  }
  /* 把纸色铺成跟图一样大的三张行缓存：逐行给出三个通道的对数纸色 */
  function paperRow(pf, W, H, y, row) {
    var fy = clamp((y + .5) * pf.gy / H - .5, 0, pf.gy - 1), y0 = fy | 0, y1 = Math.min(pf.gy - 1, y0 + 1), ty = fy - y0, v = pf.v;
    for (var x = 0; x < W; x++) { var fx = clamp((x + .5) * pf.gx / W - .5, 0, pf.gx - 1), x0 = fx | 0, x1 = Math.min(pf.gx - 1, x0 + 1), tx = fx - x0;
      var a = (y0 * pf.gx + x0) * 3, b = (y0 * pf.gx + x1) * 3, c = (y1 * pf.gx + x0) * 3, e = (y1 * pf.gx + x1) * 3, o = x * 3;
      for (var k = 0; k < 3; k++) row[o + k] = (v[a + k] * (1 - tx) + v[b + k] * tx) * (1 - ty) + (v[c + k] * (1 - tx) + v[e + k] * tx) * ty; }
  }
  /* 各种印泥的「颜色方向」：红＝绿蓝吸得多、红吸得少 */
  var CHROMA = { red: [-1, .5, .5], blue: [.6, .1, -.7], purple: [-.45, 1, -.55], dark: [0, 0, 0] };
  function boxBlur(a, W, H, r, times) {
    r = Math.round(r); if (r < 1) return a; var b = new Float32Array(a.length), n = 2 * r + 1;
    for (var t = 0; t < (times || 2); t++) {
      for (var y = 0; y < H; y++) { var o = y * W, s = a[o] * (r + 1); for (var i = 0; i < r; i++) s += a[o + Math.min(W - 1, i)];
        for (var x = 0; x < W; x++) { s += a[o + Math.min(W - 1, x + r)]; b[o + x] = s / n; s -= a[o + Math.max(0, x - r)]; } 
        s = 0; }
      for (x = 0; x < W; x++) { s = a === b ? 0 : 0; s = b[x] * (r + 1); for (i = 0; i < r; i++) s += b[Math.min(H - 1, i) * W + x];
        for (y = 0; y < H; y++) { s += b[Math.min(H - 1, y + r) * W + x]; a[y * W + x] = s / n; s -= b[Math.max(0, y - r) * W + x]; } }
    }
    return a;
  }
  /* 高斯（可分离，小半径用） */
  function gauss(a, W, H, sg) {
    if (sg < .3) return a; var r = Math.ceil(sg * 2.6), k = [], s = 0; for (var i = -r; i <= r; i++) { k.push(Math.exp(-i * i / (2 * sg * sg))); s += k[i + r]; }
    k = k.map(function (v) { return v / s; }); var b = new Float32Array(a.length);
    for (var y = 0; y < H; y++) for (var x = 0, o = y * W; x < W; x++) { var v = 0; for (i = -r; i <= r; i++) v += k[i + r] * a[o + (x + i < 0 ? 0 : x + i >= W ? W - 1 : x + i)]; b[o + x] = v; }
    var c = new Float32Array(a.length);
    for (i = -r; i <= r; i++) { var w = k[i + r]; for (y = 0; y < H; y++) { var so = (y + i < 0 ? 0 : y + i >= H ? H - 1 : y + i) * W; o = y * W; for (x = 0; x < W; x++) c[o + x] += w * b[so + x]; } }
    return c;
  }
  function chromaMap(img, pf, dir) {
    var W = img.width, H = img.height, d = img.data, out = new Float32Array(W * H), row = new Float32Array(W * 3), dark = !dir[0] && !dir[1] && !dir[2];
    if (dark) dir = [.3, .5, .2];
    for (var y = 0; y < H; y++) { paperRow(pf, W, H, y, row);
      for (var x = 0; x < W; x++) { var p = (y * W + x) * 4, o = x * 3; out[y * W + x] = (row[o] - LN[d[p]]) * dir[0] + (row[o + 1] - LN[d[p + 1]]) * dir[1] + (row[o + 2] - LN[d[p + 2]]) * dir[2]; } }
    return out;
  }
  function percentile(a, q, test) {
    var n = 0, lo = Infinity, hi = -Infinity, st = Math.max(1, (a.length / 60000) | 0), v = [];
    for (var i = 0; i < a.length; i += st) if (!test || test(i)) v.push(a[i]);
    if (!v.length) return NaN; v = Float32Array.from(v).sort(); return v[Math.min(v.length - 1, (q * v.length) | 0)];
  }

  /* ───────── 二、在整张图里找章 ───────── */
  function label(mask, W, H) {
    var lab = new Int32Array(W * H), st = new Int32Array(W * H), list = [];
    for (var i = 0; i < mask.length; i++) { if (!mask[i] || lab[i]) continue;
      var id = list.length + 1, n = 0, sp = 0, x0 = W, y0 = H, x1 = 0, y1 = 0; st[sp++] = i; lab[i] = id;
      while (sp) { var p = st[--sp], x = p % W, y = (p / W) | 0; n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        for (var j = -1; j <= 1; j++) for (var k = -1; k <= 1; k++) { var xx = x + k, yy = y + j; if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue; var q = yy * W + xx; if (mask[q] && !lab[q]) { lab[q] = id; st[sp++] = q; } } }
      list.push({ id: id, n: n, x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }); }
    return { lab: lab, list: list };
  }
  function dilate(m, W, H, r) { var a = new Uint8Array(m.length), b = new Uint8Array(m.length);
    for (var y = 0; y < H; y++) { var o = y * W, last = -1e9; for (var x = 0; x < W; x++) { if (m[o + x]) last = x; if (x - last <= r) a[o + x] = 1; } last = 1e9; for (x = W - 1; x >= 0; x--) { if (m[o + x]) last = x; if (last - x <= r) a[o + x] = 1; } }
    for (x = 0; x < W; x++) { last = -1e9; for (y = 0; y < H; y++) { if (a[y * W + x]) last = y; if (y - last <= r) b[y * W + x] = 1; } last = 1e9; for (y = H - 1; y >= 0; y--) { if (a[y * W + x]) last = y; if (last - y <= r) b[y * W + x] = 1; } }
    return b; }
  /* img 建议最长边 ≤1000。返回按像不像章排好的候选（坐标是 img 里的） */
  function find(img, mode, pick) {
    var W = img.width, H = img.height, L = Math.max(W, H), pf = paperField(img, 22), best = null, modes = mode && mode !== 'auto' ? [mode] : ['red', 'blue', 'purple'];
    var res = [], hue = mode && mode !== 'auto' ? null : ['red', 'blue', 'purple'].map(function (k) { var v = CHROMA[k], n = Math.hypot(v[0], v[1], v[2]); return [k, chromaMap(img, pf, [v[0] / n, v[1] / n, v[2] / n])]; });
    modes.forEach(function (m) {
      var dir = m === 'pick' ? pick : CHROMA[m], c = gauss(chromaMap(img, pf, dir), W, H, Math.max(.6, L / 1200)), dark = m === 'dark';
      var hi = percentile(c, 1 - Math.max(260, L * .35) / c.length), th = dark ? .35 : Math.max(.1, Math.min(.2, hi * .3)); if (!(hi > (dark ? .4 : .14))) return;
      var mask = new Uint8Array(W * H), n = 0; for (var i = 0; i < mask.length; i++) if (c[i] > th) { mask[i] = 1; n++; }
      if (n < 30) return;
      var r = Math.max(2, Math.round(L * .011)), big = dilate(mask, W, H, r), cc = label(big, W, H), cnt = new Int32Array(cc.list.length + 1), sum = new Float32Array(cc.list.length + 1);
      for (i = 0; i < mask.length; i++) if (mask[i]) { cnt[cc.lab[i]]++; sum[cc.lab[i]] += c[i]; }
      cc.list.forEach(function (b) {
        var w = b.w - 2 * r, h = b.h - 2 * r, a = Math.min(w, h), k = Math.max(w, h); if (a < Math.max(9, L * .018) || k < Math.max(16, L * .03)) return;
        var fill = cnt[b.id] / (w * h), asp = a / k; if (fill < .035) return;
        if (hue) { var hs = hue.map(function () { return 0; }); for (var hy = b.y; hy < b.y + b.h; hy++) for (var hx = b.x; hx < b.x + b.w; hx++) { var hi2 = hy * W + hx; if (mask[hi2] && cc.lab[hi2] === b.id) for (var hk = 0; hk < 3; hk++) hs[hk] += hue[hk][1][hi2]; } if (hue[hs.indexOf(Math.max.apply(null, hs))][0] !== m) return; }
        var x0 = W, y0 = H, x1 = 0, y1 = 0; for (var y = b.y; y < b.y + b.h; y++) for (var x = b.x; x < b.x + b.w; x++) if (mask[y * W + x] && cc.lab[y * W + x] === b.id) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        /* 四个角空、边上有墨＝圆章；太扁（红头大字、下划线）往后排 */
        var cor = 0, q = Math.max(1, (a * .1) | 0), bw = x1 - x0 + 1, bh = y1 - y0 + 1;
        [[x0, y0], [x1 - q, y0], [x0, y1 - q], [x1 - q, y1 - q]].forEach(function (pt) { var s = 0; for (var yy = 0; yy <= q; yy++) for (var xx = 0; xx <= q; xx++) s += mask[clamp(pt[1] + yy, 0, H - 1) * W + clamp(pt[0] + xx, 0, W - 1)] && 1 || 0; if (s < (q + 1) * (q + 1) * .06) cor++; });
        var sc = Math.sqrt(bw * bh) / L * (asp > .55 ? 1 : asp * asp * 1.6) * (cor >= 3 ? 1.35 : 1) * Math.min(1.2, .55 + sum[b.id] / cnt[b.id] * 1.6) * (fill > .75 ? .5 : 1) * (dark ? .8 : 1);
        res.push({ x: x0, y: y0, w: bw, h: bh, color: m, score: sc, round: cor >= 3 && asp > .6 });
      });
    });
    res.sort(function (a, b) { return b.score - a.score; });
    var keep = []; res.forEach(function (c) { if (keep.length < 6 && (!keep.length || c.score > keep[0].score * .22) && !keep.some(function (k) { var ix = Math.min(k.x + k.w, c.x + c.w) - Math.max(k.x, c.x), iy = Math.min(k.y + k.h, c.y + c.h) - Math.max(k.y, c.y); return ix > 0 && iy > 0 && ix * iy > .45 * Math.min(k.w * k.h, c.w * c.h); })) keep.push(c); });
    if (!keep.length && (!mode || mode === 'auto')) { var dk = find(img, 'dark'); if (dk.length) return dk; }
    return keep;
  }

  /* ───────── 三、量墨、认形 ───────── */
  function sampler(a, W, H) { return function (x, y) { if (x < 0) x = 0; else if (x > W - 1.001) x = W - 1.001; if (y < 0) y = 0; else if (y > H - 1.001) y = H - 1.001; var x0 = x | 0, y0 = y | 0, tx = x - x0, ty = y - y0, o = y0 * W + x0; return (a[o] * (1 - tx) + a[o + 1] * tx) * (1 - ty) + (a[o + W] * (1 - tx) + a[o + W + 1] * tx) * ty; }; }
  function maxmin(a, W, H, r, isMax) { /* 方窗最大 / 最小 */
    var b = new Float32Array(a.length), c = new Float32Array(a.length), q = new Int32Array(Math.max(W, H) + 1), sg = isMax ? 1 : -1;
    function pass(src, dst, n, m, stp, ln) { for (var l = 0; l < m; l++) { var o = l * ln, h = 0, t = 0; for (var i = 0; i < n + r; i++) { if (i < n) { var v = sg * src[o + i * stp]; while (t > h && sg * src[o + q[t - 1] * stp] <= v) t--; q[t++] = i; } var j = i - r; if (j >= 0) { while (q[h] < j - r) h++; dst[o + j * stp] = src[o + q[h] * stp]; } } } }
    pass(a, b, W, H, 1, W); pass(b, c, H, W, W, 1); return c; }

  /* 椭圆拟合：Ax²+Bxy+Cy²+Dx+Ey=1 */
  function fitConic(pts) {
    var n = pts.length; if (n < 24) return null; var mx = 0, my = 0, sw = 0; pts.forEach(function (p) { mx += p[0] * p[2]; my += p[1] * p[2]; sw += p[2]; }); mx /= sw; my /= sw;
    var sc = 0; pts.forEach(function (p) { sc += p[2] * Math.hypot(p[0] - mx, p[1] - my); }); sc /= sw; var M = [], i, j;
    for (i = 0; i < 5; i++) M.push([0, 0, 0, 0, 0, 0]);
    pts.forEach(function (p) { var x = (p[0] - mx) / sc, y = (p[1] - my) / sc, v = [x * x, x * y, y * y, x, y]; for (i = 0; i < 5; i++) { for (j = 0; j < 5; j++) M[i][j] += p[2] * v[i] * v[j]; M[i][5] += p[2] * v[i]; } });
    for (i = 0; i < 5; i++) { var pv = i; for (j = i + 1; j < 5; j++) if (Math.abs(M[j][i]) > Math.abs(M[pv][i])) pv = j; if (Math.abs(M[pv][i]) < 1e-9) return null; var t = M[i]; M[i] = M[pv]; M[pv] = t;
      for (j = 0; j < 5; j++) if (j !== i) { var f = M[j][i] / M[i][i]; for (var k = i; k < 6; k++) M[j][k] -= f * M[i][k]; } }
    var s = M.map(function (r, i) { return r[5] / r[i]; }), A = s[0], B = s[1], C = s[2], D = s[3], E = s[4], det = 4 * A * C - B * B; if (det <= 1e-9) return null;
    var cx = (B * E - 2 * C * D) / det, cy = (B * D - 2 * A * E) / det, k0 = 1 + A * cx * cx + B * cx * cy + C * cy * cy; if (k0 <= 0) return null; A /= k0; B /= k0; C /= k0;
    var tr = (A + C) / 2, df = Math.hypot((A - C) / 2, B / 2), l1 = tr - df, l2 = tr + df; if (l1 <= 0) return null;
    return { cx: cx * sc + mx, cy: cy * sc + my, a: sc / Math.sqrt(l1), b: sc / Math.sqrt(l2), th: .5 * Math.atan2(-B, C - A) };
  }
  /* 把椭圆压成单位圆的对称矩阵（不带多余转动） */
  function toUnit(e) { var c = Math.cos(e.th), s = Math.sin(e.th), p = 1 / e.a, q = 1 / e.b; return [p * c * c + q * s * s, (p - q) * c * s, (p - q) * c * s, p * s * s + q * c * c]; }
  function inv2(m) { var d = m[0] * m[3] - m[1] * m[2]; return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d]; }

  /* ink(x,y)＝0–1 的墨；在 W×H 的格子里认形 */
  function shapeOf(ink, W, H) {
    var bin = new Uint8Array(W * H), x, y, i, x0 = W, y0 = H, x1 = 0, y1 = 0, n = 0;
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) if (ink[y * W + x] > .5) { bin[y * W + x] = 1; }
    var big = label(dilate(bin, W, H, Math.max(1, Math.round(Math.max(W, H) * .012))), W, H), main = big.list.slice().sort(function (a, b) { return b.w * b.h - a.w * a.h; })[0]; if (!main) return { type: 'free' };
    for (y = 0; y < H; y++) for (x = 0; x < W; x++) if (bin[y * W + x]) { if (big.lab[y * W + x] !== main.id) continue; n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    var S = sampler(ink, W, H), g = { type: 'free', box: [x0, y0, x1, y1], n: n }, bw = x1 - x0 + 1, bh = y1 - y0 + 1; if (Math.min(bw, bh) < 14) return g;
    var cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, e = { cx: cx, cy: cy, a: bw / 2, b: bh / 2, th: 0 }, NA = 360, it, best = null;
    for (it = 0; it < 7; it++) { var M = toUnit(e), I = inv2(M), pts = [], tol = it < 2 ? .16 : it < 4 ? .07 : .04;
      for (i = 0; i < NA; i++) { var t = i * PI2 / NA, ux = Math.cos(t), uy = Math.sin(t), hit = -1, sw = 0, sr = 0;
        for (var r = 1 + tol; r > 1 - tol; r -= .006) { var v = S(e.cx + (I[0] * ux + I[1] * uy) * r, e.cy + (I[2] * ux + I[3] * uy) * r); if (v > .5) { if (hit < 0) hit = r; if (hit - r > .05) break; sw += v; sr += v * r; } else if (hit > 0 && hit - r > .012 && sw > 0) { if (it < 3) break; } }
        if (sw > 0) { r = sr / sw; pts.push([e.cx + (I[0] * ux + I[1] * uy) * r, e.cy + (I[2] * ux + I[3] * uy) * r, 1, Math.abs(r - 1)]); } }
      if (pts.length < NA * .35) break; var md = Math.max(.004, median(pts.map(function (p) { return p[3]; }))); pts.forEach(function (p) { var z = p[3] / (md * 4.5); p[2] = z < 1 ? (1 - z * z) * (1 - z * z) : 0; });
      pts = pts.filter(function (p) { return p[2] > 0; }); var f = fitConic(pts); if (!f || f.a > Math.max(W, H) * 1.2 || f.b < Math.min(bw, bh) * .25) break; e = f; best = e; }
    if (best) { M = toUnit(best); I = inv2(M); var cov = 0; for (i = 0; i < NA; i++) { t = i * PI2 / NA; ux = Math.cos(t); uy = Math.sin(t); var ok = 0; for (r = .972; r <= 1.028; r += .007) if (S(best.cx + (I[0] * ux + I[1] * uy) * r, best.cy + (I[2] * ux + I[3] * uy) * r) > .5) { ok = 1; break; } cov += ok; } g.cov = cov / NA; g.ratio = best.b / best.a;
      if (g.cov > .66 && g.ratio > .55) { g.type = g.ratio > .8 ? 'round' : 'oval'; g.e = best; } }
    if (g.type === 'free') { /* 方章：转到横竖投影最齐的角度 */
      var fill = n / (bw * bh), pxs = []; for (y = y0; y <= y1; y += Math.max(1, (bh / 150) | 0)) for (x = x0; x <= x1; x += Math.max(1, (bw / 150) | 0)) if (bin[y * W + x] && big.lab[y * W + x] === main.id) pxs.push([x - cx, y - cy]);
      var bestA = 0, bestS = -1, K = Math.hypot(bw, bh), run = function (a) { var c = Math.cos(a), s = Math.sin(a), hx = new Float32Array(200), hy = new Float32Array(200), sc = 0; pxs.forEach(function (p) { hx[((p[0] * c + p[1] * s) / K + .5) * 199 | 0]++; hy[((-p[0] * s + p[1] * c) / K + .5) * 199 | 0]++; }); for (var q = 0; q < 200; q++) sc += hx[q] * hx[q] + hy[q] * hy[q]; if (sc > bestS) { bestS = sc; bestA = a; } };
      for (i = -44; i <= 45; i += 1.5) run(i * Math.PI / 180); var ba = bestA; for (i = -1.5; i <= 1.5; i += .25) run(ba + i * Math.PI / 180);
      var c = Math.cos(bestA), s = Math.sin(bestA), u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9; pxs.forEach(function (p) { var u = p[0] * c + p[1] * s, v = -p[0] * s + p[1] * c; if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; });
      var rw = u1 - u0, rh = v1 - v0, asp = Math.min(rw, rh) / Math.max(rw, rh), per = 0, tot = 0, bd = Math.max(2, Math.min(rw, rh) * .07);
      for (i = 0; i < 4 * 60; i++) { var sd = (i / 60) | 0, f2 = (i % 60 + .5) / 60, ok2 = 0; for (var dd = -bd * .3; dd < bd; dd += .7) { var uu = sd === 0 ? u0 + dd : sd === 1 ? u1 - dd : u0 + f2 * rw, vv = sd === 2 ? v0 + dd : sd === 3 ? v1 - dd : v0 + f2 * rh; if (S(cx + uu * c - vv * s, cy + uu * s + vv * c) > .5) { ok2 = 1; break; } } per += ok2; tot++; }
      g.edge = per / tot; g.fill = fill; if (g.edge > .72 && asp > .5 && fill > .12) { g.type = 'square'; g.sq = { a: bestA, u0: u0, u1: u1, v0: v0, v1: v1, cx: cx, cy: cy }; } }
    if (g.type === 'free') { var X0 = W, Y0 = H, X1 = 0, Y1 = 0; big.list.forEach(function (b) { var edge = b.x <= 1 || b.y <= 1 || b.x + b.w >= W - 1 || b.y + b.h >= H - 1; if (b.id !== main.id && (edge || b.n < main.n * .02)) return; X0 = Math.min(X0, b.x); Y0 = Math.min(Y0, b.y); X1 = Math.max(X1, b.x + b.w - 1); Y1 = Math.max(Y1, b.y + b.h - 1); }); if (X1 > X0) g.box = [X0, Y0, X1, Y1]; }
    return g;
  }

  /* 圆章细看：外圈各角度的半径起伏、圈有几道、五角星、文字缺口 → 该转多少 */
  function detail(ink, W, H, g) {
    var S = sampler(ink, W, H), e = g.e, M = toUnit(e), I = inv2(M), NA = 360, i, r, t, k, it;
    var px = 1 / Math.sqrt(e.a * e.b);                               /* 一个格子＝多少单位半径 */
    function at(x, y) { return S(e.cx + I[0] * x + I[1] * y, e.cy + I[2] * x + I[3] * y); }
    /* 外圈半径随角度的起伏：三次以内的谐波，把纸不平、没拍正剩下的那点拉匀 */
    var rad = [], ths = []; for (i = 0; i < NA; i++) { t = i * PI2 / NA; var c = Math.cos(t), s = Math.sin(t), sw = 0, sr = 0, bestRun = 0, bestMid = 0, st = -1;
      for (r = .93; r <= 1.075; r += .003) { var v = at(c * r, s * r) > .5; if (v && st < 0) st = r; if (!v && st >= 0) { if (r - st > bestRun) { bestRun = r - st; bestMid = (r + st) / 2 - .0015; } st = -1; } } if (bestRun > 0) { ths.push(t); rad.push(bestMid); } }
    var har = [1, 0, 0, 0, 0, 0, 0], NH = 7, wt = rad.map(function () { return 1; });
    for (it = 0; it < 6 && rad.length > 120; it++) { var A = []; for (i = 0; i < NH; i++) A.push(new Float64Array(NH + 1));
      rad.forEach(function (rr, j) { if (!wt[j]) return; var b = [1, Math.cos(ths[j]), Math.sin(ths[j]), Math.cos(2 * ths[j]), Math.sin(2 * ths[j]), Math.cos(3 * ths[j]), Math.sin(3 * ths[j])]; for (var p = 0; p < NH; p++) { for (var q = 0; q < NH; q++) A[p][q] += wt[j] * b[p] * b[q]; A[p][NH] += wt[j] * b[p] * rr; } });
      for (i = 0; i < NH; i++) { var pv = A[i][i] || 1e-9; for (var j = 0; j < NH; j++) if (j !== i) { var f = A[j][i] / pv; for (k = i; k <= NH; k++) A[j][k] -= f * A[i][k]; } }
      for (i = 0; i < NH; i++) har[i] = A[i][NH] / (A[i][i] || 1e-9);
      var rs = rad.map(function (rr, j) { return Math.abs(rr - hr(ths[j])); }), md = Math.max(.0015, median(rs)); wt = rs.map(function (z) { z /= md * 4; return z < 1 ? (1 - z * z) * (1 - z * z) : 0; }); }
    function hr(t) { return har[0] + har[1] * Math.cos(t) + har[2] * Math.sin(t) + har[3] * Math.cos(2 * t) + har[4] * Math.sin(2 * t) + har[5] * Math.cos(3 * t) + har[6] * Math.sin(3 * t); }
    var tl = null; function atP(r, t) { var x = r * Math.cos(t), y = r * Math.sin(t); if (tl) { var z = untilt(tl, x, y); x = z[0]; y = z[1]; r = Math.hypot(x, y); t = Math.atan2(y, x); } var q = hr(t); return at(q * x, q * y); }
    g.har = har; g.M = M; g.I = I;
    /* 圈：各半径上有墨的角度占比 */
    var NR = 460, dr = 1.15 / NR, cover = new Float32Array(NR); for (k = 0; k < NR; k++) { var cn = 0; for (i = 0; i < NA; i++) if (atP((k + .5) * dr, i * PI2 / NA) > .5) cn++; cover[k] = cn / NA; }
    g.rings = []; for (k = (.55 / dr) | 0; k < NR; k++) if (cover[k] > .6) { var k1 = k; while (k1 + 1 < NR && cover[k1 + 1] > .6) k1++; var mid = (k + k1 + 1) / 2 * dr, ins = [], outs = [], hfs = [];
      for (i = 0; i < NA; i++) { t = i * PI2 / NA; if (atP(mid, t) <= .5) continue; var a = mid, b = mid; while (a > mid - .08 && atP(a, t) > .5) a -= .0015; while (b < mid + .08 && atP(b, t) > .5) b += .0015; var ph = t - e.th, gr = g.type === 'oval' ? Math.sqrt(Math.cos(ph) * Math.cos(ph) + Math.sin(ph) * Math.sin(ph) / (g.ratio * g.ratio)) : 1; ins.push(a); outs.push(b); hfs.push((b - a - .0015) / 2 / gr); }
      if (ins.length > NA * .5 && median(outs) - median(ins) < .16) g.rings.push([median(ins) + .0007, median(outs) - .0007, Math.max(.002, median(hfs))]); k = k1; }
    var out = g.rings.length ? g.rings[g.rings.length - 1] : null; if (!out || out[1] < .9) { g.rings = []; return g; }
    /* 最里那道圈往里，哪儿最空：那儿往外除了圈都是脏东西 */
    var inn = g.rings[0][0], low = 2, rc = inn; for (r = inn - .008; r > inn - .13; r -= dr) { v = cover[(r / dr) | 0]; if (v < low - .001) { low = v; rc = r; } } g.clear = low < .04 ? rc : null; g.low = low;
    /* 五角星：先找一遍，偏心就说明有透视，拉平以后再找一遍 */
    for (var turnNo = 0; turnNo < 2; turnNo++) { g.star = null; g.starFit = 0;
    var GN = 220, Rg = .52, bm = new Uint8Array(GN * GN), x, y; for (y = 0; y < GN; y++) for (x = 0; x < GN; x++) { var ux = (x + .5) / GN * 2 * Rg - Rg, uy = (y + .5) / GN * 2 * Rg - Rg; if (ux * ux + uy * uy < Rg * Rg && atP(Math.hypot(ux, uy), Math.atan2(uy, ux)) > .5) bm[y * GN + x] = 1; }
    var cr = Math.max(1, Math.round(GN * .012)), dl = dilate(bm, GN, GN, cr), er = dilate(dl.map(function (v) { return v ? 0 : 1; }), GN, GN, cr), cl = er.map(function (v) { return v ? 0 : 1; }), cc = label(cl, GN, GN), cand = null;
    cc.list.forEach(function (b) { var mx = (b.x + b.w / 2) / GN * 2 * Rg - Rg, my = (b.y + b.h / 2) / GN * 2 * Rg - Rg; if (Math.hypot(mx, my) < .16 && b.n > GN * GN * .012 && (!cand || b.n > cand.n)) cand = b; });
    if (cand) { var sx = 0, sy = 0, nn = 0; for (y = 0; y < GN; y++) for (x = 0; x < GN; x++) if (cc.lab[y * GN + x] === cand.id) { sx += x + .5; sy += y + .5; nn++; } sx = sx / nn / GN * 2 * Rg - Rg; sy = sy / nn / GN * 2 * Rg - Rg;
      var pts = []; for (y = 0; y < GN; y++) for (x = 0; x < GN; x++) pts.push([(x + .5) / GN * 2 * Rg - Rg, (y + .5) / GN * 2 * Rg - Rg, cc.lab[y * GN + x] === cand.id ? 1 : 0]);
      pts = pts.filter(function (p) { return Math.hypot(p[0] - sx, p[1] - sy) < .5; });
      var ro0 = Math.sqrt(nn / (GN * GN) * 4 * Rg * Rg / 1.1226), bestS = -1, bs = null;
      var score = function (q) { var I2 = 0, U = 0; for (var z = 0; z < pts.length; z++) { var p = pts[z], s = starDist(p[0] - q[0], p[1] - q[1], q[2], q[3], q[4]) > 0 ? 1 : 0; if (s && p[2]) I2++; if (s || p[2]) U++; } return I2 / U; };
      for (i = 0; i < 24; i++) { var q0 = [sx, sy, ro0, i * 3 * Math.PI / 180, .382], s0 = score(q0); if (s0 > bestS) { bestS = s0; bs = q0; } }
      var stp = [.01, .01, .012, .03, .012]; for (it = 0; it < 5; it++) { for (k = 0; k < 5; k++) [-1, 1].forEach(function (sg) { for (var z = 0; z < 6; z++) { var q = bs.slice(); q[k] += sg * stp[k]; if (k === 4 && (q[4] < .34 || q[4] > .46)) break; var s1 = score(q); if (s1 > bestS + 1e-6) { bestS = s1; bs = q; } else break; } }); stp = stp.map(function (v) { return v * .5; }); }
      g.starFit = bestS; if (bestS > .7) g.star = { x: bs[0], y: bs[1], r: bs[2], a: bs[3], q: bs[4] }; }
      var off = g.star ? Math.hypot(g.star.x, g.star.y) : 0; if (turnNo || !(off > .008 && off < .16)) break; tl = g.tilt = tiltOf(g.star.x, g.star.y); }
    /* 文字缺口 */
    var r0 = g.star ? Math.min(.72, g.star.r * 1.12) : .5, r1 = (g.clear || inn) - .004, ang = new Float32Array(NA); r0 = Math.max(r0, r1 - .42);
    for (i = 0; i < NA; i++) { var z = 0, m = 0; for (r = r0; r < r1; r += .008) { m++; if (atP(r, i * PI2 / NA) > .5) z++; } ang[i] = z / m; }
    var bl = 0, ba = 0; for (i = 0; i < NA; i++) { if (ang[i] > .02) continue; if (ang[(i + NA - 1) % NA] <= .02 && i) continue; var len = 0; while (len < NA && ang[(i + len) % NA] <= .02) len++; if (len > bl) { bl = len; ba = i + len / 2; } }
    g.gap = bl < NA ? { deg: bl, at: ba * PI2 / NA } : null;
    /* 要转多少（弧度，正＝顺时针转图） */
    var rot = 0, why = ''; function norm(a) { a %= PI2; return a > Math.PI ? a - PI2 : a <= -Math.PI ? a + PI2 : a; }
    var byGap = g.gap && g.gap.deg >= 34 && g.gap.deg < 250 ? norm(Math.PI / 2 - g.gap.at) : null;
    if (g.star) { var bd = 1e9; for (k = 0; k < 5; k++) { var cand2 = norm(-Math.PI / 2 - (g.star.a + k * PI2 / 5)), dv = Math.abs(norm(cand2 - (byGap === null ? 0 : byGap))); if (dv < bd) { bd = dv; rot = cand2; } } why = byGap === null ? '五角星' : '五角星＋缺口'; }
    else if (byGap !== null) { rot = byGap; why = '缺口'; }
    g.rot = rot; g.why = why; return g;
  }
  /* 把圆心挪到 (x,y)、圆还是那个圆的透视变换（正着看的坐标 → 照片里那个圆的坐标） */
  function tiltOf(x, y) { var b = Math.hypot(x, y); return { b: b, c: x / b, s: y / b, k: Math.sqrt(1 - b * b) }; }
  function untilt(t, x, y) { var u = x * t.c + y * t.s, v = -x * t.s + y * t.c, d = 1 / (1 + t.b * u); u = (u + t.b) * d; v = v * t.k * d; return [u * t.c - v * t.s, u * t.s + v * t.c]; }
  /* 点到正五角星边的有向距离（里正外负）；a＝一个尖的方向，q＝里外半径比 */
  function starDist(x, y, ro, a, q) {
    var t = Math.atan2(y, x) - a, sec = PI2 / 5; t = t - Math.round(t / sec) * sec; t = Math.abs(t); var r = Math.hypot(x, y), px = r * Math.cos(t), py = r * Math.sin(t);
    var bx = ro * q * Math.cos(sec / 2), by = ro * q * Math.sin(sec / 2), ex = bx - ro, ey = by, L = Math.hypot(ex, ey); return ((px - ro) * ey - py * ex) / L * -1;
  }

  /* 黑字压断的红笔画：从黑的那一点往两头找，两头都是顺着这个方向走的红笔画（往里还有一段），才按两头的浓淡补上 */
  function bridge(I, K, w, h, L) {
    var out = new Float32Array(w * h), any = 0, u = L / 313, gap = Math.max(4, 9 * u), run = Math.max(4, 9 * u), need = Math.max(2.2, 3.2 * u), dirs = [], k, x, y; for (k = 0; k < 16; k++) dirs.push([Math.cos(k * Math.PI / 16), Math.sin(k * Math.PI / 16)]); var S = sampler(I, w, h), KS = sampler(K, w, h);
    function side(x, y, dx, dy, res) { var s = 1, v; for (; s <= gap; s++) { var X = x + dx * s, Y = y + dy * s; if (X < 1 || Y < 1 || X > w - 2 || Y > h - 2) return 0; v = S(X, Y); if (v > .5) break; if (KS(X, Y) < .18) return 0; } if (s > gap) return 0; var r = 0, m = 0; for (; r <= run; r++) { X = x + dx * (s + r); Y = y + dy * (s + r); if (X < 1 || Y < 1 || X > w - 2 || Y > h - 2) break; v = S(X, Y); if (v < .42) break; m = Math.max(m, v); } res[0] = s; res[1] = r; res[2] = m; return r >= need ? 1 : 0; }
    var a = [0, 0, 0], b = [0, 0, 0]; for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) { var i = y * w + x; if (K[i] < .28 || I[i] > .75) continue; var best = 0, val = 0; for (k = 0; k < 16; k++) { var d = dirs[k]; if (!side(x, y, d[0], d[1], a) || !side(x, y, -d[0], -d[1], b)) continue; var t = a[0] + b[0]; if (t > gap * 1.3) continue; var sc = a[1] + b[1] - 1.2 * t + 4 * u; if (a[1] + b[1] < 2.6 * need || sc <= best) continue; best = sc; val = (a[2] * b[0] + b[2] * a[0]) / t; } if (best > 0) { out[i] = Math.min(1.05, val); any++; } }
    return any ? gauss(out, w, h, .6) : null;
  }

  /* 紧挨着粗笔画的细笔画，普通的界会把它削没：量出它自己的半高，算该把界往下让多少（八个方向各看一眼）。别处一律是 0 */
  function lineDrop(a, T, W, H, rr) {
    var out = new Float32Array(W * H), R = Math.ceil(rr) + 1, s0 = Math.max(1, Math.round(rr * .42)), n = Math.max(s0 + 1, Math.round(rr)), dirs = [], k, s, any = 0; for (k = 0; k < 8; k++) { var o = []; for (s = 1; s <= n; s++) o.push(Math.round(Math.sin(k * Math.PI / 8) * s) * W + Math.round(Math.cos(k * Math.PI / 8) * s)); dirs.push(o); }
    for (var y = R; y < H - R; y++) for (var x = R; x < W - R; x++) { var i = y * W + x, v = a[i]; if (v < .1 || v > 1.1) continue; var th = clamp(T[i], .30, .56), best = 0;
      for (k = 0; k < 8; k++) { o = dirs[k]; var pk = v, l = 9, r = 9, t; for (s = 0; s < s0; s++) { t = a[i + o[s]]; if (t > pk) pk = t; t = a[i - o[s]]; if (t > pk) pk = t; } if (pk > th * 1.6) continue; for (; s < n; s++) { t = a[i + o[s]]; if (t < l) l = t; t = a[i - o[s]]; if (t < r) r = t; } if (l < r) l = r; var h = pk - l; if (h < .13 || h < pk * .38) continue; t = (th - l - h * .5) * sstep(.6, .8, (th - l) / h) * sstep(.43, .57, pk); if (t > best) best = t; }
      if (best > .01) { out[i] = best; any = 1; } }
    return any ? gauss(maxmin(out, W, H, Math.max(1, Math.round(rr * .35)), true), W, H, Math.max(.8, rr * .3)) : null;
  }

  /* ───────── 四、整套测量：crop（原尺寸裁块）＋ big（放大后的，或就是它自己） ───────── */
  function measure(crop, big, mode, opt) {
    opt = opt || {}; var w = crop.width, h = crop.height, W = big.width, H = big.height, up = W / w, L = Math.max(w, h), pf = paperField(crop), dir = mode === 'pick' ? opt.pick : CHROMA[mode], dark = mode === 'dark', i, x, y;
    var c0 = chromaMap(crop, pf, dir), c = gauss(c0, w, h, Math.max(.9, L / 330)), hi = Math.max(dark ? .3 : .08, percentile(c, .95, function (i) { return c[i] > (dark ? .25 : .06); }) || 0);
    /* 印泥自己吸光的配比：三个通道各占多少 */
    var V = [0, 0, 0], row = new Float32Array(w * 3), d = crop.data; for (y = 0; y < h; y++) { paperRow(pf, w, h, y, row); for (x = 0; x < w; x++) if (c[y * w + x] > hi * .5) { var p = (y * w + x) * 4; for (var k = 0; k < 3; k++) V[k] += Math.max(0, row[x * 3 + k] - LN[d[p + k]]); } }
    var sv = V[0] + V[1] + V[2] || 1; V = V.map(function (v) { return clamp(v / sv, .06, .7); }); sv = V[0] + V[1] + V[2]; V = V.map(function (v) { return v / sv; });
    /* 墨浓：放大图一份，定边用；原裁图一份，「照片原样」用（深浅没被补清改过） */
    function dens(im, W, H) { var D = new Float32Array(W * H), d = im.data, row = new Float32Array(W * 3); for (var y = 0; y < H; y++) { paperRow(pf, W, H, y, row); for (var x = 0; x < W; x++) { var p = (y * W + x) * 4, o = x * 3; D[y * W + x] = (row[o] - LN[d[p]]) * V[0] + (row[o + 1] - LN[d[p + 1]]) * V[1] + (row[o + 2] - LN[d[p + 2]]) * V[2]; } } return D; }
    var D = dens(big, W, H), C = big === crop ? null : dens(crop, w, h), bd = big.data, o;
    var gate = new Float32Array(w * h), dm = dark ? null : new Float32Array(w * h);
    if (dm) { row = new Float32Array(w * 3); for (y = 0; y < h; y++) { paperRow(pf, w, h, y, row); for (x = 0; x < w; x++) { p = (y * w + x) * 4; dm[y * w + x] = Math.max(0, (row[x * 3] + row[x * 3 + 1] + row[x * 3 + 2] - LN[d[p]] - LN[d[p + 1]] - LN[d[p + 2]]) / 3); } } dm = gauss(dm, w, h, Math.max(.9, L / 330)); }
    /* 认印泥看「颜色差占墨浓的几成」，不看颜色差本身有多大：细笔画两样一起变淡，比值不变；黑字的比值接近零 */
    var pure = dark ? 1 : percentile(Float32Array.from(c, function (v, i) { return v / (dm[i] + .04); }), .5, function (i) { return c[i] > hi * .5; }) || .5;
    for (i = 0; i < gate.length; i++) gate[i] = dark ? 1 : sstep(.10, .30, c[i] / (dm[i] + .04) / pure) * sstep(.012, .035, c[i] / hi);
    var G = sampler(gate, w, h), ref = percentile(D, .8, function (i) { return D[i] > .3 && G((i % W + .5) / up - .5, ((i / W | 0) + .5) / up - .5) > .6; }) || .8; ref = clamp(ref, .22, 2.6);
    for (i = 0; i < D.length; i++) D[i] = clamp(D[i] / ref, -.2, 1.5); if (C) for (i = 0; i < C.length; i++) C[i] = clamp(C[i] / ref, -.2, 1.5);
    /* 压着黑字的地方：每个点拆成「印泥多少＋黑墨多少」，黑墨那份减掉。只在附近真有黑墨时才拆，免得照片颜色糊、把细红笔画也减没了 */
    var br = null, bw = 0, bh = 0, K = null; if (!dark) {
      var cV = V[0] * dir[0] + V[1] * dir[1] + V[2] * dir[2], kl = new Float32Array(w * h), anyK = 0; for (i = 0; i < kl.length; i++) kl[i] = dm[i] - c[i] / cV / 3;
      /* 照片的颜色那层比明暗糊，细红笔画的中心会假装发黑：抹开几个像素就抵消了，真黑字抹开还在 */
      kl = gauss(kl, w, h, 2.2 * L / 313); for (i = 0; i < kl.length; i++) if (kl[i] > .25) anyK++;
      if (anyK > 20) { var rk = Math.max(1, Math.round(L / 170)), kw = gauss(maxmin(kl, w, h, rk, true), w, h, .8 * rk), KS = sampler(kw, w, h); K = kw; var bs = Math.min(1, 640 / L), nb, Ib, Kb, Nb; bw = Math.max(8, Math.round(w * bs)); bh = Math.max(8, Math.round(h * bs)); nb = bw * bh; Ib = new Float32Array(nb); Kb = new Float32Array(nb); Nb = new Float32Array(nb); row = new Float32Array(W * 3);
        for (y = 0; y < H; y++) { paperRow(pf, W, H, y, row); var by = Math.min(bh - 1, (y * bh / H) | 0) * bw; for (x = 0; x < W; x++) { i = y * W + x; o = x * 3; p = i * 4; var kk = 0, wk = sstep(.20, .32, KS((x + .5) / up - .5, (y + .5) / up - .5)); if (wk > 0) { var A0 = row[o] - LN[bd[p]], A1 = row[o + 1] - LN[bd[p + 1]], A2 = row[o + 2] - LN[bd[p + 2]]; kk = Math.max(0, (A0 + A1 + A2 - Math.max(0, A0 * dir[0] + A1 * dir[1] + A2 * dir[2]) / cV) / 3); D[i] -= wk * kk / ref; }
          var z = by + Math.min(bw - 1, (x * bw / W) | 0); Ib[z] += D[i]; Kb[z] += kk; Nb[z]++; } }
        for (i = 0; i < nb; i++) { Ib[i] /= Nb[i] || 1; Kb[i] /= Nb[i] || 1; }
        if (C) { row = new Float32Array(w * 3); for (y = 0; y < h; y++) { paperRow(pf, w, h, y, row); for (x = 0; x < w; x++) { i = y * w + x; wk = sstep(.20, .32, kw[i]); if (!wk) continue; o = x * 3; p = i * 4; A0 = row[o] - LN[d[p]]; A1 = row[o + 1] - LN[d[p + 1]]; A2 = row[o + 2] - LN[d[p + 2]]; C[i] -= wk * Math.max(0, (A0 + A1 + A2 - Math.max(0, A0 * dir[0] + A1 * dir[1] + A2 * dir[2]) / cV) / 3) / ref; } } }
        br = bridge(Ib, Kb, bw, bh, Math.max(bw, bh)); } }
    /* 局部中点阈值：在一半大小的格子上算 */
    var BS = br && sampler(br, bw, bh), hw = Math.max(1, W >> 1), hh = Math.max(1, H >> 1), dh = new Float32Array(hw * hh); for (y = 0; y < hh; y++) for (x = 0; x < hw; x++) { o = 2 * y * W + 2 * x; dh[y * hw + x] = (D[o] + D[o + 1] + D[o + W] + D[o + W + 1]) / 4; if (BS) dh[y * hw + x] = Math.max(dh[y * hw + x], BS((x + .5) * bw / hw - .5, (y + .5) * bh / hh - .5)); }
    var rr = Math.max(2, Math.round(2.3 * up / 2 * Math.max(1, L / 420))), Mx = maxmin(dh, hw, hh, rr, true), Mn = maxmin(dh, hw, hh, rr, false); boxBlur(Mx, hw, hh, rr * .6, 2); boxBlur(Mn, hw, hh, rr * .6, 2);
    var T = new Float32Array(hw * hh); for (i = 0; i < T.length; i++) T[i] = Mn[i] + .5 * (Mx[i] - Mn[i]);
    var LT = lineDrop(dh, T, hw, hh, 2.4 * up / 2 * Math.max(1, L / 420));
    var m = { w: w, h: h, W: W, H: H, up: up, D: D, C: C, K: K, T: T, LT: LT, hw: hw, hh: hh, gate: gate, bridge: br, bw: bw, bh: bh, big: big, pf: pf, dark: dark, mode: mode, ref: ref, hi: hi, V: V, pure: pure };
    /* 认形：在最长边 ≤560 的格子上 */
    var gs = Math.min(1, 560 / Math.max(W, H)), gw = Math.round(W * gs), gh = Math.round(H * gs), ink = new Float32Array(gw * gh), Ds = sampler(gauss(D, W, H, Math.min(2, .45 / gs)), W, H), Ts = sampler(T, hw, hh);
    for (y = 0; y < gh; y++) for (x = 0; x < gw; x++) { var X = (x + .5) / gs - .5, Y = (y + .5) / gs - .5, gg = G((X + .5) / up - .5, (Y + .5) / up - .5); ink[y * gw + x] = clamp((Ds(X, Y) - clamp(Ts((X + .5) / 2 - .5, (Y + .5) / 2 - .5), .36, .55)) * 6 + .5, 0, 1) * gg; }
    var g = shapeOf(ink, gw, gh); g.gs = gs; if (g.type === 'round' || g.type === 'oval') detail(ink, gw, gh, g); else if (g.type === 'square') g.rot = -g.sq.a; else g.rot = 0;
    if (dark) g.type = g.type === 'square' ? 'square' : 'free', g.rot = 0;
    m.g = g; m.ink = ink; m.gw = gw; m.gh = gh; return m;
  }

  /* ───────── 五、出图：把墨浓按摆正后的位置重取一次，再定边 ───────── */
  /* o：{size 最长边像素, real 照片原样, straight 扶正, fix 重描外圈和星, level −1…1 淡墨留多少, weight −1…1 粗细, bridge 接断笔, clean 去渣, smooth 顺笔画, strokes 涂抹}。手动转角在最后画布上转，不在这里 */
  function layout(m, o) {
    var g = m.g, S = o.size || 1600, r = {}, straight = o.straight !== false;
    if ((g.type === 'round' || g.type === 'oval') && straight && g.e) {
      var ring = g.rings.length ? g.rings[g.rings.length - 1] : null, oval = g.type === 'oval', b = oval ? g.ratio : 1, rm = ring ? (ring[0] + ring[1]) / 2 : 1, hf = (ring ? ring[2] : .02) + (o.real ? .016 : 0);
      r.kind = g.type; r.g = g; r.k = (S / 2 - 3) / (rm + hf); r.w = S; r.h = oval ? 2 * Math.round((b * rm + hf) * r.k + 3) : S; r.far = rm + hf + .02;
      r.rot = oval ? 0 : g.rot; r.auto = r.rot; return r;
    }
    /* 方章、签名：外框 */
    var gs = g.gs, ang = straight && g.type === 'square' ? -g.sq.a : 0, c = Math.cos(ang), s = Math.sin(ang), x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, bx = g.box || [0, 0, m.gw - 1, m.gh - 1], cx = (bx[0] + bx[2]) / 2, cy = (bx[1] + bx[3]) / 2;
    for (var y = bx[1]; y <= bx[3]; y++) for (var x = bx[0]; x <= bx[2]; x++) if (m.ink[y * m.gw + x] > .5) { var u = (x - cx) * c - (y - cy) * s, v = (x - cx) * s + (y - cy) * c; if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v; }
    var pad = Math.max(x1 - x0, y1 - y0) * .012 + .8; x0 -= pad; y0 -= pad; x1 += pad; y1 += pad; var k = S / Math.max(x1 - x0, y1 - y0) ; k = Math.min(k, gs ? 8 * k : k);
    return { kind: 'free', w: Math.max(8, Math.round((x1 - x0) * k)), h: Math.max(8, Math.round((y1 - y0) * k)), k: k, c: c, s: s, x0: x0, y0: y0, cx: cx, cy: cy, gs: gs, rot: ang, auto: ang };
  }
  /* 成品上一点 → 放大图上哪一点。返回 [X,Y]，外加单位圆坐标 */
  function mapper(m, L) {
    if (L.kind === 'free') { var k = 1 / L.k, gs = 1 / L.gs; return function (x, y, q) { var u = (x + .5) * k + L.x0, v = (y + .5) * k + L.y0; q[0] = ((u * L.c + v * L.s) + L.cx + .5) * gs - .5; q[1] = ((-u * L.s + v * L.c) + L.cy + .5) * gs - .5; }; }
    var g = L.g, I = g.I, h = g.har, c = Math.cos(-L.rot), s = Math.sin(-L.rot), kk = 1 / L.k, inv = 1 / g.gs, oval = L.kind === 'oval', th = oval ? g.e.th : 0, ct = Math.cos(th), st = Math.sin(th), rb = oval ? 1 / g.ratio : 1, tl = g.tilt;
    return function (x, y, q) {
      var u0 = (x + .5 - L.w / 2) * kk, v0 = (y + .5 - L.h / 2) * kk, u = u0 * c - v0 * s, v = u0 * s + v0 * c;
      if (oval) { v *= rb; var uu = u * ct - v * st; v = u * st + v * ct; u = uu; }
      q[2] = u; q[3] = v; q[4] = Math.sqrt(u * u + v * v) || 1e-9; if (tl) { var tu = u * tl.c + v * tl.s, tv = -u * tl.s + v * tl.c, td = 1 / (1 + tl.b * tu); tu = (tu + tl.b) * td; tv = tv * tl.k * td; u = tu * tl.c - tv * tl.s; v = tu * tl.s + tv * tl.c; }
      var r2 = u * u + v * v, r = Math.sqrt(r2) || 1e-9, C = u / r, Sn = v / r, C2 = C * C - Sn * Sn, S2 = 2 * C * Sn, C3 = C2 * C - S2 * Sn, S3 = S2 * C + C2 * Sn, f = h[0] + h[1] * C + h[2] * Sn + h[3] * C2 + h[4] * S2 + h[5] * C3 + h[6] * S3;
      u *= f; v *= f; q[0] = (g.e.cx + I[0] * u + I[1] * v + .5) * inv - .5; q[1] = (g.e.cy + I[2] * u + I[3] * v + .5) * inv - .5;
    };
  }
  function resample(m, o) {
    var L = layout(m, o), w = L.w, h = L.h, f = mapper(m, L), q = [0, 0, 0, 0, 0], D = m.D, W = m.W, H = m.H, d = new Float32Array(w * h), t = new Float32Array(w * h), lt = m.LT && new Float32Array(w * h), gt = new Float32Array(w * h), Ts = sampler(m.T, m.hw, m.hh), Ls = lt && sampler(m.LT, m.hw, m.hh), Gs = sampler(m.gate, m.w, m.h), Bs = m.bridge && o.bridge !== false && sampler(m.bridge, m.bw, m.bh), kx = m.bw / W, ky = m.bh / H, round = L.kind !== 'free', N = o.real ? rawInk(m) : null, c = N && new Float32Array(w * h), Ns = N && cubic(N.a, m.w, m.h), edge = round && L.far - .004;
    /* 双三次（Catmull-Rom） */
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) { f(x, y, q); var i = y * w + x; if (round && q[4] > L.far * 1.06) { d[i] = 0; t[i] = .5; continue; }
      var X = q[0], Y = q[1]; if (X < 1 || Y < 1 || X > W - 3 || Y > H - 3) { d[i] = 0; t[i] = .5; continue; }
      var x0 = X | 0, y0 = Y | 0, a = X - x0, b = Y - y0, a2 = a * a, a3 = a2 * a, b2 = b * b, b3 = b2 * b, p = (y0 - 1) * W + x0 - 1;
      var w0 = -.5 * a3 + a2 - .5 * a, w1 = 1.5 * a3 - 2.5 * a2 + 1, w2 = -1.5 * a3 + 2 * a2 + .5 * a, w3 = .5 * a3 - .5 * a2;
      var r0 = D[p] * w0 + D[p + 1] * w1 + D[p + 2] * w2 + D[p + 3] * w3; p += W; var r1 = D[p] * w0 + D[p + 1] * w1 + D[p + 2] * w2 + D[p + 3] * w3; p += W; var r2 = D[p] * w0 + D[p + 1] * w1 + D[p + 2] * w2 + D[p + 3] * w3; p += W; var r3 = D[p] * w0 + D[p + 1] * w1 + D[p + 2] * w2 + D[p + 3] * w3;
      d[i] = r0 * (-.5 * b3 + b2 - .5 * b) + r1 * (1.5 * b3 - 2.5 * b2 + 1) + r2 * (-1.5 * b3 + 2 * b2 + .5 * b) + r3 * (.5 * b3 - .5 * b2);
      t[i] = Ts((X + .5) / 2 - .5, (Y + .5) / 2 - .5); if (lt) lt[i] = Ls((X + .5) / 2 - .5, (Y + .5) / 2 - .5); var cx = (X + .5) / m.up - .5, cy = (Y + .5) / m.up - .5; gt[i] = Gs(cx, cy); if (N && cx > 0 && cy > 0 && N.near[((cy + .5) | 0) * m.w + ((cx + .5) | 0)] > 0) c[i] = Math.max(0, Ns(cx, cy)) * (round ? 1 - sstep(edge - .008, edge, q[4]) : 1); if (Bs) { var bv = Bs((X + .5) * kx - .5, (Y + .5) * ky - .5); if (bv > d[i]) d[i] = bv; if (N && bv > .15 && bv > c[i]) c[i] = bv; if (bv > .3) gt[i] = Math.max(gt[i], sstep(.3, .5, bv)); } }
    return { L: L, w: w, h: h, d: d, t: t, lt: lt, g: gt, c: c };
  }
  function cubic(a, W, H) { return function (x, y) { var x0 = x | 0, y0 = y | 0; if (x0 < 1 || y0 < 1 || x0 > W - 3 || y0 > H - 3) return a[clamp(Math.round(y), 0, H - 1) * W + clamp(Math.round(x), 0, W - 1)];
    var t = x - x0, t2 = t * t, t3 = t2 * t, a0 = -.5 * t3 + t2 - .5 * t, a1 = 1.5 * t3 - 2.5 * t2 + 1, a2 = -1.5 * t3 + 2 * t2 + .5 * t, a3 = .5 * t3 - .5 * t2, u = y - y0, u2 = u * u, u3 = u2 * u, p = (y0 - 1) * W + x0 - 1, r0 = a[p] * a0 + a[p + 1] * a1 + a[p + 2] * a2 + a[p + 3] * a3; p += W; var r1 = a[p] * a0 + a[p + 1] * a1 + a[p + 2] * a2 + a[p + 3] * a3; p += W; var r2 = a[p] * a0 + a[p + 1] * a1 + a[p + 2] * a2 + a[p + 3] * a3; p += W; var r3 = a[p] * a0 + a[p + 1] * a1 + a[p + 2] * a2 + a[p + 3] * a3;
    return r0 * (-.5 * u3 + u2 - .5 * u) + r1 * (1.5 * u3 - 2.5 * u2 + 1) + r2 * (-1.5 * u3 + 2 * u2 + .5 * u) + r3 * (.5 * u3 - .5 * u2); }; }

  /* ───────── 照片原样：深浅、毛边、断口都照照片，不重描、不补眼、不磨滑，也不添照片里没有的花纹 ───────── */
  /* 原裁图上的墨浓：小照片提一点锐，纸上的杂点和离得远的小渣去掉。a 墨浓，near 附近有没有墨 */
  function rawInk(m) {
    if (m.N) return m.N; var w = m.w, h = m.h, n = w * h, own = m.C || m.D, L = Math.max(w, h), u = Math.max(1, L / 313), amt = .8 * clamp((900 - L) / 500, 0, 1), sf = gauss(own, w, h, .8), pg = new Float32Array(n), i;
    for (i = 0; i < n; i++) pg[i] = clamp(own[i], 0, 1) * m.gate[i]; var nb = gauss(pg, w, h, .8 * u), g2 = gauss(m.gate, w, h, .55 * u), far = gauss(pg, w, h, 1.5 * u), bin = new Uint8Array(n), a = new Float32Array(n);
    for (i = 0; i < n; i++) bin[i] = far[i] > .06 ? 1 : 0; var cc = label4(bin, w, h), sum = new Float32Array(cc.n.length), min = 4 * u; for (i = 0; i < n; i++) if (bin[i]) sum[cc.lab[i]] += pg[i];
    for (i = 0; i < n; i++) if (bin[i] && sum[cc.lab[i]] >= min) a[i] = Math.max(0, own[i] + amt * (own[i] - sf[i]) - .05) * sstep(.04, .22, nb[i]) * sstep(.05, .5, g2[i]);
    return (m.N = { a: a, near: maxmin(a, w, h, 2, true) });
  }
  /* 成品上每一点墨有多厚（1＝正常一层）。边借补清那张的位置收一点，不然小照片放大后边是虚的 */
  function natural(m, R, o) {
    var w = R.w, h = R.h, n = w * h, S = Math.max(w, h), c = R.c, t = new Float32Array(n), wt = clamp(o.weight || 0, -1, 1), gain = 1.2 * Math.pow(2, clamp(o.level || 0, -1, 1)), i, x, y;
    for (i = 0; i < n; i++) if (c[i] > .004) { var th = clamp(R.t[i], .30, .56); if (R.lt && R.lt[i] > .005) th = Math.max(.17, th - R.lt[i]); t[i] = c[i] * gain * (.5 + .5 * sstep(-.25, .20, R.d[i] - th)); }
    /* 黑字压着圈和星的地方，照片里看不见印泥：只这几处按圈和星的位置补，墨的厚薄取旁边没压着的 */
    var pl = m.K && plan(m, R, 0); if (pl) { var Ks = sampler(m.K, m.w, m.h), f = mapper(m, R.L), q = [0, 0, 0, 0, 0], st = 8, gw = Math.ceil(w / st), gh = Math.ceil(h / st), gv = new Float32Array(gw * gh), gn = new Float32Array(gw * gh), at = [], all = 0, cnt = 1e-6;
      for (y = 0; y < h; y++) for (x = 0; x < w; x++) { var a = pl(x, y); if (a < 0) continue; f(x, y, q); i = y * w + x; var bk = sstep(.08, .22, Ks((q[0] + .5) / m.up - .5, (q[1] + .5) / m.up - .5)); if (bk > .01) at.push(i, a, bk); else if (a > .95) { var z = ((y / st) | 0) * gw + ((x / st) | 0); gv[z] += t[i]; gn[z]++; all += t[i]; cnt++; } }
      if (at.length) { all /= cnt; gv = gauss(gv, gw, gh, 5); gn = gauss(gn, gw, gh, 5); for (z = 0; z < at.length; z += 3) { i = at[z]; var zz = (((i / w) | 0) / st | 0) * gw + ((i % w) / st | 0), dn = (gv[zz] + all * .5) / (gn[zz] + .5); t[i] += (at[z + 1] * dn - t[i]) * at[z + 2]; } } }
    if (wt) { var b = new Float32Array(t), r = wt * .0008 * S; for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) { i = y * w + x; var gx = b[i + 1] - b[i - 1], gy = b[i + w] - b[i - w]; if (gx || gy) t[i] = Math.max(0, b[i] + r * Math.sqrt(gx * gx + gy * gy)); } }
    if (o.strokes && o.strokes.length) paintStrokes(t, R, o.strokes, w, h, gain);
    R.info = { ring: 0, star: 0 }; return t;
  }
  /* 照片原色：每处附近的印泥，一份墨各吸掉多少红绿蓝。糊开了取，照片颜色层的色斑不带进来 */
  function inkHue(m, R, crop) {
    var w = m.w, h = m.h, d = crop.data, own = m.C || m.D, N = rawInk(m).a, a = [0, 1, 2, 3].map(function () { return new Float32Array(w * h); }), all = [0, 0, 0, 1e-6], row = new Float32Array(w * 3), x, y, c, i;
    for (y = 0; y < h; y++) { paperRow(m.pf, w, h, y, row); for (x = 0; x < w; x++) { i = y * w + x; if (N[i] < .3 || m.gate[i] < .6) continue; var q = [0, 1, 2].map(function (c) { return Math.max(0, row[x * 3 + c] - LN[d[i * 4 + c]]); }); if (!m.dark && q[0] > (m.V[0] + .12) * (q[0] + q[1] + q[2])) continue; q.push(own[i]); for (c = 0; c < 4; c++) { a[c][i] = q[c]; all[c] += q[c]; } } }
    var sg = Math.max(3, Math.max(w, h) / 40), f = mapper(m, R.L), st = 4, gw = Math.ceil(R.w / st), gh = Math.ceil(R.h / st), out = new Float32Array(gw * gh * 3), p = [0, 0, 0, 0, 0], eps = .002; a = a.map(function (t) { return sampler(gauss(t, w, h, sg), w, h); });
    for (y = 0; y < gh; y++) for (x = 0; x < gw; x++) { f(x * st + 1.5, y * st + 1.5, p); var X = (p[0] + .5) / m.up - .5, Y = (p[1] + .5) / m.up - .5, k = a[3](X, Y) + eps; for (c = 0; c < 3; c++) out[(y * gw + x) * 3 + c] = (a[c](X, Y) + eps * all[c] / all[3]) / k; }
    return { a: out, w: gw, st: st };
  }
  /* 墨厚 → 颜色和透明度：一种印泥，厚的地方深、薄的地方透出纸。盖在白纸上、压在黑字上都对 */
  function inkPaint(t, w, h, d, k, hueMap) {
    var lut = null, i, p, q, a0, a1, a2, x, y; function one(o, p, a0, a1, a2, v) { a0 = Math.exp(-a0 * v); a1 = Math.exp(-a1 * v); a2 = Math.exp(-a2 * v); var lo = Math.min(a0, a1, a2), al = 1 - lo; if (al < .002) return; o[p] = Math.round((a0 - lo) / al * 255); o[p + 1] = Math.round((a1 - lo) / al * 255); o[p + 2] = Math.round((a2 - lo) / al * 255); o[p + 3] = Math.round(al * 255); }
    if (!hueMap) { lut = new Uint8ClampedArray(1025 * 4); for (i = 1; i <= 1024; i++) one(lut, i * 4, k[0], k[1], k[2], i / 256); for (i = 0, p = 0; i < t.length; i++, p += 4) if (t[i] > .004) { q = Math.min(1024, Math.round(t[i] * 256)) * 4; d[p] = lut[q]; d[p + 1] = lut[q + 1]; d[p + 2] = lut[q + 2]; d[p + 3] = lut[q + 3]; } return; }
    for (y = 0, i = 0; y < h; y++) for (x = 0; x < w; x++, i++) if (t[i] > .004) { q = (((y / hueMap.st) | 0) * hueMap.w + ((x / hueMap.st) | 0)) * 3; one(d, i * 4, hueMap.a[q], hueMap.a[q + 1], hueMap.a[q + 2], Math.min(4, t[i])); }
  }
  /* 顺着笔画走向抹平：低像素放大后边会抖，沿走向取平均就顺了；横着不抹，笔画不会变粗变糊 */
  function flow(R) {
    var w = R.w, h = R.h, S = Math.max(w, h), d = R.d, hw = w >> 1, hh = h >> 1, n = hw * hh, s = new Float32Array(n), x, y, i, o;
    for (y = 0; y < hh; y++) for (x = 0; x < hw; x++) { o = 2 * y * w + 2 * x; s[y * hw + x] = Math.min(1.1, (d[o] + d[o + 1] + d[o + w] + d[o + w + 1]) / 4); }
    s = gauss(s, hw, hh, 1.6 * S / 1600); var a = new Float32Array(n), b = new Float32Array(n), c = new Float32Array(n);
    for (y = 1; y < hh - 1; y++) for (x = 1; x < hw - 1; x++) { i = y * hw + x; var gx = s[i + 1] - s[i - 1], gy = s[i + hw] - s[i - hw]; a[i] = gx * gx; b[i] = gx * gy; c[i] = gy * gy; }
    var sg = 4.2 * S / 1600, r = Math.max(1, Math.round(sg)); boxBlur(a, hw, hh, r, 2); boxBlur(b, hw, hh, r, 2); boxBlur(c, hw, hh, r, 2);
    var tx = a, ty = b, co = c; for (i = 0; i < n; i++) { var A = a[i], B = b[i], C = c[i], df = Math.sqrt((A - C) * (A - C) + 4 * B * B), l1 = (A + C + df) / 2, vx = B, vy = l1 - A; /* 梯度方向 */ if (Math.abs(vx) + Math.abs(vy) < 1e-12) { vx = A >= C ? 1 : 0; vy = A >= C ? 0 : 1; } var L = Math.hypot(vx, vy) || 1; var coh = A + C > 1e-7 ? df / (A + C) : 0; tx[i] = -vy / L; ty[i] = vx / L; co[i] = coh; }
    return { x: tx, y: ty, c: co, w: hw, h: hh };
  }
  function smoothAlong(R, amt) {
    if (R.sm && R.smAmt === amt) return R.sm; var w = R.w, h = R.h, S = Math.max(w, h), F = R.fl || (R.fl = flow(R)), d = gauss(R.d, w, h, clamp(S / 1600 * 1.1, .5, 2)), out = new Float32Array(d), T = R.t, step = 1.6 * S / 1600, N = Math.max(1, Math.round(7 * amt)), hw = F.w, hh = F.h, wts = [], j; for (j = 0; j <= N; j++) wts.push(Math.exp(-j * j / (2 * (N * .55) * (N * .55))));
    for (var y = 2; y < h - 2; y++) for (var x = 2; x < w - 2; x++) { var i = y * w + x, v = d[i] - T[i] + (R.lt ? R.lt[i] : 0); if (R.g[i] < .02) continue; if (v < -.55 || v > .75) continue;
      var fi = Math.min(hh - 1, y >> 1) * hw + Math.min(hw - 1, x >> 1), co = F.c[fi], s = d[i], ws = 1, X0 = F.x[fi], Y0 = F.y[fi]; if (co < .25) continue;
      for (var sd = -1; sd <= 1; sd += 2) { var px = x, py = y, vx = X0 * sd, vy = Y0 * sd; for (j = 1; j <= N; j++) { px += vx * step; py += vy * step; if (px < 1 || py < 1 || px > w - 3 || py > h - 3) break; var x0 = px | 0, y0 = py | 0, ax = px - x0, ay = py - y0, o = y0 * w + x0, val = (d[o] * (1 - ax) + d[o + 1] * ax) * (1 - ay) + (d[o + w] * (1 - ax) + d[o + w + 1] * ax) * ay;
          var f2 = Math.min(hh - 1, y0 >> 1) * hw + Math.min(hw - 1, x0 >> 1), nx = F.x[f2], ny = F.y[f2], dt = nx * vx + ny * vy; if (dt < 0) { nx = -nx; ny = -ny; dt = -dt; } if (dt < .82 || F.c[f2] < .2) break; vx = nx; vy = ny; ws += wts[j]; s += val * wts[j]; } }
      var k = sstep(.25, .6, co); out[i] = d[i] * (1 - k) + s / ws * k; }
    R.sm = out; R.smAmt = amt; return out;
  }
  /* 圈、星、它们旁边该空着的地方。返回 (x,y)→ −1 不归它管，0–1 该有多少墨 */
  function plan(m, R, fat) {
    var g = m.g, L = R.L; if (L.kind === 'free' || !g.rings || !g.rings.length) return null; var w = R.w, h = R.h, f = mapper(m, L), q = [0, 0, 0, 0, 0], k = L.k, rings = g.rings, clr = g.clear !== null && g.clear !== undefined ? g.clear : rings[0][0], star = L.kind === 'round' && g.star, b = L.kind === 'oval' ? g.ratio : 1;
    return function (x, y) { var u = (x + .5 - w / 2) / k, v = (y + .5 - h / 2) / k / b, r = Math.sqrt(u * u + v * v), a = r > clr ? 0 : -1; if (r < .48 && !star) return a;
      if (r > rings[0][0] - .1) { var pxk = b === 1 ? k : k * r / (Math.sqrt(u * u + v * v / (b * b)) || 1); for (var z = 0; z < rings.length; z++) { var c = clamp((rings[z][2] + fat) * k - Math.abs(r - (rings[z][0] + rings[z][1]) / 2) * pxk + .5, 0, 1); if (c > a && c > 0) a = c; } }
      if (star && r < .5 + Math.hypot(star.x, star.y)) { f(x, y, q); var ds = starDist(q[2] - star.x, q[3] - star.y, star.r, star.a, star.q) * k; if (ds > -.045 * k) a = clamp(ds + .5, 0, 1); } return a; };
  }
  function tone(m, R, o) {
    var w = R.w, h = R.h, L = R.L, n = w * h, al = new Float32Array(n), S = Math.max(w, h), lev = clamp(o.level || 0, -1, 1), wt = clamp(o.weight || 0, -1, 1), lo = .30 - lev * .14, hi = .56 - lev * .1, ln = .17 - lev * .07, sg = clamp(S / 1600 * 1.35, .5, 2.2), d = o.smooth === 0 ? gauss(R.d, w, h, sg) : smoothAlong(R, o.smooth || 1), i, x, y;
    var off = -.12 * wt, gmin = .02 * 1600 / S;
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) { i = y * w + x; var gt = R.g[i]; if (gt < .02) continue; var th = clamp(R.t[i], lo, hi); if (R.lt && R.lt[i] > .005) th = Math.max(ln, th - R.lt[i]); var v = d[i] - th - off; if (v < -.35) continue; var gx = (d[i + 1] - d[i - 1]) / 2, gy = (d[i + w] - d[i - w]) / 2, gm = Math.sqrt(gx * gx + gy * gy); al[i] = clamp(v / Math.max(gm, gmin) / 1.25 + .5, 0, 1) * sstep(.2, .6, gt); }
    var g = m.g, fix = o.fix !== false && L.kind !== 'free' && g.rings && g.rings.length, info = { ring: 0, star: 0 };
    if (o.clean !== false) cleanup(al, w, h, S, m.dark);
    if (fix) { var f = mapper(m, L), q = [0, 0, 0, 0, 0], k = L.k, rings = g.rings, clr = g.clear, star = L.kind === 'round' && g.star, b = L.kind === 'oval' ? g.ratio : 1, fat = wt * .0016; info.ring = rings.length; info.star = star ? 1 : 0;
      for (y = 0; y < h; y++) for (x = 0; x < w; x++) { i = y * w + x; var u = (x + .5 - w / 2) / k, v2 = (y + .5 - h / 2) / k / b, r = Math.sqrt(u * u + v2 * v2); if (r < .48 && !star) continue;
        var pxk = b === 1 ? k : k * r / (Math.sqrt(u * u + v2 * v2 / (b * b)) || 1);
        if (clr !== null && clr !== undefined && r > clr) al[i] = 0; else if (r > rings[0][0]) al[i] = 0;
        for (var z = 0; z < rings.length; z++) { var a = clamp((rings[z][2] + fat) * k - Math.abs(r - (rings[z][0] + rings[z][1]) / 2) * pxk + .5, 0, 1); if (a > al[i]) al[i] = a; }
        if (star && r < .5 + Math.hypot(star.x, star.y)) { f(x, y, q); var ds = starDist(q[2] - star.x, q[3] - star.y, star.r, star.a, star.q) * k; if (ds > -.045 * k) al[i] = clamp(ds + .5, 0, 1); } } }
    if (o.strokes && o.strokes.length) paintStrokes(al, R, o.strokes, w, h);
    R.info = info; return al;
  }
  /* 去小渣、补针眼 */
  function cleanup(al, w, h, S, dark) {
    var n = w * h, m = new Uint8Array(n), i; for (i = 0; i < n; i++) m[i] = al[i] > .42 ? 1 : 0; var a = label4(m, w, h), min = Math.max(6, S * S * (dark ? .000012 : .00003)); for (i = 0; i < n; i++) if (m[i] && a.n[a.lab[i]] < min) { al[i] = 0; m[i] = 0; }
    /* 没挨着任何笔画的淡影也清掉 */
    var nr = dilate(m, w, h, Math.max(1, Math.round(S / 800))); for (i = 0; i < n; i++) if (!nr[i]) al[i] = 0;
    for (i = 0; i < n; i++) m[i] = al[i] > .42 ? 0 : 1; a = label4(m, w, h); min = Math.max(5, S * S * .000016); for (i = 0; i < n; i++) if (m[i] && a.n[a.lab[i]] < min) al[i] = 1; }
  function label4(m, w, h) { var n = w * h, lab = new Int32Array(n), par = [0], cnt; function fd(a) { while (par[a] !== a) { par[a] = par[par[a]]; a = par[a]; } return a; }
    for (var y = 0, i = 0; y < h; y++) for (var x = 0; x < w; x++, i++) { if (!m[i]) continue; var l = x && m[i - 1] ? lab[i - 1] : 0, u = y && m[i - w] ? lab[i - w] : 0; if (l && u) { l = fd(l); u = fd(u); if (l !== u) { if (l < u) par[u] = l; else par[l] = u; } lab[i] = l < u ? l : u; } else if (l || u) lab[i] = l || u; else { lab[i] = par.length; par.push(par.length); } }
    cnt = new Int32Array(par.length); for (i = 0; i < n; i++) if (lab[i]) { lab[i] = fd(lab[i]); cnt[lab[i]]++; } return { lab: lab, n: cnt }; }
  /* 涂抹：点按成品坐标（0–1，按宽）存，擦掉或补回 */
  function paintStrokes(al, R, st, w, h, gain) {
    st.forEach(function (s) { var r = Math.max(1.5, s.r * w), i; s.p.forEach(function (p, j) { var a = j ? s.p[j - 1] : p, n = Math.max(1, Math.ceil(Math.hypot(p[0] - a[0], p[1] - a[1]) * w / (r * .4))); for (var k = 1; k <= n; k++) { var cx = (a[0] + (p[0] - a[0]) * k / n) * w, cy = (a[1] + (p[1] - a[1]) * k / n) * w; for (var y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, cy + r); y++) for (var x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, cx + r); x++) { var e = clamp(r - Math.hypot(x + .5 - cx, y + .5 - cy) + .5, 0, 1); if (!e) continue; i = y * w + x; if (s.m === 'erase') al[i] = gain ? al[i] * (1 - e) : Math.min(al[i], 1 - e); else if (s.m === 'ink') al[i] = Math.max(al[i], e); else al[i] = Math.max(al[i], gain ? e * gain * clamp(R.d[i], 0, 1.4) * sstep(.08, .24, R.d[i]) : e * sstep(.12, .34, R.d[i])); } } }); }); }

  /* ───────── 六、对照图：照片原样，摆到跟成品同一个位置 ───────── */
  function before(m, R, crop, S) {
    var L = R.L, k = S / Math.max(R.w, R.h), w = Math.round(R.w * k), h = Math.round(R.h * k), f = mapper(m, L), q = [0, 0, 0, 0, 0], d = crop.data, cw = crop.width, ch = crop.height, out = new Uint8ClampedArray(w * h * 4);
    for (var y = 0; y < h; y++) for (var x = 0; x < w; x++) { f((x + .5) / k - .5, (y + .5) / k - .5, q); var X = clamp((q[0] + .5) / m.up - .5, 0, cw - 1.001), Y = clamp((q[1] + .5) / m.up - .5, 0, ch - 1.001), x0 = X | 0, y0 = Y | 0, a = X - x0, b = Y - y0, p = (y0 * cw + x0) * 4, o = (y * w + x) * 4;
      for (var c = 0; c < 3; c++) out[o + c] = (d[p + c] * (1 - a) + d[p + 4 + c] * a) * (1 - b) + (d[p + cw * 4 + c] * (1 - a) + d[p + cw * 4 + 4 + c] * a) * b; out[o + 3] = 255; }
    return { data: out, width: w, height: h };
  }
  /* 照片原色：每处取附近实心墨的平均色（先除掉纸色），边上不会发白 */
  function inkColor(m, R, al) {
    var L = R.L, w = R.w, h = R.h, st = 4, gw = Math.ceil(w / st), gh = Math.ceil(h / st), f = mapper(m, L), q = [0, 0, 0, 0, 0], B = m.big.data, W = m.W, H = m.H, a = [0, 1, 2, 3].map(function () { return new Float32Array(gw * gh); }), row = {}, x, y, c;
    var pr = new Float32Array(W * 3), py = -1; for (y = 0; y < gh; y++) for (x = 0; x < gw; x++) { var X = Math.min(w - 1, x * st + 2), Y = Math.min(h - 1, y * st + 2), v = al[Y * w + X]; if (v < .9) continue; f(X, Y, q); var bx = Math.round(q[0]), by = Math.round(q[1]); if (bx < 0 || by < 0 || bx >= W || by >= H) continue;
      var r = row[by]; if (!r) { r = row[by] = new Float32Array(W * 3); paperRow(m.pf, W, H, by, r); } var i = y * gw + x, p = (by * W + bx) * 4; a[3][i] = 1; for (c = 0; c < 3; c++) a[c][i] = Math.min(1, Math.exp(LN[B[p + c]] - r[bx * 3 + c])); }
    a = a.map(function (t) { return gauss(t, gw, gh, 1.6); }); var far = a.map(function (t) { return boxBlur(new Float32Array(t), gw, gh, Math.max(4, gw / 24), 2); });
    return function (x, y) { var i = Math.min(gh - 1, (y / st) | 0) * gw + Math.min(gw - 1, (x / st) | 0), n = a[3][i], o = []; for (var c = 0; c < 3; c++) o.push(Math.round(255 * (a[c][i] + far[c][i] * .02 + 1e-6 * .4) / (n + far[3][i] * .02 + 1e-6))); return o; };
  }

  var core = { find: find, measure: measure, resample: resample, tone: tone, natural: natural, inkHue: inkHue, inkPaint: inkPaint, layout: layout, before: before, inkColor: inkColor, CHROMA: CHROMA, paperField: paperField, chromaMap: chromaMap, gauss: gauss, starDist: starDist };
  if (typeof module !== 'undefined' && module.exports) { module.exports = core; return; }

  /* ───────── 七、浏览器外壳 ───────── */
  var INK = { red: '#C8161E', blue: '#1B3FAE', purple: '#6A2BA8', dark: '#15181D' };
  function mk(w, h) { var c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; }
  function sizeOf(s) { return [s.naturalWidth || s.width, s.naturalHeight || s.height]; }
  function rgb(hex) { var n = parseInt(String(hex).slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
  function grab(src, x, y, w, h, W, H) { var c = mk(W, H), t = c.getContext('2d', { willReadFrequently: true }); t.fillStyle = '#fff'; t.fillRect(0, 0, W, H); t.imageSmoothingEnabled = true; t.imageSmoothingQuality = 'high'; t.drawImage(src, x, y, w, h, 0, 0, W, H); var d = t.getImageData(0, 0, W, H); c.width = c.height = 1; return d; }
  function nap() { return new Promise(function (r) { setTimeout(r, 0); }); }
  /* 没有显卡可用时的普通放大（双三次） */
  function plainUp(img, k) { var w = img.width, h = img.height, W = w * k, H = h * k, s = img.data, out = new Uint8ClampedArray(W * H * 4), wt = []; for (var i = 0; i < k; i++) { var a = (i + .5) / k - .5, f = a < 0 ? a + 1 : a, f2 = f * f, f3 = f2 * f; wt.push([a < 0 ? -2 : -1, -.5 * f3 + f2 - .5 * f, 1.5 * f3 - 2.5 * f2 + 1, -1.5 * f3 + 2 * f2 + .5 * f, .5 * f3 - .5 * f2]); }
    var tmp = new Float32Array(W * h * 3); for (var y = 0; y < h; y++) for (var x = 0; x < W; x++) { var q = wt[x % k], x0 = ((x / k) | 0) + q[0]; for (var c = 0; c < 3; c++) { var v = 0; for (i = 0; i < 4; i++) v += q[i + 1] * s[(y * w + clamp(x0 + i, 0, w - 1)) * 4 + c]; tmp[(y * W + x) * 3 + c] = v; } }
    for (y = 0; y < H; y++) { q = wt[y % k]; var y0 = ((y / k) | 0) + q[0], r = [0, 1, 2, 3].map(function (i) { return clamp(y0 + i, 0, h - 1) * W * 3; }); for (x = 0; x < W; x++) { for (c = 0; c < 3; c++) out[(y * W + x) * 4 + c] = q[1] * tmp[r[0] + x * 3 + c] + q[2] * tmp[r[1] + x * 3 + c] + q[3] * tmp[r[2] + x * 3 + c] + q[4] * tmp[r[3] + x * 3 + c]; out[(y * W + x) * 4 + 3] = 255; } }
    return { data: out, width: W, height: H }; }

  /* 打开一张图：找出里面的章。src 可以是 <img>、画布 */
  function open(src, mode) { var z = sizeOf(src), W = z[0], H = z[1], k = Math.min(1, 1000 / Math.max(W, H)), sm = grab(src, 0, 0, W, H, Math.round(W * k), Math.round(H * k));
    var ses = { src: src, W: W, H: H, k: k, small: sm, cands: [], cache: {} }; ses.cands = refind(ses, mode); return ses; }
  function refind(ses, mode, pick) { return find(ses.small, mode || 'auto', pick).map(function (c) { return { x: c.x / ses.k, y: c.y / ses.k, w: c.w / ses.k, h: c.h / ses.k, color: c.color, round: c.round, score: c.score }; }); }
  /* 吸管：点了照片上哪个颜色，就按那个颜色去找 */
  /* 点到的往往是半透明的边：按三个通道的吸光比例补到上足墨的样子，挨着常见印泥（色相差 18 度内）就用那一色，免得盖出来发灰 */
  function hue(c) { var x = Math.max(c[0], c[1], c[2]), d = x - Math.min(c[0], c[1], c[2]); return !d ? 0 : 60 * (x === c[0] ? ((c[1] - c[2]) / d + 6) % 6 : x === c[1] ? (c[2] - c[0]) / d + 2 : (c[0] - c[1]) / d + 4); }
  function fullInk(v) { var k = 2.3 / Math.max(v[0], v[1], v[2], .02), c = v.map(function (t) { return Math.round(255 * Math.exp(-Math.max(0, t) * k)); }), h = hue(c), std = ['#C8161E', '#1B3FAE', '#6A2BA8'].filter(function (s) { var d = Math.abs(hue([1, 3, 5].map(function (i) { return parseInt(s.substr(i, 2), 16); })) - h); return Math.min(d, 360 - d) <= 18; })[0]; return std || '#' + c.map(function (t) { return ('0' + t.toString(16)).slice(-2); }).join(''); }
  function dropper(ses, X, Y) { var s = ses.small, x = clamp(Math.round(X * ses.k), 1, s.width - 2), y = clamp(Math.round(Y * ses.k), 1, s.height - 2), pf = paperField(s, 22), row = new Float32Array(s.width * 3), v = [0, 0, 0], hexs = [0, 0, 0]; paperRow(pf, s.width, s.height, y, row);
    for (var j = -1; j <= 1; j++) for (var i = -1; i <= 1; i++) for (var c = 0; c < 3; c++) { var b = s.data[((y + j) * s.width + x + i) * 4 + c]; v[c] += (row[x * 3 + c] - LN[b]) / 9; hexs[c] += b / 9; }
    var mean = (v[0] + v[1] + v[2]) / 3, d = v.map(function (t) { return t - mean; }), n = Math.hypot(d[0], d[1], d[2]), hex = '#' + hexs.map(function (t) { return ('0' + Math.round(t).toString(16)).slice(-2); }).join('');
    if (n < .09) return { mode: 'dark', hex: hex, ink: mean > .25 }; return { mode: 'pick', dir: d.map(function (t) { return t * 1.22 / n; }), hex: fullInk(v), ink: true }; }
  /* 选中一枚：裁原图 → 放大补清 → 量墨认形。box 用原图坐标；exact＝人手框的，不再留大边 */
  async function pick(ses, box, o) {
    o = o || {}; var say = o.onStep || function () {}, L = Math.max(box.w, box.h), mg = o.exact ? L * .015 : Math.max(8, L * .12), x0 = Math.max(0, Math.floor(box.x - mg)), y0 = Math.max(0, Math.floor(box.y - mg)), x1 = Math.min(ses.W, Math.ceil(box.x + box.w + mg)), y1 = Math.min(ses.H, Math.ceil(box.y + box.h + mg)), w = x1 - x0, h = y1 - y0, sc = Math.min(1, 1700 / Math.max(w, h)), cw = Math.max(8, Math.round(w * sc)), ch = Math.max(8, Math.round(h * sc)), mode = o.mode || box.color || 'red';
    var crop = grab(ses.src, x0, y0, w, h, cw, ch), big = crop, how = 'raw', M = Math.max(cw, ch);
    if (M <= 640 && o.sr !== false && root.SealSR) { try { say('放大看清', .05); big = await root.SealSR.upscale(crop, function (f) { say('放大看清', .05 + f * .75); }); how = 'net'; } catch (e) { how = 'plain'; if (root.console) console.warn('放大补清用不了，改用普通放大：' + e.message); } }
    if (how !== 'net' && M < 900) { how = 'plain'; big = plainUp(crop, clamp(Math.floor(1500 / M), 1, 4)); }
    say('摆正、抠出来', .84); await nap(); var m = measure(crop, big, mode, { pick: o.dir });
    return { m: m, crop: crop, how: how, mode: mode, box: { x: x0, y: y0, w: w, h: h }, pxPer: 1 / sc, type: m.g.type, R: {} };
  }
  function prep(it, o, size) { var key = size + (o.real ? 'r' : 'c') + (o.straight === false ? 'n' : 'y') + (o.bridge === false ? 'n' : 'y'), R = it.R[key]; if (!R) { R = it.R[key] = resample(it.m, { size: size, real: o.real, straight: o.straight, bridge: o.bridge }); var ks = Object.keys(it.R); if (ks.length > 3) delete it.R[ks[0]]; } return R; }
  /* 出一张透明底的成品。o.real：照片原样，不带就是描清楚；o.color：'#RRGGBB'、'src'（照片原色），缺省按印泥颜色给；o.rot：手动转角（度） */
  function render(it, o, size) {
    o = o || {}; size = size || 1600; var R = prep(it, o, size), al = o.real ? natural(it.m, R, o) : tone(it.m, R, o), w = R.w, h = R.h, c = mk(w, h), t = c.getContext('2d'), im = t.createImageData(w, h), d = im.data, i, p, col = o.color || INK[it.mode] || INK.red;
    if (o.real) inkPaint(al, w, h, d, col === 'src' ? null : rgb(col).map(function (v) { return -Math.log(Math.max(v, 5) / 255); }), col === 'src' ? inkHue(it.m, R, it.crop) : null);
    else if (col === 'src') { var f = inkColor(it.m, R, al); for (var y = 0, k = 0; y < h; y++) for (var x = 0; x < w; x++, k++) if (al[k] > 0) { var v = f(x, y); p = k * 4; d[p] = v[0]; d[p + 1] = v[1]; d[p + 2] = v[2]; d[p + 3] = Math.round(al[k] * 255); } }
    else { var q = rgb(col); for (i = 0, p = 0; i < al.length; i++, p += 4) if (al[i] > 0) { d[p] = q[0]; d[p + 1] = q[1]; d[p + 2] = q[2]; d[p + 3] = Math.round(al[i] * 255); } }
    t.putImageData(im, 0, 0); it.info = R.info; it.size = [w, h]; return o.rot ? turn(c, o.rot, R.L.kind === 'round') : c;
  }
  function turn(c, deg, same) { var a = deg * Math.PI / 180, cs = Math.abs(Math.cos(a)), sn = Math.abs(Math.sin(a)), W = same ? c.width : Math.ceil(c.width * cs + c.height * sn), H = same ? c.height : Math.ceil(c.width * sn + c.height * cs), r = mk(W, H), t = r.getContext('2d'); t.imageSmoothingEnabled = true; t.imageSmoothingQuality = 'high'; t.translate(W / 2, H / 2); t.rotate(a); t.drawImage(c, -c.width / 2, -c.height / 2); return r; }
  /* 照片原样，摆成跟成品一样的角度和大小，拿来对照 */
  function original(it, o, size) { var R = prep(it, o || {}, 1600), b = before(it.m, R, it.crop, size || 800), c = mk(b.width, b.height); c.getContext('2d').putImageData(new ImageData(b.data, b.width, b.height), 0, 0); return o && o.rot ? turn(c, o.rot, R.L.kind === 'round') : c; }

  root.SealCore = core;
  root.SealExtract = { open: open, refind: refind, dropper: dropper, pick: pick, render: render, original: original, INK: INK };
})(typeof window !== 'undefined' ? window : globalThis);

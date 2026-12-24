/* 印章/签名智能提取核心引擎（100% 浏览器本地纯函数式管线，零上传）
 * 核心管线：
 *   1. 分块曲面光照背景场估计 (Local Block Paper White-Field, 48x48 P75 + 双线性插值) -> 消除斜拍阴影与黄纸偏色
 *   2. 多色系物理减色解混 (红章 / 蓝章 / 紫章 / 黑字签名 / 吸管取色) -> 剥离黑字干扰与纸纹噪声
 *   3. 双控连续亚像素软抠图 (Sub-pixel Smoothstep Alpha Matting) -> 笔画饱满且边缘丝滑无锯齿
 *   4. 压黑字与飞白微缝约束桥接 (Text-Occlusion Constrained Stroke Repair) -> 不断笔、不糊小字
 *   5. 连通块聚类与多印章自动检测切换 (Multi-Seal Clustering) -> 同页多章/红头自动分离
 *   6. 实时高保真任意角度摆正 + 局部涂抹修补笔 + 国标印模色重映射
 */
(function (global) {
  'use strict';

  var MAX_WORK_SIDE = 1800;

  var COLOR_PRESETS = {
    std_red:  [218, 37, 29],   // 深圳电子印章标准色 #DA251D (DB4403/T 383.6-2023)
    gov_red:  [230, 0, 18],    // 政务正红 #E60012
    cinnabar: [196, 26, 31],   // 古法朱砂印泥 #C41A1F
    pure_red: [255, 0, 0],     // 屏幕纯红 #FF0000
    blue:     [29, 78, 216],   // 财务/海外章海蓝 #1D4ED8
    purple:   [109, 40, 217],  // 发票/专用章紫 #6D28D9
    dark:     [20, 24, 31]     // 碳黑手写签名 #14181F
  };

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function hexToRgb(hex) {
    var s = String(hex || '#DA251D').replace('#', '').trim();
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    if (s.length !== 6) return [218, 37, 29];
    return [
      parseInt(s.slice(0, 2), 16) || 0,
      parseInt(s.slice(2, 4), 16) || 0,
      parseInt(s.slice(4, 6), 16) || 0
    ];
  }

  function workSize(w, h, maxSide) {
    var limit = maxSide || MAX_WORK_SIDE;
    var k = Math.min(1, limit / Math.max(w || 1, h || 1));
    return [Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k))];
  }

  /* 1. 分块纸面光照白场估计：消除手机斜拍左暗右亮阴影与暖黄灯光 */
  function normalizePaperField(srcData, w, h, enabled) {
    var n = w * h;
    var norm = new Uint8Array(n * 3);
    if (!enabled) {
      for (var p0 = 0, i0 = 0, j0 = 0; p0 < n; p0++, i0 += 4, j0 += 3) {
        norm[j0] = srcData[i0];
        norm[j0 + 1] = srcData[i0 + 1];
        norm[j0 + 2] = srcData[i0 + 2];
      }
      return norm;
    }

    var blk = 48;
    var gw = Math.max(1, Math.ceil(w / blk));
    var gh = Math.max(1, Math.ceil(h / blk));
    var gridR = new Float32Array(gw * gh);
    var gridG = new Float32Array(gw * gh);
    var gridB = new Float32Array(gw * gh);
    var hist = new Uint32Array(256);

    for (var gy = 0; gy < gh; gy++) {
      var y0 = gy * blk;
      var y1 = Math.min(h, y0 + blk);
      for (var gx = 0; gx < gw; gx++) {
        var x0 = gx * blk;
        var x1 = Math.min(w, x0 + blk);
        hist.fill(0);
        var count = 0;
        for (var y = y0; y < y1; y += 2) {
          var rowOff = y * w;
          for (var x = x0; x < x1; x += 2) {
            var idx = (rowOff + x) * 4;
            var lum = (0.2126 * srcData[idx] + 0.7152 * srcData[idx + 1] + 0.0722 * srcData[idx + 2]) | 0;
            hist[lum]++;
            count++;
          }
        }
        var target = count * 0.75;
        var acc = 0;
        var p75 = 200;
        for (var b = 0; b < 256; b++) {
          acc += hist[b];
          if (acc >= target) { p75 = b; break; }
        }
        var sr = 0, sg = 0, sb = 0, sc = 0;
        for (var yy = y0; yy < y1; yy += 2) {
          var rOff = yy * w;
          for (var xx = x0; xx < x1; xx += 2) {
            var ii = (rOff + xx) * 4;
            var rr = srcData[ii], gg = srcData[ii + 1], bb = srcData[ii + 2];
            var ll = 0.2126 * rr + 0.7152 * gg + 0.0722 * bb;
            if (ll >= p75) {
              sr += rr; sg += gg; sb += bb; sc++;
            }
          }
        }
        var gIdx = gy * gw + gx;
        if (sc > 0) {
          gridR[gIdx] = Math.max(60, sr / sc);
          gridG[gIdx] = Math.max(60, sg / sc);
          gridB[gIdx] = Math.max(60, sb / sc);
        } else {
          gridR[gIdx] = 230; gridG[gIdx] = 230; gridB[gIdx] = 230;
        }
      }
    }

    // 3x3 邻域平滑光照网格，防止局部大块红章拉偏单格白平衡
    var smR = new Float32Array(gw * gh);
    var smG = new Float32Array(gw * gh);
    var smB = new Float32Array(gw * gh);
    for (var sy = 0; sy < gh; sy++) {
      for (var sx = 0; sx < gw; sx++) {
        var ar = 0, ag = 0, ab = 0, ac = 0;
        for (var dy = -1; dy <= 1; dy++) {
          var ny = sy + dy;
          if (ny < 0 || ny >= gh) continue;
          for (var dx = -1; dx <= 1; dx++) {
            var nx = sx + dx;
            if (nx < 0 || nx >= gw) continue;
            var ni = ny * gw + nx;
            ar += gridR[ni]; ag += gridG[ni]; ab += gridB[ni]; ac++;
          }
        }
        var oi = sy * gw + sx;
        smR[oi] = ar / ac; smG[oi] = ag / ac; smB[oi] = ab / ac;
      }
    }

    // 双线性插值还原逐像素纸面白场
    for (var py = 0; py < h; py++) {
      var fy = clamp((py + 0.5) / blk - 0.5, 0, gh - 1);
      var gy0 = fy | 0;
      var gy1 = Math.min(gh - 1, gy0 + 1);
      var wy = fy - gy0;
      var wy0 = 1 - wy;
      var pRow = py * w;

      for (var px = 0; px < w; px++) {
        var fx = clamp((px + 0.5) / blk - 0.5, 0, gw - 1);
        var gx0 = fx | 0;
        var gx1 = Math.min(gw - 1, gx0 + 1);
        var wx = fx - gx0;
        var wx0 = 1 - wx;

        var i00 = gy0 * gw + gx0, i10 = gy0 * gw + gx1;
        var i01 = gy1 * gw + gx0, i11 = gy1 * gw + gx1;

        var w00 = wx0 * wy0, w10 = wx * wy0, w01 = wx0 * wy, w11 = wx * wy;
        var bgR = smR[i00] * w00 + smR[i10] * w10 + smR[i01] * w01 + smR[i11] * w11;
        var bgG = smG[i00] * w00 + smG[i10] * w10 + smG[i01] * w01 + smG[i11] * w11;
        var bgB = smB[i00] * w00 + smB[i10] * w10 + smB[i01] * w01 + smB[i11] * w11;

        var sIdx = (pRow + px) * 4;
        var nIdx = (pRow + px) * 3;
        norm[nIdx]     = clamp(Math.round(srcData[sIdx]     * 255 / bgR), 0, 255);
        norm[nIdx + 1] = clamp(Math.round(srcData[sIdx + 1] * 255 / bgG), 0, 255);
        norm[nIdx + 2] = clamp(Math.round(srcData[sIdx + 2] * 255 / bgB), 0, 255);
      }
    }
    return norm;
  }

  /* 2. 多色系物理色度解混评分 */
  function computeUnmixScore(normRgb, w, h, colorMode, pickRgb, roi) {
    var n = w * h;
    var score = new Float32Array(n);
    var mode = colorMode || 'red';

    var xMin = roi ? clamp(Math.floor(roi.x), 0, w - 1) : 0;
    var yMin = roi ? clamp(Math.floor(roi.y), 0, h - 1) : 0;
    var xMax = roi ? clamp(Math.ceil(roi.x + roi.w), xMin + 1, w) : w;
    var yMax = roi ? clamp(Math.ceil(roi.y + roi.h), yMin + 1, h) : h;

    // 吸管自定义墨色：在纸面吸收空间 (255 - RGB) 投影并抑制中性黑字
    var pVecR = 0.8, pVecG = -0.4, pVecB = -0.4;
    var pIsDark = false;
    if (mode === 'pick' && pickRgb) {
      var pr = pickRgb[0], pg = pickRgb[1], pb = pickRgb[2];
      var maxC = Math.max(pr, pg, pb), minC = Math.min(pr, pg, pb);
      if (maxC - minC < 26) {
        pIsDark = true;
      } else {
        var meanC = (pr + pg + pb) / 3;
        var dr = pr - meanC, dg = pg - meanC, db = pb - meanC;
        var len = Math.hypot(dr, dg, db) || 1;
        pVecR = dr / len; pVecG = dg / len; pVecB = db / len;
      }
    }

    for (var y = yMin; y < yMax; y++) {
      var row = y * w;
      for (var x = xMin; x < xMax; x++) {
        var p = row + x;
        var j = p * 3;
        var r = normRgb[j], g = normRgb[j + 1], b = normRgb[j + 2];
        var sum = r + g + b + 1;
        var s = 0;

        if (mode === 'red') {
          var diffR = r - (g + b) * 0.5;
          if (diffR > 0) {
            var gateR = diffR >= 10 ? 1 : diffR * 0.1;
            s = (diffR / sum) * gateR;
          }
        } else if (mode === 'blue') {
          var diffB = b - (r + g) * 0.5;
          if (diffB > 0) {
            var gateB = diffB >= 10 ? 1 : diffB * 0.1;
            s = (diffB / sum) * gateB;
          }
        } else if (mode === 'purple') {
          var diffP = (r + b) * 0.55 - g;
          if (diffP > 0 && b > 45 && r > 45) {
            var gateP = diffP >= 10 ? 1 : diffP * 0.1;
            s = (diffP / sum) * gateP;
          }
        } else if (mode === 'dark' || (mode === 'pick' && pIsDark)) {
          // 黑字手写签名提取：按白底吸收浓度提取深色墨迹
          var lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
          var darkness = (242 - lum) / 242;
          s = darkness > 0 ? darkness * 0.36 : 0;
        } else if (mode === 'pick') {
          var mr = (r + g + b) / 3;
          var proj = (r - mr) * pVecR + (g - mr) * pVecG + (b - mr) * pVecB;
          if (proj > 0) {
            var gateK = proj >= 10 ? 1 : proj * 0.1;
            s = (proj / sum) * gateK;
          }
        }
        score[p] = s;
      }
    }
    return score;
  }

  /* 3. 双控连续软抠图 + 压黑字断笔约束桥接 */
  function buildSoftAlpha(score, normRgb, w, h, sensitivity, inkBoost, repairText) {
    var n = w * h;
    var sens = clamp(sensitivity == null ? 55 : sensitivity, 0, 100);
    var boost = clamp(inkBoost == null ? 68 : inkBoost, 0, 100);

    // sensitivity 55 -> tLow ~ 0.070; 0 -> 0.155; 100 -> 0.036
    var tLow = 0.076 * Math.pow(0.70, (sens - 50) / 25);
    // inkBoost 越高，斜坡越紧凑，淡墨越饱满；同时保留亚像素过渡带防锯齿
    var span = 0.14 * Math.pow(0.62, (boost - 50) / 35);
    var tHigh = tLow + Math.max(0.022, span);
    var invSpan = 1 / (tHigh - tLow);

    var alpha = new Float32Array(n);
    for (var p = 0; p < n; p++) {
      var v = (score[p] - tLow) * invSpan;
      if (v <= 0) continue;
      if (v >= 1) {
        alpha[p] = 1;
      } else {
        alpha[p] = v * v * (3 - 2 * v);
      }
    }

    // 4. 压黑字断笔与 1px 飞白约束修复：只在黑字压印像素或极窄 1px 断裂处桥接，绝不糊粗白纸上的小字
    if (repairText) {
      var bridged = new Float32Array(alpha);
      for (var y = 1; y < h - 1; y++) {
        var row = y * w;
        for (var x = 1; x < w - 1; x++) {
          var idx = row + x;
          if (alpha[idx] >= 0.65) continue;
          var j = idx * 3;
          var lum = 0.2126 * normRgb[j] + 0.7152 * normRgb[j + 1] + 0.0722 * normRgb[j + 2];
          var isDarkText = lum < 145;
          var minNeighbor = isDarkText ? 0.34 : 0.62;

          var aL = alpha[idx - 1], aR = alpha[idx + 1];
          var aU = alpha[idx - w], aD = alpha[idx + w];
          var best = 0;
          if (aL > minNeighbor && aR > minNeighbor) best = Math.max(best, Math.min(aL, aR));
          if (aU > minNeighbor && aD > minNeighbor) best = Math.max(best, Math.min(aU, aD));
          if (isDarkText) {
            // 黑字笔画常有 2px 宽，允许跨 2px 探测对侧红墨
            if (x >= 2 && x < w - 2) {
              var aL2 = Math.max(aL, alpha[idx - 2]), aR2 = Math.max(aR, alpha[idx + 2]);
              if (aL2 > 0.42 && aR2 > 0.42) best = Math.max(best, Math.min(aL2, aR2) * 0.88);
            }
            if (y >= 2 && y < h - 2) {
              var aU2 = Math.max(aU, alpha[idx - w * 2]), aD2 = Math.max(aD, alpha[idx + w * 2]);
              if (aU2 > 0.42 && aD2 > 0.42) best = Math.max(best, Math.min(aU2, aD2) * 0.88);
            }
          }
          if (best > alpha[idx]) {
            bridged[idx] = Math.min(1, best * 0.9);
          }
        }
      }
      alpha = bridged;
    }

    return alpha;
  }

  /* 5. 连通块标记与多印章聚类检测（分离同页甲方章/乙方章/红头标题） */
  function detectSealClusters(alpha, w, h, hasRoi) {
    var n = w * h;
    var minArea = Math.max(5, Math.round(n * 0.00001));
    var labels = new Int32Array(n);
    var queue = new Int32Array(n);
    var comps = [];
    var nextId = 0;

    for (var start = 0; start < n; start++) {
      if (alpha[start] <= 0.08 || labels[start]) continue;
      nextId++;
      var head = 0, tail = 0;
      queue[tail++] = start;
      labels[start] = nextId;
      var area = 0;
      var minX = w, minY = h, maxX = -1, maxY = -1;

      while (head < tail) {
        var p = queue[head++];
        area++;
        var x = p % w, y = (p / w) | 0;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;

        if (x > 0)     { var q1 = p - 1; if (alpha[q1] > 0.08 && !labels[q1]) { labels[q1] = nextId; queue[tail++] = q1; } }
        if (x < w - 1) { var q2 = p + 1; if (alpha[q2] > 0.08 && !labels[q2]) { labels[q2] = nextId; queue[tail++] = q2; } }
        if (y > 0)     { var q3 = p - w; if (alpha[q3] > 0.08 && !labels[q3]) { labels[q3] = nextId; queue[tail++] = q3; } }
        if (y < h - 1) { var q4 = p + w; if (alpha[q4] > 0.08 && !labels[q4]) { labels[q4] = nextId; queue[tail++] = q4; } }
      }
      if (area >= minArea) {
        comps.push({ id: nextId, area: area, minX: minX, minY: minY, maxX: maxX, maxY: maxY });
      }
    }

    if (!comps.length) return null;

    // 用户手工框选了 ROI 时，框内所有有效连通块直接归为同一目标（方便提取椭圆章或手写签名）
    var margin = Math.max(5, Math.round(0.038 * Math.min(w, h)));
    comps.sort(function (a, b) { return b.area - a.area; });

    if (hasRoi) {
      var allKeep = {};
      var bx0 = w, by0 = h, bx1 = -1, by1 = -1, totA = 0;
      for (var ci = 0; ci < comps.length; ci++) {
        var cc = comps[ci];
        allKeep[cc.id] = true;
        totA += cc.area;
        if (cc.minX < bx0) bx0 = cc.minX;
        if (cc.minY < by0) by0 = cc.minY;
        if (cc.maxX > bx1) bx1 = cc.maxX;
        if (cc.maxY > by1) by1 = cc.maxY;
      }
      return {
        labels: labels,
        clusters: [{ keep: allKeep, area: totA, minX: bx0, minY: by0, maxX: bx1, maxY: by1 }]
      };
    }

    // 自动模式：贪心邻近聚类，识别页面上最多 5 枚独立候选印章
    var assigned = {};
    var clusters = [];
    for (var s = 0; s < comps.length; s++) {
      var seed = comps[s];
      if (assigned[seed.id]) continue;
      var keep = {};
      keep[seed.id] = true;
      assigned[seed.id] = true;
      var box = { minX: seed.minX, minY: seed.minY, maxX: seed.maxX, maxY: seed.maxY, area: seed.area };
      var changed = true;
      while (changed) {
        changed = false;
        for (var k = 0; k < comps.length; k++) {
          var c = comps[k];
          if (assigned[c.id]) continue;
          if (c.minX <= box.maxX + margin && c.maxX >= box.minX - margin &&
              c.minY <= box.maxY + margin && c.maxY >= box.minY - margin) {
            keep[c.id] = true;
            assigned[c.id] = true;
            box.area += c.area;
            if (c.minX < box.minX) box.minX = c.minX;
            if (c.minY < box.minY) box.minY = c.minY;
            if (c.maxX > box.maxX) box.maxX = c.maxX;
            if (c.maxY > box.maxY) box.maxY = c.maxY;
            changed = true;
          }
        }
      }
      var bw = box.maxX - box.minX + 1;
      var bh = box.maxY - box.minY + 1;
      var ratio = Math.min(bw, bh) / Math.max(bw, bh);
      // 印章评分：兼顾像素面积与长宽紧凑度（抑制细长红头横线抢走主章）
      var shapeWeight = 0.35 + 0.65 * Math.min(1, ratio * 1.45);
      clusters.push({
        keep: keep,
        area: box.area,
        score: box.area * shapeWeight,
        minX: box.minX,
        minY: box.minY,
        maxX: box.maxX,
        maxY: box.maxY
      });
    }

    clusters.sort(function (a, b) { return b.score - a.score; });
    var topScore = clusters[0].score;
    var filtered = clusters.filter(function (cl, idx) {
      return idx === 0 || (cl.area >= minArea * 6 && cl.score >= topScore * 0.12);
    }).slice(0, 5);

    return { labels: labels, clusters: filtered };
  }

  /* 6. 快速重渲染层：旋转、着色、斑驳质感与涂抹橡皮擦（拖动旋转滑杆 <8ms 实时响应） */
  function renderExtractedCanvas(cropAlpha, cropRgb, cw, ch, opts) {
    var o = opts || {};
    var outColorMode = o.outColorMode || 'std_red';
    var targetRgb = outColorMode === 'custom'
      ? hexToRgb(o.customHex)
      : (COLOR_PRESETS[outColorMode] || COLOR_PRESETS.std_red);
    var keepOriginal = outColorMode === 'original';

    var rawCanvas = document.createElement('canvas');
    rawCanvas.width = cw;
    rawCanvas.height = ch;
    var rctx = rawCanvas.getContext('2d');
    var imgData = rctx.createImageData(cw, ch);
    var buf = imgData.data;

    var brush = o.brushMask; // Float32Array 同尺寸，null 或 [-1..+1] 增量
    for (var p = 0; p < cw * ch; p++) {
      var a = cropAlpha[p];
      if (brush) a = clamp(a + brush[p], 0, 1);
      if (a <= 0.015) continue;
      var i = p * 4;
      if (keepOriginal) {
        var j = p * 3;
        buf[i]     = cropRgb[j];
        buf[i + 1] = cropRgb[j + 1];
        buf[i + 2] = cropRgb[j + 2];
      } else {
        buf[i]     = targetRgb[0];
        buf[i + 1] = targetRgb[1];
        buf[i + 2] = targetRgb[2];
      }
      buf[i + 3] = clamp(Math.round(a * 255), 0, 255);
    }
    rctx.putImageData(imgData, 0, 0);

    var deg = Number(o.rotationDeg) || 0;
    var finalCanvas = rawCanvas;

    if (Math.abs(deg) > 0.05) {
      var rad = deg * Math.PI / 180;
      var cos = Math.abs(Math.cos(rad)), sin = Math.abs(Math.sin(rad));
      var rw = Math.ceil(cw * cos + ch * sin) + 4;
      var rh = Math.ceil(cw * sin + ch * cos) + 4;
      var rotCanvas = document.createElement('canvas');
      rotCanvas.width = rw;
      rotCanvas.height = rh;
      var ctx = rotCanvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.translate(rw / 2, rh / 2);
      ctx.rotate(rad);
      ctx.drawImage(rawCanvas, -cw / 2, -ch / 2);

      // 旋转后自动紧贴非透明像素二次裁切（保留 2px 抗锯齿透明边）
      var rData = ctx.getImageData(0, 0, rw, rh).data;
      var tx0 = rw, ty0 = rh, tx1 = -1, ty1 = -1;
      for (var y = 0; y < rh; y++) {
        var rowOff = y * rw;
        for (var x = 0; x < rw; x++) {
          if (rData[(rowOff + x) * 4 + 3] > 6) {
            if (x < tx0) tx0 = x;
            if (x > tx1) tx1 = x;
            if (y < ty0) ty0 = y;
            if (y > ty1) ty1 = y;
          }
        }
      }
      if (tx1 >= tx0 && ty1 >= ty0) {
        tx0 = Math.max(0, tx0 - 2);
        ty0 = Math.max(0, ty0 - 2);
        tx1 = Math.min(rw - 1, tx1 + 2);
        ty1 = Math.min(rh - 1, ty1 + 2);
        var tw = tx1 - tx0 + 1, th = ty1 - ty0 + 1;
        var trimCanvas = document.createElement('canvas');
        trimCanvas.width = tw;
        trimCanvas.height = th;
        trimCanvas.getContext('2d').drawImage(rotCanvas, tx0, ty0, tw, th, 0, 0, tw, th);
        finalCanvas = trimCanvas;
      } else {
        finalCanvas = rotCanvas;
      }
    }

    var whiteCanvas = document.createElement('canvas');
    whiteCanvas.width = finalCanvas.width;
    whiteCanvas.height = finalCanvas.height;
    var wctx = whiteCanvas.getContext('2d');
    wctx.fillStyle = '#ffffff';
    wctx.fillRect(0, 0, whiteCanvas.width, whiteCanvas.height);
    wctx.drawImage(finalCanvas, 0, 0);

    return {
      canvas: finalCanvas,
      whiteCanvas: whiteCanvas,
      unrotatedCanvas: rawCanvas
    };
  }

  /* 主提取入口 */
  function extract(srcImageData, options) {
    var t0 = performance.now();
    var opts = options || {};
    var w = srcImageData.width, h = srcImageData.height;

    var normRgb = normalizePaperField(srcImageData.data, w, h, opts.shadowNorm !== false);
    var score = computeUnmixScore(normRgb, w, h, opts.colorMode, opts.pickRgb, opts.roi);
    var fullAlpha = buildSoftAlpha(score, normRgb, w, h, opts.sensitivity, opts.inkBoost, opts.repairText !== false);

    var det = detectSealClusters(fullAlpha, w, h, !!opts.roi);
    if (!det || !det.clusters.length) {
      return { ok: false, reason: '未检测到匹配的印章或签名墨迹，请调高灵敏度、切换印章颜色或框选目标区域。' };
    }

    var candIdx = opts.candidateIndex != null ? opts.candidateIndex : 0;
    var useAll = candIdx === -1;
    if (!useAll && (candIdx < 0 || candIdx >= det.clusters.length)) candIdx = 0;

    var keepSet = {};
    var minX = w, minY = h, maxX = -1, maxY = -1;
    if (useAll) {
      for (var ci = 0; ci < det.clusters.length; ci++) {
        var cl = det.clusters[ci];
        for (var k in cl.keep) keepSet[k] = true;
        if (cl.minX < minX) minX = cl.minX;
        if (cl.minY < minY) minY = cl.minY;
        if (cl.maxX > maxX) maxX = cl.maxX;
        if (cl.maxY > maxY) maxY = cl.maxY;
      }
    } else {
      var target = det.clusters[candIdx];
      keepSet = target.keep;
      minX = target.minX; minY = target.minY; maxX = target.maxX; maxY = target.maxY;
    }

    var pad = 2;
    minX = Math.max(0, minX - pad);
    minY = Math.max(0, minY - pad);
    maxX = Math.min(w - 1, maxX + pad);
    maxY = Math.min(h - 1, maxY + pad);
    var cw = maxX - minX + 1;
    var ch = maxY - minY + 1;

    var cropAlpha = new Float32Array(cw * ch);
    var cropRgb = new Uint8Array(cw * ch * 3);
    var activePixels = 0;

    for (var y = 0; y < ch; y++) {
      var srcRow = (y + minY) * w + minX;
      var dstRow = y * cw;
      for (var x = 0; x < cw; x++) {
        var sp = srcRow + x;
        var lbl = det.labels[sp];
        if (!lbl || !keepSet[lbl]) continue;
        var dp = dstRow + x;
        cropAlpha[dp] = fullAlpha[sp];
        if (fullAlpha[sp] > 0.15) activePixels++;
        cropRgb[dp * 3]     = normRgb[sp * 3];
        cropRgb[dp * 3 + 1] = normRgb[sp * 3 + 1];
        cropRgb[dp * 3 + 2] = normRgb[sp * 3 + 2];
      }
    }

    if (activePixels < 12) {
      return { ok: false, reason: '有效印迹像素过少，请尝试调高灵敏度。' };
    }

    var rendered = renderExtractedCanvas(cropAlpha, cropRgb, cw, ch, opts);
    var candidates = det.clusters.map(function (c, i) {
      return {
        index: i,
        area: c.area,
        bbox: { x: c.minX, y: c.minY, w: c.maxX - c.minX + 1, h: c.maxY - c.minY + 1 }
      };
    });

    return {
      ok: true,
      canvas: rendered.canvas,
      whiteCanvas: rendered.whiteCanvas,
      unrotatedCanvas: rendered.unrotatedCanvas,
      cropAlpha: cropAlpha,
      cropRgb: cropRgb,
      cropWidth: cw,
      cropHeight: ch,
      activeBbox: { x: minX, y: minY, w: cw, h: ch },
      candidates: candidates,
      selectedCandidate: useAll ? -1 : candIdx,
      stats: {
        ms: Math.max(1, Math.round(performance.now() - t0)),
        width: rendered.canvas.width,
        height: rendered.canvas.height,
        coverage: activePixels / (cw * ch),
        candidateCount: candidates.length
      }
    };
  }

  /* 7. 生成完全虚构的带斜拍阴影、黑字压印、微倾斜示例照片（绝不含任何真实企业信息） */
  function buildDemoPhotoCanvas() {
    var w = 960, h = 680;
    var c = document.createElement('canvas');
    c.width = w; c.height = h;
    var ctx = c.getContext('2d');

    // 模拟手机斜拍纸面：左侧偏暗阴影 -> 右侧偏暖亮白
    var grad = ctx.createLinearGradient(0, 0, w, h * 0.7);
    grad.addColorStop(0, '#bebbb3');
    grad.addColorStop(0.45, '#dedbd2');
    grad.addColorStop(1, '#f4f1e8');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // 轻微纸纹噪点
    var id = ctx.getImageData(0, 0, w, h);
    var d = id.data;
    var seed = 1337;
    for (var i = 0; i < d.length; i += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      var jitter = ((seed >>> 24) % 9) - 4;
      d[i]     = clamp(d[i] + jitter, 0, 255);
      d[i + 1] = clamp(d[i + 1] + jitter, 0, 255);
      d[i + 2] = clamp(d[i + 2] + jitter, 0, 255);
    }
    ctx.putImageData(id, 0, 0);

    // 模拟印刷黑色合同文字（故意横穿印章，测试压黑字抠章与断笔修复）
    ctx.fillStyle = '#252629';
    ctx.font = 'bold 30px "Songti SC", "Noto Serif CJK SC", serif';
    ctx.fillText('设备采购确认单（示例样张）', 260, 92);

    ctx.font = '21px "Songti SC", "Noto Serif CJK SC", serif';
    var lines = [
      '供货单位：星海示例精密机械有限公司（测试样本）',
      '单据编号：DEMO-2026-0001',
      '签署说明：本协议一式两份，双方签字盖章后生效。',
      '单位地址：示例市高新园区创新大道 100 号实验楼',
      '经办签章：星海示例精密机械有限公司          日期：2026-12-24'
    ];
    for (var li = 0; li < lines.length; li++) {
      ctx.fillText(lines[li], 86, 185 + li * 74);
    }

    // 绘制一枚倾斜 -24°、带真实印泥正片叠底与细微飞白的测试红章
    ctx.save();
    ctx.translate(580, 425);
    ctx.rotate(-24 * Math.PI / 180);
    ctx.globalCompositeOperation = 'multiply';
    var rOuter = 132;
    ctx.strokeStyle = '#d12621';
    ctx.lineWidth = 6.5;
    ctx.beginPath();
    ctx.arc(0, 0, rOuter, 0, Math.PI * 2);
    ctx.stroke();

    // 中心五角星
    ctx.fillStyle = '#d12621';
    ctx.beginPath();
    for (var k = 0; k < 5; k++) {
      var a1 = (k * 72 - 90) * Math.PI / 180;
      var a2 = ((k * 72 + 36) - 90) * Math.PI / 180;
      var x1 = Math.cos(a1) * 42, y1 = Math.sin(a1) * 42;
      var x2 = Math.cos(a2) * 16, y2 = Math.sin(a2) * 16;
      if (k === 0) ctx.moveTo(x1, y1); else ctx.lineTo(x1, y1);
      ctx.lineTo(x2, y2);
    }
    ctx.closePath();
    ctx.fill();

    // 环形测试企业名（纯虚构示例名）
    var firm = '星海示例精密机械有限公司';
    ctx.font = 'bold 25px "Songti SC", "PingFang SC", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    var spanAngle = 228 * Math.PI / 180;
    var startAngle = -Math.PI / 2 - spanAngle / 2;
    for (var ci = 0; ci < firm.length; ci++) {
      var ang = startAngle + (ci / (firm.length - 1)) * spanAngle;
      ctx.save();
      ctx.rotate(ang + Math.PI / 2);
      ctx.translate(0, -94);
      ctx.scale(0.82, 1.12);
      ctx.fillText(firm[ci], 0, 0);
      ctx.restore();
    }

    ctx.font = 'bold 19px "PingFang SC", sans-serif';
    ctx.fillText('合同专用章', 0, 76);
    ctx.font = '13px "PingFang SC", sans-serif';
    ctx.fillText('0000000000000', 0, 99);
    ctx.restore();

    return c;
  }

  global.SealExtractEngine = {
    COLOR_PRESETS: COLOR_PRESETS,
    workSize: workSize,
    extract: extract,
    renderExtractedCanvas: renderExtractedCanvas,
    buildDemoPhotoCanvas: buildDemoPhotoCanvas
  };
})(window);

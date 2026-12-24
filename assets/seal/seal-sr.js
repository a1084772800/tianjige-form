/* 放大补清：把小图放大 4 倍、补清笔画，全在本机显卡上算，图片不出浏览器。
 * 网络结构和权重来自 Real-ESRGAN（realesr-animevideov3，SRVGGNetCompact），
 * Copyright (c) 2021, Xintao Wang，BSD-3-Clause，许可全文见 vendor/REAL-ESRGAN-LICENSE.txt。
 * 推理是自己写的 WebGL2：64 个特征放 16 层半精度贴图，一次画一层，核走 uniform 块。
 */
(function (global) {
  'use strict';
  var SCALE = 4, TILE = 192, PAD = 18;
  var VS = '#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0.,1.);}';
  function fsConv(inLayers) {
    return '#version 300 es\nprecision highp float;precision highp int;precision highp sampler2DArray;' +
      'uniform sampler2DArray T;uniform ivec2 S;uniform vec4 B,A;' +
      'layout(std140) uniform K{mat4 k[' + (inLayers * 9) + '];};out vec4 o;' +
      'void main(){ivec2 p=ivec2(gl_FragCoord.xy);vec4 s=B;' +
      'ivec2 c0=max(p-1,ivec2(0)),c2=min(p+1,S-1);' +
      'for(int l=0;l<' + inLayers + ';l++){int j=l*9;' +
      's+=k[j]*texelFetch(T,ivec3(c0.x,c0.y,l),0);s+=k[j+1]*texelFetch(T,ivec3(p.x,c0.y,l),0);s+=k[j+2]*texelFetch(T,ivec3(c2.x,c0.y,l),0);' +
      's+=k[j+3]*texelFetch(T,ivec3(c0.x,p.y,l),0);s+=k[j+4]*texelFetch(T,ivec3(p.x,p.y,l),0);s+=k[j+5]*texelFetch(T,ivec3(c2.x,p.y,l),0);' +
      's+=k[j+6]*texelFetch(T,ivec3(c0.x,c2.y,l),0);s+=k[j+7]*texelFetch(T,ivec3(p.x,c2.y,l),0);s+=k[j+8]*texelFetch(T,ivec3(c2.x,c2.y,l),0);}' +
      'o=max(s,vec4(0.))+A*min(s,vec4(0.));}';
  }
  var FS_OUT = '#version 300 es\nprecision highp float;precision highp int;precision highp sampler2DArray;' +
    'uniform sampler2DArray T,I;uniform ivec2 O;out vec4 o;void main(){ivec2 q=ivec2(gl_FragCoord.xy)+O*4;ivec2 b=q>>2,s=q&3;' +
    'vec3 v;for(int c=0;c<3;c++)v[c]=texelFetch(T,ivec3(b,c*4+s.y),0)[s.x];o=vec4(clamp(v+texelFetch(I,ivec3(b,0),0).rgb,0.,1.),1.);}';

  function parse(buf) {
    var dv = new DataView(buf), p = 4, n = dv.getUint32(p, true), layers = []; p += 4;
    if (String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'SRV1') throw new Error('放大模型文件不对');
    for (var i = 0; i < n; i++) {
      var I = dv.getUint32(p, true), O = dv.getUint32(p + 4, true); p += 8;
      var o4 = (O + 3) >> 2, i4 = (I + 3) >> 2, m = o4 * 4;
      var s = new Float32Array(buf, p, m), b = new Float32Array(buf, p + m * 4, m), a = new Float32Array(buf, p + m * 8, m); p += m * 12;
      var len = o4 * i4 * 9 * 16, q = new Int8Array(buf, p, len); p += len; while (p % 4) p++;
      layers.push({ i4: i4, o4: o4, s: s, b: b, a: a, q: q });
    }
    return layers;
  }

  function compile(gl, fs) {
    var pr = gl.createProgram();
    [[gl.VERTEX_SHADER, VS], [gl.FRAGMENT_SHADER, fs]].forEach(function (x) {
      var sh = gl.createShader(x[0]); gl.shaderSource(sh, x[1]); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error('着色器：' + gl.getShaderInfoLog(sh));
      gl.attachShader(pr, sh);
    });
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error('着色器连接：' + gl.getProgramInfoLog(pr));
    return pr;
  }

  function Net(layers) {
    var cv = document.createElement('canvas'); cv.width = cv.height = 1;
    var gl = cv.getContext('webgl2', { antialias: false, depth: false, stencil: false, alpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('没有 WebGL2');
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) throw new Error('不支持半精度贴图');
    if (gl.getParameter(gl.MAX_ARRAY_TEXTURE_LAYERS) < 16 || gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE) < 9216) throw new Error('显卡太旧');
    this.gl = gl; this.fb = gl.createFramebuffer(); gl.bindVertexArray(gl.createVertexArray());
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.DITHER);
    var al = gl.getParameter(gl.UNIFORM_BUFFER_OFFSET_ALIGNMENT) || 256, progs = {};
    this.layers = layers.map(function (L) {
      var one = L.i4 * 9 * 64, step = Math.ceil(one / al) * al, f = new Float32Array(step * L.o4 / 4), n = L.i4 * 9 * 16;
      for (var o = 0; o < L.o4; o++) for (var j = 0, base = o * step / 4, q0 = o * n; j < n; j++) f[base + j] = L.q[q0 + j] * L.s[o * 4 + (j & 3)];
      var ub = gl.createBuffer(); gl.bindBuffer(gl.UNIFORM_BUFFER, ub); gl.bufferData(gl.UNIFORM_BUFFER, f, gl.STATIC_DRAW);
      if (!progs[L.i4]) {
        var pr = compile(gl, fsConv(L.i4)); gl.uniformBlockBinding(pr, gl.getUniformBlockIndex(pr, 'K'), 0);
        progs[L.i4] = { p: pr, S: gl.getUniformLocation(pr, 'S'), B: gl.getUniformLocation(pr, 'B'), A: gl.getUniformLocation(pr, 'A') };
      }
      return { pr: progs[L.i4], ub: ub, step: step, one: one, o4: L.o4, b: L.b, a: L.a };
    });
    var po = compile(gl, FS_OUT); this.po = { p: po, T: gl.getUniformLocation(po, 'T'), I: gl.getUniformLocation(po, 'I'), O: gl.getUniformLocation(po, 'O') };
    this.size = '';
  }
  Net.prototype.alloc = function (w, h) {
    var gl = this.gl, k = w + 'x' + h; if (this.size === k) return; this.size = k;
    var old = this.tex; if (old) old.forEach(function (t) { gl.deleteTexture(t); });
    function arr(fmt, layers) {
      var t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, fmt, w, h, layers);
      [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER].forEach(function (x) { gl.texParameteri(gl.TEXTURE_2D_ARRAY, x, gl.NEAREST); });
      [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T].forEach(function (x) { gl.texParameteri(gl.TEXTURE_2D_ARRAY, x, gl.CLAMP_TO_EDGE); }); return t;
    }
    var out = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, out); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, (w - 2 * PAD) * SCALE, (h - 2 * PAD) * SCALE);
    this.tex = [arr(gl.RGBA8, 1), arr(gl.RGBA16F, 16), arr(gl.RGBA16F, 16), out];
  };
  Net.prototype.wait = function () {
    var gl = this.gl, s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush();
    return new Promise(function (ok, no) {
      var t0 = Date.now(); (function poll() {
        if (gl.isContextLost()) return no(new Error('显卡掉线'));
        var r = gl.clientWaitSync(s, 0, 0);
        if (r === gl.ALREADY_SIGNALED || r === gl.CONDITION_SATISFIED) { gl.deleteSync(s); return ok(); }
        if (r === gl.WAIT_FAILED || Date.now() - t0 > 20000) return no(new Error('显卡算不动'));
        setTimeout(poll, 4);
      })();
    });
  };
  /* 一块：rgba 是带边的 (w,h) 字节图，返回去掉边以后放大 4 倍的字节图 */
  Net.prototype.tile = async function (rgba, w, h, tick) {
    var gl = this.gl, me = this; this.alloc(w, h);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex[0]); gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, 0, w, h, 1, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb); gl.viewport(0, 0, w, h);
    var src = this.tex[0], dst = this.tex[1];
    for (var n = 0; n < this.layers.length; n++) {
      var L = this.layers[n]; gl.useProgram(L.pr.p); gl.uniform2i(L.pr.S, w, h); gl.bindTexture(gl.TEXTURE_2D_ARRAY, src);
      for (var o = 0; o < L.o4; o++) {
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, dst, 0, o);
        if (n === 0 && o === 0 && gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('显卡不能画半精度贴图');
        gl.bindBufferRange(gl.UNIFORM_BUFFER, 0, L.ub, o * L.step, L.one);
        gl.uniform4fv(L.pr.B, L.b.subarray(o * 4, o * 4 + 4)); gl.uniform4fv(L.pr.A, L.a.subarray(o * 4, o * 4 + 4));
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      src = dst; dst = src === this.tex[1] ? this.tex[2] : this.tex[1];
      if (n % 3 === 2) { await me.wait(); gl.bindFramebuffer(gl.FRAMEBUFFER, me.fb); if (tick) tick((n + 1) / me.layers.length); }
    }
    var W = (w - 2 * PAD) * SCALE, H = (h - 2 * PAD) * SCALE;
    gl.useProgram(this.po.p); gl.uniform1i(this.po.T, 0); gl.uniform1i(this.po.I, 1); gl.uniform2i(this.po.O, PAD, PAD);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.tex[0]); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D_ARRAY, src);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex[3], 0); gl.viewport(0, 0, W, H); gl.drawArrays(gl.TRIANGLES, 0, 3);
    await this.wait(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.fb);
    var out = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, out);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('显卡报错');
    return out;
  };

  var url = 'assets/seal/vendor/sr-line.bin', got = null, net = null;
  function load() {
    if (!got) got = (async function () {
      var key = new URL(url, location.href).href, c = null, r = null;
      try { c = await caches.open('seal-sr'); r = await c.match(key); } catch (_) { c = null; }
      if (!r) { r = await fetch(key); if (!r.ok) throw new Error('放大模型没下下来'); if (c) { try { await c.put(key, r.clone()); } catch (_) {} } }
      return parse(await r.arrayBuffer());
    })().catch(function (e) { got = null; throw e; });
    return got;
  }
  /* img：{data,width,height}（RGBA 字节）。返回同样形状、边长 4 倍的图。算不了就抛错，由调用方退到普通放大。 */
  async function upscale(img, onProgress) {
    var layers = await load(); if (!net) net = new Net(layers);
    var W = img.width, H = img.height, src = img.data, out = new Uint8ClampedArray(W * H * 16 * 4);
    var tw = Math.min(TILE, W), th = Math.min(TILE, H), nx = Math.ceil(W / tw), ny = Math.ceil(H / th), done = 0;
    try {
      for (var ty = 0; ty < ny; ty++) for (var tx = 0; tx < nx; tx++) {
        var x0 = Math.min(tx * tw, W - tw), y0 = Math.min(ty * th, H - th), w = tw + 2 * PAD, h = th + 2 * PAD, t = new Uint8Array(w * h * 4);
        for (var y = 0; y < h; y++) {
          var sy = Math.min(H - 1, Math.max(0, y0 + y - PAD));
          for (var x = 0; x < w; x++) {
            var s = (sy * W + Math.min(W - 1, Math.max(0, x0 + x - PAD))) * 4, d = (y * w + x) * 4;
            t[d] = src[s]; t[d + 1] = src[s + 1]; t[d + 2] = src[s + 2]; t[d + 3] = 255;
          }
        }
        var r = await net.tile(t, w, h, function (f) { if (onProgress) onProgress((done + f) / (nx * ny)); });
        for (var yy = 0; yy < th * SCALE; yy++) out.set(r.subarray(yy * tw * SCALE * 4, (yy + 1) * tw * SCALE * 4), ((y0 * SCALE + yy) * W * SCALE + x0 * SCALE) * 4);
        done++; if (onProgress) onProgress(done / (nx * ny));
      }
    } catch (e) { net = null; throw e; }
    return { data: out, width: W * SCALE, height: H * SCALE };
  }
  global.SealSR = { load: load, upscale: upscale, SCALE: SCALE, _url: function (u) { url = u; got = null; net = null; } };
})(window);

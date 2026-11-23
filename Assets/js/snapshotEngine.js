/**
 * QuickLook CAD Studio - 3-Mode Capture Studio & High-DPI Engineering Export Engine (v3.0)
 * Modes:
 *   1. Studio Render ('studio' / 'clean' / 'none') — Pure zero-clutter 1x/2x/4K render
 *   2. Engineering Review Shot ('review') — Calibrated real-world scale bar, 3D dimensions & 2D callout banner
 *   3. ISO 7200 Technical Spec Sheet ('spec_sheet' / 'full') — Hairline ISO 7200 frame & title block,
 *      multi-unit envelope (mm/cm/m/in/ft), summed multi-body assembly mass, optional 4-View Contact Sheet,
 *      and opt-in monochrome PLM QR cell (off by default).
 */
(function (rootScope) {
  'use strict';

  let isSnapshotActive = false;
  let snapExportMode = 'transparent'; // 'transparent' | 'dark' | 'white' | 'blueprint'
  let snapExportScale = 2; // 1 | 2 | 4
  let snapTitleBlockMode = 'full'; // 'none' ('studio'/'clean') | 'review' | 'full' ('spec_sheet') | 'badge'
  let snapAspectRatio = 'free'; // 'free' | '16:9' | '4:3' | '1:1' | 'a3'
  let snapExportFormat = 'png'; // 'png' | 'jpeg' | 'webp'
  let snapExportIncludeQR = false; // Demoted to opt-in (OFF by default)
  let snapExportIncludeMat = true;
  let snapExportIncludeShadow = true;
  let snapExportIncludeDims = true;
  let snapExportIncludeScaleBar = true;
  let snapExport4View = false;
  let snapReviewCalloutText = '';
  let snapQrNoteText = '';

  const ASPECT_RATIOS = Object.freeze({
    'free': null,
    '16:9': 16 / 9,
    '4:3': 4 / 3,
    '1:1': 1.0,
    'a3': 420 / 297,
    'a4': 297 / 210
  });

  const FORMAT_MIME_MAP = Object.freeze({
    png: { mime: 'image/png', ext: 'png' },
    jpeg: { mime: 'image/jpeg', ext: 'jpg', quality: 0.95 },
    jpg: { mime: 'image/jpeg', ext: 'jpg', quality: 0.95 },
    webp: { mime: 'image/webp', ext: 'webp', quality: 0.95 }
  });

  // ---------------------------------------------------------------------------
  // Pure Offline ISO/IEC 18004 QR Code Generator (Sandboxed — never touches module.exports)
  // ---------------------------------------------------------------------------
  var qrcode = (function () {
    function i(t, r) {
      function a(t, r) {
        g = (function (t) {
          for (var r = new Array(t), e = 0; e < t; e += 1) {
            r[e] = new Array(t);
            for (var n = 0; n < t; n += 1) r[e][n] = null;
          }
          return r;
        })((l = 4 * u + 17));
        e(0, 0);
        e(l - 7, 0);
        e(0, l - 7);
        i();
        o();
        v(t, r);
        if (7 <= u) h(t);
        if (null == n) n = w(u, f, c);
        d(n, r);
      }
      var u = t,
        f = y[r],
        g = null,
        l = 0,
        n = null,
        c = [],
        s = {},
        e = function (t, r) {
          for (var e = -1; e <= 7; e += 1)
            if (!(t + e <= -1 || l <= t + e))
              for (var n = -1; n <= 7; n += 1)
                if (!(r + n <= -1 || l <= r + n))
                  g[t + e][r + n] =
                    (0 <= e && e <= 6 && (0 == n || 6 == n)) ||
                    (0 <= n && n <= 6 && (0 == e || 6 == e)) ||
                    (2 <= e && e <= 4 && 2 <= n && n <= 4);
        },
        o = function () {
          for (var t = 8; t < l - 8; t += 1) if (null == g[t][6]) g[t][6] = t % 2 == 0;
          for (var r = 8; r < l - 8; r += 1) if (null == g[6][r]) g[6][r] = r % 2 == 0;
        },
        i = function () {
          for (var t = B.getPatternPosition(u), r = 0; r < t.length; r += 1)
            for (var e = 0; e < t.length; e += 1) {
              var n = t[r],
                o = t[e];
              if (null == g[n][o])
                for (var i = -2; i <= 2; i += 1)
                  for (var a = -2; a <= 2; a += 1)
                    g[n + i][o + a] = -2 == i || 2 == i || -2 == a || 2 == a || (0 == i && 0 == a);
            }
        },
        h = function (t) {
          for (var r = B.getBCHTypeNumber(u), e = 0; e < 18; e += 1) {
            var n = !t && 1 == ((r >> e) & 1);
            g[Math.floor(e / 3)][(e % 3) + l - 8 - 3] = n;
          }
          for (e = 0; e < 18; e += 1) {
            n = !t && 1 == ((r >> e) & 1);
            g[(e % 3) + l - 8 - 3][Math.floor(e / 3)] = n;
          }
        },
        v = function (t, r) {
          for (var e = (f << 3) | r, n = B.getBCHTypeInfo(e), o = 0; o < 15; o += 1) {
            var i = !t && 1 == ((n >> o) & 1);
            if (o < 6) g[o][8] = i;
            else if (o < 8) g[o + 1][8] = i;
            else g[l - 15 + o][8] = i;
          }
          for (o = 0; o < 15; o += 1) {
            i = !t && 1 == ((n >> o) & 1);
            if (o < 8) g[8][l - o - 1] = i;
            else if (o < 9) g[8][15 - o - 1 + 1] = i;
            else g[8][15 - o - 1] = i;
          }
          g[l - 8][8] = !t;
        },
        d = function (t, r) {
          for (var e = -1, n = l - 1, o = 7, i = 0, a = B.getMaskFunction(r), u = l - 1; 0 < u; u -= 2)
            for (6 == u && (u -= 1); ; ) {
              for (var f = 0; f < 2; f += 1)
                if (null == g[n][u - f]) {
                  var c = !1;
                  if (i < t.length) c = 1 == ((t[i] >>> o) & 1);
                  if (a(n, u - f)) c = !c;
                  g[n][u - f] = c;
                  if (-1 == (o -= 1)) {
                    i += 1;
                    o = 7;
                  }
                }
              if ((n += e) < 0 || l <= n) {
                n -= e;
                e = -e;
                break;
              }
            }
        },
        w = function (t, r, e) {
          for (var n = b.getRSBlocks(t, r), o = M(), i = 0; i < e.length; i += 1) {
            var a = e[i];
            o.put(a.getMode(), 4);
            o.put(a.getLength(), B.getLengthInBits(a.getMode(), t));
            a.write(o);
          }
          var u = 0;
          for (i = 0; i < n.length; i += 1) u += n[i].dataCount;
          if (o.getLengthInBits() > 8 * u) throw 'code length overflow. (' + o.getLengthInBits() + '>' + 8 * u + ')';
          if (o.getLengthInBits() + 4 <= 8 * u) o.put(0, 4);
          for (; o.getLengthInBits() % 8 != 0; ) o.putBit(!1);
          for (; !(o.getLengthInBits() >= 8 * u || (o.put(236, 8), o.getLengthInBits() >= 8 * u)); ) o.put(17, 8);
          return (function (t, r) {
            for (
              var e = 0, n = 0, o = 0, i = new Array(r.length), a = new Array(r.length), u = 0;
              u < r.length;
              u += 1
            ) {
              var f = r[u].dataCount,
                c = r[u].totalCount - f;
              n = Math.max(n, f);
              o = Math.max(o, c);
              i[u] = new Array(f);
              for (var g = 0; g < i[u].length; g += 1) i[u][g] = 255 & t.getBuffer()[g + e];
              e += f;
              var l = B.getErrorCorrectPolynomial(c),
                h = C(i[u], l.getLength() - 1).mod(l);
              a[u] = new Array(l.getLength() - 1);
              for (g = 0; g < a[u].length; g += 1) {
                var s = g + h.getLength() - a[u].length;
                a[u][g] = 0 <= s ? h.getAt(s) : 0;
              }
            }
            var v = 0;
            for (g = 0; g < r.length; g += 1) v += r[g].totalCount;
            var d = new Array(v),
              w = 0;
            for (g = 0; g < n; g += 1)
              for (u = 0; u < r.length; u += 1)
                if (g < i[u].length) {
                  d[w] = i[u][g];
                  w += 1;
                }
            for (g = 0; g < o; g += 1)
              for (u = 0; u < r.length; u += 1)
                if (g < a[u].length) {
                  d[w] = a[u][g];
                  w += 1;
                }
            return d;
          })(o, n);
        };
      s.addData = function (t, r) {
        var e = null;
        switch ((r = r || 'Byte')) {
          case 'Numeric':
            e = x(t);
            break;
          case 'Alphanumeric':
            e = m(t);
            break;
          case 'Byte':
            e = L(t);
            break;
          default:
            throw 'mode:' + r;
        }
        c.push(e);
        n = null;
      };
      s.isDark = function (t, r) {
        if (t < 0 || l <= t || r < 0 || l <= r) throw t + ',' + r;
        return g[t][r];
      };
      s.getModuleCount = function () {
        return l;
      };
      s.make = function () {
        if (u < 1) {
          for (var t = 1; t < 40; t++) {
            for (var r = b.getRSBlocks(t, f), e = M(), n = 0; n < c.length; n++) {
              var o = c[n];
              e.put(o.getMode(), 4);
              e.put(o.getLength(), B.getLengthInBits(o.getMode(), t));
              o.write(e);
            }
            var i = 0;
            for (n = 0; n < r.length; n++) i += r[n].dataCount;
            if (e.getLengthInBits() <= 8 * i) break;
          }
          u = t;
        }
        a(
          !1,
          (function () {
            for (var t = 0, r = 0, e = 0; e < 8; e += 1) {
              a(!0, e);
              var n = B.getLostPoint(s);
              if (0 == e || n < t) {
                t = n;
                r = e;
              }
            }
            return r;
          })()
        );
      };
      return s;
    }
    i.stringToBytes = (i.stringToBytesFuncs = {
      default: function (t) {
        for (var r = [], e = 0; e < t.length; e += 1) {
          var n = t.charCodeAt(e);
          r.push(255 & n);
        }
        return r;
      }
    }).default;
    var r,
      t,
      a = 1,
      u = 2,
      o = 4,
      f = 8,
      y = { L: 1, M: 0, Q: 3, H: 2 },
      e = 0,
      n = 1,
      c = 2,
      g = 3,
      l = 4,
      h = 5,
      s = 6,
      v = 7,
      B =
        ((r = [
          [],
          [6, 18],
          [6, 22],
          [6, 26],
          [6, 30],
          [6, 34],
          [6, 22, 38],
          [6, 24, 42],
          [6, 26, 46],
          [6, 28, 50],
          [6, 30, 54],
          [6, 32, 58],
          [6, 34, 62],
          [6, 26, 46, 66],
          [6, 26, 48, 70],
          [6, 26, 50, 74],
          [6, 30, 54, 78],
          [6, 30, 56, 82],
          [6, 30, 58, 86],
          [6, 34, 62, 90],
          [6, 28, 50, 72, 94],
          [6, 26, 50, 74, 98],
          [6, 30, 54, 78, 102],
          [6, 28, 54, 80, 106],
          [6, 32, 58, 84, 110],
          [6, 30, 58, 86, 114],
          [6, 34, 62, 90, 118],
          [6, 26, 50, 74, 98, 122],
          [6, 30, 54, 78, 102, 126],
          [6, 26, 52, 78, 104, 130],
          [6, 30, 56, 82, 108, 134],
          [6, 34, 60, 86, 112, 138],
          [6, 30, 58, 86, 114, 142],
          [6, 34, 62, 90, 118, 146],
          [6, 30, 54, 78, 102, 126, 150],
          [6, 24, 50, 76, 102, 128, 154],
          [6, 28, 54, 80, 106, 132, 158],
          [6, 32, 58, 84, 110, 136, 162],
          [6, 26, 54, 82, 110, 138, 166],
          [6, 30, 58, 86, 114, 142, 170]
        ]),
        ((t = {}).getBCHTypeInfo = function (t) {
          for (var r = t << 10; 0 <= d(r) - d(1335); ) r ^= 1335 << (d(r) - d(1335));
          return 21522 ^ ((t << 10) | r);
        }),
        (t.getBCHTypeNumber = function (t) {
          for (var r = t << 12; 0 <= d(r) - d(7973); ) r ^= 7973 << (d(r) - d(7973));
          return (t << 12) | r;
        }),
        (t.getPatternPosition = function (t) {
          return r[t - 1];
        }),
        (t.getMaskFunction = function (t) {
          switch (t) {
            case e:
              return function (t, r) { return (t + r) % 2 == 0; };
            case n:
              return function (t) { return t % 2 == 0; };
            case c:
              return function (t, r) { return r % 3 == 0; };
            case g:
              return function (t, r) { return (t + r) % 3 == 0; };
            case l:
              return function (t, r) { return (Math.floor(t / 2) + Math.floor(r / 3)) % 2 == 0; };
            case h:
              return function (t, r) { return ((t * r) % 2) + ((t * r) % 3) == 0; };
            case s:
              return function (t, r) { return (((t * r) % 2) + ((t * r) % 3)) % 2 == 0; };
            case v:
              return function (t, r) { return (((t * r) % 3) + ((t + r) % 2)) % 2 == 0; };
            default:
              throw 'bad maskPattern:' + t;
          }
        }),
        (t.getErrorCorrectPolynomial = function (t) {
          for (var r = C([1], 0), e = 0; e < t; e += 1) r = r.multiply(C([1, w.gexp(e)], 0));
          return r;
        }),
        (t.getLengthInBits = function (t, r) {
          if (1 <= r && r < 10)
            switch (t) {
              case a: return 10;
              case u: return 9;
              case o:
              case f: return 8;
              default: throw 'mode:' + t;
            }
          else if (r < 27)
            switch (t) {
              case a: return 12;
              case u: return 11;
              case o: return 16;
              case f: return 10;
              default: throw 'mode:' + t;
            }
          else {
            if (!(r < 41)) throw 'type:' + r;
            switch (t) {
              case a: return 14;
              case u: return 13;
              case o: return 16;
              case f: return 12;
              default: throw 'mode:' + t;
            }
          }
        }),
        (t.getLostPoint = function (t) {
          for (var r = t.getModuleCount(), e = 0, n = 0; n < r; n += 1)
            for (var o = 0; o < r; o += 1) {
              for (var i = 0, a = t.isDark(n, o), u = -1; u <= 1; u += 1)
                if (!(n + u < 0 || r <= n + u))
                  for (var f = -1; f <= 1; f += 1)
                    if (!(o + f < 0 || r <= o + f || (0 == u && 0 == f)))
                      if (a == t.isDark(n + u, o + f)) i += 1;
              if (5 < i) e += 3 + i - 5;
            }
          for (n = 0; n < r - 1; n += 1)
            for (o = 0; o < r - 1; o += 1) {
              var c = 0;
              if (t.isDark(n, o)) c += 1;
              if (t.isDark(n + 1, o)) c += 1;
              if (t.isDark(n, o + 1)) c += 1;
              if (t.isDark(n + 1, o + 1)) c += 1;
              if (0 == c || 4 == c) e += 3;
            }
          for (n = 0; n < r; n += 1)
            for (o = 0; o < r - 6; o += 1)
              if (
                t.isDark(n, o) &&
                !t.isDark(n, o + 1) &&
                t.isDark(n, o + 2) &&
                t.isDark(n, o + 3) &&
                t.isDark(n, o + 4) &&
                !t.isDark(n, o + 5) &&
                t.isDark(n, o + 6)
              )
                e += 40;
          for (o = 0; o < r; o += 1)
            for (n = 0; n < r - 6; n += 1)
              if (
                t.isDark(n, o) &&
                !t.isDark(n + 1, o) &&
                t.isDark(n + 2, o) &&
                t.isDark(n + 3, o) &&
                t.isDark(n + 4, o) &&
                !t.isDark(n + 5, o) &&
                t.isDark(n + 6, o)
              )
                e += 40;
          var g = 0;
          for (o = 0; o < r; o += 1) for (n = 0; n < r; n += 1) if (t.isDark(n, o)) g += 1;
          return (e += (Math.abs((100 * g) / r / r - 50) / 5) * 10);
        }),
        t);
    function d(t) {
      for (var r = 0; 0 != t; ) {
        r += 1;
        t >>>= 1;
      }
      return r;
    }
    var w = (function () {
      for (var r = new Array(256), e = new Array(256), t = 0; t < 8; t += 1) r[t] = 1 << t;
      for (t = 8; t < 256; t += 1) r[t] = r[t - 4] ^ r[t - 5] ^ r[t - 6] ^ r[t - 8];
      for (t = 0; t < 255; t += 1) e[r[t]] = t;
      return {
        glog: function (t) {
          if (t < 1) throw 'glog(' + t + ')';
          return e[t];
        },
        gexp: function (t) {
          for (; t < 0; ) t += 255;
          for (; 256 <= t; ) t -= 255;
          return r[t];
        }
      };
    })();
    function C(n, o) {
      if (void 0 === n.length) throw n.length + '/' + o;
      var r = (function () {
          for (var t = 0; t < n.length && 0 == n[t]; ) t += 1;
          for (var r = new Array(n.length - t + o), e = 0; e < n.length - t; e += 1) r[e] = n[e + t];
          return r;
        })(),
        i = {
          getAt: function (t) { return r[t]; },
          getLength: function () { return r.length; },
          multiply: function (t) {
            for (var r = new Array(i.getLength() + t.getLength() - 1), e = 0; e < i.getLength(); e += 1)
              for (var n = 0; n < t.getLength(); n += 1)
                r[e + n] ^= w.gexp(w.glog(i.getAt(e)) + w.glog(t.getAt(n)));
            return C(r, 0);
          },
          mod: function (t) {
            if (i.getLength() - t.getLength() < 0) return i;
            for (
              var r = w.glog(i.getAt(0)) - w.glog(t.getAt(0)), e = new Array(i.getLength()), n = 0;
              n < i.getLength();
              n += 1
            )
              e[n] = i.getAt(n);
            for (n = 0; n < t.getLength(); n += 1) e[n] ^= w.gexp(w.glog(t.getAt(n)) + r);
            return C(e, 0).mod(t);
          }
        };
      return i;
    }
    var k,
      A,
      b =
        ((k = [
          [1, 26, 19], [1, 26, 16], [1, 26, 13], [1, 26, 9],
          [1, 44, 34], [1, 44, 28], [1, 44, 22], [1, 44, 16],
          [1, 70, 55], [1, 70, 44], [2, 35, 17], [2, 35, 13],
          [1, 100, 80], [2, 50, 32], [2, 50, 24], [4, 25, 9],
          [1, 134, 108], [2, 67, 43], [2, 33, 15, 2, 34, 16], [2, 33, 11, 2, 34, 12],
          [2, 86, 68], [4, 43, 27], [4, 43, 19], [4, 43, 15],
          [2, 98, 78], [4, 49, 31], [2, 32, 14, 4, 33, 15], [4, 39, 13, 1, 40, 14],
          [2, 121, 97], [2, 60, 38, 2, 61, 39], [4, 40, 18, 2, 41, 19], [4, 40, 14, 2, 41, 15],
          [2, 146, 116], [3, 58, 36, 2, 59, 37], [4, 36, 16, 4, 37, 17], [4, 36, 12, 4, 37, 13],
          [2, 86, 68, 2, 87, 69], [4, 69, 43, 1, 70, 44], [6, 43, 19, 2, 44, 20], [6, 43, 15, 2, 44, 16]
        ]),
        ((A = {}).getRSBlocks = function (t, r) {
          var e = (function (t, r) {
            switch (r) {
              case y.L: return k[4 * (t - 1) + 0];
              case y.M: return k[4 * (t - 1) + 1];
              case y.Q: return k[4 * (t - 1) + 2];
              case y.H: return k[4 * (t - 1) + 3];
              default: return;
            }
          })(t, r);
          if (void 0 === e) throw 'bad rs block @ typeNumber:' + t + '/errorCorrectionLevel:' + r;
          for (var n, o, i = e.length / 3, a = [], u = 0; u < i; u += 1)
            for (var f = e[3 * u + 0], c = e[3 * u + 1], g = e[3 * u + 2], l = 0; l < f; l += 1)
              a.push(((n = g), (o = {}), (o.totalCount = c), (o.dataCount = n), o));
          return a;
        }),
        A),
      M = function () {
        var e = [],
          n = 0,
          o = {
            getBuffer: function () { return e; },
            getAt: function (t) {
              var r = Math.floor(t / 8);
              return 1 == ((e[r] >>> (7 - (t % 8))) & 1);
            },
            put: function (t, r) {
              for (var e = 0; e < r; e += 1) o.putBit(1 == ((t >>> (r - e - 1)) & 1));
            },
            getLengthInBits: function () { return n; },
            putBit: function (t) {
              var r = Math.floor(n / 8);
              if (e.length <= r) e.push(0);
              if (t) e[r] |= 128 >>> n % 8;
              n += 1;
            }
          };
        return o;
      },
      x = function (t) {
        var r = a,
          n = t;
        return {
          getMode: function () { return r; },
          getLength: function () { return n.length; },
          write: function (t) {
            for (var r = n, e = 0; e + 2 < r.length; ) {
              t.put(parseInt(r.substring(e, e + 3), 10), 10);
              e += 3;
            }
            if (e < r.length) {
              if (r.length - e == 1) t.put(parseInt(r.substring(e, e + 1), 10), 4);
              else if (r.length - e == 2) t.put(parseInt(r.substring(e, e + 2), 10), 7);
            }
          }
        };
      },
      m = function (t) {
        var r = u,
          n = t;
        return {
          getMode: function () { return r; },
          getLength: function () { return n.length; },
          write: function (t) {
            for (var r = n, e = 0; e + 1 < r.length; ) {
              t.put(45 * r.charCodeAt(e) + r.charCodeAt(e + 1), 11);
              e += 2;
            }
            if (e < r.length) t.put(r.charCodeAt(e), 6);
          }
        };
      },
      L = function (t) {
        var r = o,
          e = i.stringToBytes(t);
        return {
          getMode: function () { return r; },
          getLength: function () { return e.length; },
          write: function (t) {
            for (var r = 0; r < e.length; r += 1) t.put(e[r], 8);
          }
        };
      };
    return i;
  })();

  function generateQRCode(text) {
    try {
      const qr = qrcode(0, 'M');
      qr.addData(String(text || ''));
      qr.make();
      return qr;
    } catch (e) {
      const qr = qrcode(0, 'L');
      qr.addData(String(text || '').slice(0, 120));
      qr.make();
      return qr;
    }
  }

  function drawQRCodeOnCanvas(ctx, qr, x, y, size, fgCol = '#0F172A', bgCol = '#FFFFFF') {
    if (!ctx || !qr) return;
    const count = qr.getModuleCount();
    const margin = 2;
    const totalCount = count + margin * 2;
    const cellSize = size / totalCount;

    ctx.fillStyle = bgCol;
    ctx.fillRect(x, y, size, size);

    ctx.fillStyle = fgCol;
    for (let r = 0; r < count; r++) {
      for (let c = 0; c < count; c++) {
        if (qr.isDark(r, c)) {
          const cellX = Math.round(x + (c + margin) * cellSize);
          const cellY = Math.round(y + (r + margin) * cellSize);
          const cellW = Math.max(1, Math.ceil(cellSize));
          const cellH = Math.max(1, Math.ceil(cellSize));
          ctx.fillRect(cellX, cellY, cellW, cellH);
        }
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Pure Math & Data Helpers (Multi-Unit Envelope, Multi-Body Mass, Scale Bar)
  // ---------------------------------------------------------------------------
  function getActiveUnitId(explicitUnit) {
    if (typeof explicitUnit === 'string' && explicitUnit.trim()) {
      return explicitUnit.trim().toLowerCase();
    }
    if (typeof window !== 'undefined') {
      if (window.CadStore && typeof window.CadStore.get === 'function') {
        const u = window.CadStore.get('currentUnit');
        if (typeof u === 'string' && u) return u.toLowerCase();
      }
      if (typeof window.currentUnit === 'string' && window.currentUnit) {
        return window.currentUnit.toLowerCase();
      }
    }
    if (typeof currentUnit === 'string' && currentUnit) {
      return currentUnit.toLowerCase();
    }
    return 'mm';
  }

  function convertMmToUnit(mmVal, unitId) {
    const u = getActiveUnitId(unitId);
    const n = Number(mmVal);
    if (!isFinite(n)) return 0;

    if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.convertFromMm === 'function') {
      return window.CadStore.convertFromMm(n, u);
    }
    if (typeof window !== 'undefined' && window.CadState && typeof window.CadState.convertFromMm === 'function') {
      return window.CadState.convertFromMm(n, u);
    }

    const factors = { mm: 1, cm: 0.1, m: 0.001, in: 1 / 25.4, ft: 1 / 304.8 };
    return n * (factors[u] || 1);
  }

  function getUnitDecimals(unitId) {
    const u = getActiveUnitId(unitId);
    if (typeof window !== 'undefined' && window.CadStore && typeof window.CadStore.getUnitMeta === 'function') {
      const meta = window.CadStore.getUnitMeta(u);
      if (meta && typeof meta.decimals === 'number') return meta.decimals;
    }
    const map = { mm: 2, cm: 2, m: 4, in: 3, ft: 4 };
    return map[u] !== undefined ? map[u] : 2;
  }

  /**
   * Formats a bounding box `{ x, y, z }` (in mm) into the active unit (`mm`, `cm`, `m`, `in`, `ft`)
   * using `CadStore.convertFromMm(bb.x, currentUnit)`.
   */
  function formatBoundingEnvelope(bboxMm, unitId) {
    if (!bboxMm || typeof bboxMm.x !== 'number' || typeof bboxMm.y !== 'number' || typeof bboxMm.z !== 'number') {
      return 'Bounding: -';
    }
    const u = getActiveUnitId(unitId);
    const decimals = getUnitDecimals(u);
    const dx = convertMmToUnit(bboxMm.x, u).toFixed(decimals);
    const dy = convertMmToUnit(bboxMm.y, u).toFixed(decimals);
    const dz = convertMmToUnit(bboxMm.z, u).toFixed(decimals);
    return `${dx} × ${dy} × ${dz} ${u}`;
  }

  /**
   * Sums total volume and mass across ALL visible `modelBodies` (fixing the old single-body `.find()` bug).
   */
  function computeAssemblyMassAndMaterial(bodiesInput, physicalPropsInput, options) {
    const opts = (options && typeof options === 'object') ? options : {};
    const bodies = Array.isArray(bodiesInput)
      ? bodiesInput
      : ((typeof window !== 'undefined' && Array.isArray(window.modelBodies))
        ? window.modelBodies
        : (typeof modelBodies !== 'undefined' && Array.isArray(modelBodies) ? modelBodies : []));

    const physProps = physicalPropsInput ||
      ((typeof window !== 'undefined' && window.modelPhysicalProps) ? window.modelPhysicalProps :
        (typeof modelPhysicalProps !== 'undefined' ? modelPhysicalProps : null));

    let defaultDensity = (typeof opts.defaultDensity === 'number' && opts.defaultDensity > 0) ? opts.defaultDensity : 2.70;
    let defaultMaterialName = opts.defaultMaterialName || 'Aluminum 6061-T6';

    if (typeof document !== 'undefined') {
      const activeMatNameEl = document.getElementById('active-mat-name');
      const activeMatDensEl = document.getElementById('active-mat-density');
      if (activeMatNameEl && activeMatNameEl.innerText && activeMatNameEl.innerText.trim()) {
        defaultMaterialName = activeMatNameEl.innerText.trim();
      }
      if (activeMatDensEl && activeMatDensEl.innerText) {
        const parsedDens = parseFloat(activeMatDensEl.innerText);
        if (isFinite(parsedDens) && parsedDens > 0) {
          defaultDensity = parsedDens;
        }
      }
    }

    const visibleBodies = bodies.filter(b => b && !b.isHidden && (!b.mesh || b.mesh.visible !== false));

    let totalVolumeMm3 = 0;
    let totalMassGrams = 0;
    const materialNames = new Set();
    const densitiesUsed = new Set();

    if (visibleBodies.length > 0) {
      for (let i = 0; i < visibleBodies.length; i++) {
        const b = visibleBodies[i];
        const rawVol = (typeof b.volumeMm3 === 'number')
          ? b.volumeMm3
          : ((b.data && typeof b.data.volumeMm3 === 'number')
            ? b.data.volumeMm3
            : (b.mesh && b.mesh.userData && typeof b.mesh.userData.volumeMm3 === 'number'
              ? b.mesh.userData.volumeMm3
              : 0));
        const volMm3 = Math.abs(Number(rawVol) || 0);
        const density = (typeof b.materialDensity === 'number' && b.materialDensity > 0)
          ? b.materialDensity
          : ((b.data && typeof b.data.materialDensity === 'number' && b.data.materialDensity > 0)
            ? b.data.materialDensity
            : defaultDensity);
        const matName = b.materialPreset || b.materialName || (b.data && b.data.materialPreset) || defaultMaterialName;

        materialNames.add(matName);
        densitiesUsed.add(Number(density).toFixed(2));

        totalVolumeMm3 += volMm3;

        if (typeof b.massGrams === 'number' && b.massGrams >= 0) {
          totalMassGrams += b.massGrams;
        } else {
          totalMassGrams += (volMm3 / 1000.0) * density;
        }
      }
    } else if (physProps && typeof physProps.volumeMm3 === 'number' && physProps.volumeMm3 > 0) {
      totalVolumeMm3 = Math.abs(physProps.volumeMm3);
      totalMassGrams = (totalVolumeMm3 / 1000.0) * defaultDensity;
      materialNames.add(defaultMaterialName);
      densitiesUsed.add(defaultDensity.toFixed(2));
    }

    const totalMassKg = totalMassGrams / 1000.0;
    const massLabel = totalMassGrams >= 1000
      ? `${totalMassKg.toFixed(3)} kg`
      : `${totalMassGrams.toFixed(1)} g`;

    let materialLabel = defaultMaterialName;
    if (materialNames.size === 1) {
      const singleMat = Array.from(materialNames)[0];
      const singleDens = Array.from(densitiesUsed)[0] || defaultDensity.toFixed(2);
      materialLabel = `${singleMat} (${singleDens} g/cm³)`;
    } else if (materialNames.size > 1) {
      materialLabel = `Multi-Material (${Array.from(materialNames).join(' + ')})`;
    }

    return {
      visibleBodyCount: visibleBodies.length,
      totalBodyCount: bodies.length || 1,
      totalVolumeMm3,
      totalMassGrams,
      totalMassKg,
      massLabel,
      materialLabel,
      materialNames: Array.from(materialNames),
      summaryLine: `${materialLabel} • ${massLabel}`
    };
  }

  /**
   * Resolves human-readable ISO/industry standard specification string for the active CAD format.
   */
  function resolveCadFormatStandard(fmtInput) {
    const raw = fmtInput ||
      ((typeof window !== 'undefined' && window.activeCadFormat) ? window.activeCadFormat :
        (typeof activeCadFormat !== 'undefined' ? activeCadFormat : 'STEP'));
    const fmt = String(raw || 'STEP').trim().toUpperCase();

    switch (fmt) {
      case 'STEP':
      case 'STP':
        return 'STEP ISO 10303-21';
      case 'IGES':
      case 'IGS':
        return 'IGES 5.3';
      case 'BREP':
        return 'OpenCASCADE B-Rep';
      case 'STL':
        return 'STL Mesh';
      case 'SLDPRT':
      case 'SLDASM':
      case 'SOLIDWORKS':
        return 'SolidWorks';
      case '3MF':
        return '3MF';
      case 'GLTF':
      case 'GLB':
        return 'glTF 2.0';
      case 'OBJ':
        return 'Wavefront OBJ';
      case 'PLY':
        return 'Stanford PLY';
      default:
        return 'STEP ISO 10303-21';
    }
  }

  /**
   * Computes exact target pixel dimensions respecting aspect ratio preset and 4096px WebGL cap.
   */
  function computeTargetDimensions(baseWInput, baseHInput, scaleInput, aspectPresetInput) {
    const baseW = Math.max(100, Number(baseWInput) || (typeof window !== 'undefined' && window.innerWidth) || 1280);
    const baseH = Math.max(100, Number(baseHInput) || (typeof window !== 'undefined' && window.innerHeight) || 800);
    const scale = Math.max(1, Number(scaleInput) || snapExportScale || 2);
    const preset = String(aspectPresetInput !== undefined ? aspectPresetInput : snapAspectRatio).toLowerCase();
    const ratio = ASPECT_RATIOS[preset] || null;

    let frameW = baseW;
    let frameH = baseH;
    if (ratio && isFinite(ratio) && ratio > 0) {
      const viewportRatio = baseW / baseH;
      if (viewportRatio > ratio) {
        frameH = baseH;
        frameW = Math.round(baseH * ratio);
      } else {
        frameW = baseW;
        frameH = Math.round(baseW / ratio);
      }
    }

    let targetW = Math.round(frameW * scale);
    let targetH = Math.round(frameH * scale);

    if (targetW > 4096 || targetH > 4096) {
      const maxDim = Math.max(targetW, targetH);
      const clampFactor = 4096 / maxDim;
      targetW = Math.max(1, Math.round(targetW * clampFactor));
      targetH = Math.max(1, Math.round(targetH * clampFactor));
    }

    return {
      targetW,
      targetH,
      frameW,
      frameH,
      aspectRatio: targetW / targetH,
      aspectLabel: preset === 'free' ? 'Free' : (preset === 'a3' || preset === 'a4' ? 'ISO A3' : preset)
    };
  }

  /**
   * Calculates a calibrated real-world scale bar from the orthographic or perspective camera frustum.
   */
  function computeScaleBarSpec(targetW, targetH, cameraInput, controlsInput, unitIdInput) {
    const w = Math.max(200, Number(targetW) || 1920);
    const h = Math.max(200, Number(targetH) || 1080);
    const cam = cameraInput || (typeof window !== 'undefined' && window.camera) || (typeof camera !== 'undefined' ? camera : null);
    const ctrls = controlsInput || (typeof window !== 'undefined' && window.controls) || (typeof controls !== 'undefined' ? controls : null);
    const unitId = getActiveUnitId(unitIdInput);

    let worldHeightMm = 200;
    if (cam) {
      if (cam.isOrthographicCamera && typeof cam.top === 'number' && typeof cam.bottom === 'number') {
        const zoom = (typeof cam.zoom === 'number' && cam.zoom > 0) ? cam.zoom : 1.0;
        worldHeightMm = Math.abs(cam.top - cam.bottom) / zoom;
      } else {
        let dist = 150;
        if (ctrls && ctrls.target && cam.position && typeof cam.position.distanceTo === 'function') {
          dist = cam.position.distanceTo(ctrls.target);
        } else if (typeof window !== 'undefined' && typeof window.currentModelDistance === 'number' && window.currentModelDistance > 0) {
          dist = window.currentModelDistance;
        } else if (cam.position && typeof cam.position.length === 'function') {
          dist = cam.position.length();
        }
        const fovDeg = (typeof cam.fov === 'number' && cam.fov > 0) ? cam.fov : 45;
        const vFovRad = (fovDeg * Math.PI) / 180;
        worldHeightMm = 2 * Math.max(dist, 1e-3) * Math.tan(vFovRad / 2);
      }
    }

    const mmPerPixel = Math.max(worldHeightMm / h, 1e-6);
    const unitsPerPixel = Math.max(convertMmToUnit(mmPerPixel, unitId), 1e-9);

    const idealPixelWidth = Math.max(90, Math.min(w * 0.18, 320));
    const rawUnits = idealPixelWidth * unitsPerPixel;

    const exponent = Math.floor(Math.log10(rawUnits));
    const magnitude = Math.pow(10, exponent);
    const normalized = rawUnits / magnitude;

    let niceMultiplier = 1;
    if (normalized >= 3.5) niceMultiplier = 5;
    else if (normalized >= 1.6) niceMultiplier = 2;
    else niceMultiplier = 1;

    const niceValue = niceMultiplier * magnitude;
    const pixelLength = Math.round(niceValue / unitsPerPixel);

    let formattedVal;
    if (niceValue >= 1) {
      formattedVal = Number.isInteger(niceValue) ? String(niceValue) : niceValue.toFixed(1);
    } else {
      const dec = Math.min(4, Math.max(1, -exponent));
      formattedVal = niceValue.toFixed(dec);
    }

    return {
      unit: unitId,
      valueInUnits: niceValue,
      valueInMm: niceValue / (convertMmToUnit(1, unitId) || 1),
      pixelLength: Math.max(36, pixelLength),
      mmPerPixel,
      unitsPerPixel,
      label: `${formattedVal} ${unitId}`
    };
  }

  // ---------------------------------------------------------------------------
  // 2D Canvas Technical Overlay Renderers
  // ---------------------------------------------------------------------------
  function drawBlueprintGridBackdrop(ctx, targetW, targetH) {
    if (!ctx) return;
    ctx.save();
    ctx.fillStyle = '#0D1B2A';
    ctx.fillRect(0, 0, targetW, targetH);

    const minorStep = Math.max(20, Math.round(targetW / 64));
    const majorStep = minorStep * 5;

    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(56, 189, 248, 0.08)';
    ctx.beginPath();
    for (let x = 0; x <= targetW; x += minorStep) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, targetH);
    }
    for (let y = 0; y <= targetH; y += minorStep) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(targetW, y + 0.5);
    }
    ctx.stroke();

    ctx.strokeStyle = 'rgba(56, 189, 248, 0.18)';
    ctx.beginPath();
    for (let x = 0; x <= targetW; x += majorStep) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, targetH);
    }
    for (let y = 0; y <= targetH; y += majorStep) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(targetW, y + 0.5);
    }
    ctx.stroke();
    ctx.restore();
  }

  function drawDynamicScaleBar(ctx, targetW, targetH, mode, options) {
    if (!ctx) return null;
    const opts = (options && typeof options === 'object') ? options : {};
    const uiScale = Math.max(targetW / 1280, 1.0);
    const spec = computeScaleBarSpec(targetW, targetH, opts.camera, opts.controls, opts.unit);

    const isLightBg = (mode === 'white');
    const panelBg = isLightBg ? 'rgba(248, 250, 252, 0.94)' : 'rgba(21, 24, 30, 0.92)';
    const borderCol = isLightBg ? '#CBD5E1' : '#262B35';
    const primaryCol = isLightBg ? '#0F172A' : '#F8FAFC';
    const accentCol = '#EA580C';
    const mutedCol = isLightBg ? '#475569' : '#94A3B8';

    const pad = Math.round(24 * uiScale);
    const barW = spec.pixelLength;
    const barH = Math.max(5, Math.round(6 * uiScale));
    const boxW = barW + Math.round(32 * uiScale);
    const boxH = Math.round(42 * uiScale);
    const x0 = pad;
    const y0 = targetH - boxH - pad;

    ctx.save();
    ctx.fillStyle = panelBg;
    ctx.fillRect(x0, y0, boxW, boxH);
    ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));
    ctx.strokeStyle = borderCol;
    ctx.strokeRect(x0, y0, boxW, boxH);

    // Header label + value
    const bx = x0 + Math.round(16 * uiScale);
    const by = y0 + Math.round(26 * uiScale);

    ctx.font = `700 ${Math.round(9.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillStyle = mutedCol;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('SCALE', bx, y0 + Math.round(8 * uiScale));

    ctx.fillStyle = primaryCol;
    ctx.textAlign = 'right';
    ctx.fillText(spec.label, bx + barW, y0 + Math.round(8 * uiScale));

    // Graduated 4-segment technical bar
    const segCount = 4;
    const segW = barW / segCount;
    for (let i = 0; i < segCount; i++) {
      ctx.fillStyle = (i % 2 === 0) ? accentCol : (isLightBg ? '#E2E8F0' : '#323846');
      ctx.fillRect(Math.round(bx + i * segW), by, Math.ceil(segW), barH);
    }

    ctx.strokeStyle = primaryCol;
    ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));
    ctx.strokeRect(bx, by, barW, barH);

    // End datum ticks
    const tickH = Math.round(10 * uiScale);
    ctx.beginPath();
    ctx.moveTo(bx, by - Math.round(2 * uiScale));
    ctx.lineTo(bx, by + barH + Math.round(2 * uiScale));
    ctx.moveTo(bx + barW, by - Math.round(2 * uiScale));
    ctx.lineTo(bx + barW, by + barH + Math.round(2 * uiScale));
    ctx.stroke();

    ctx.restore();
    return spec;
  }

  function drawReviewCalloutBanner(ctx, targetW, targetH, calloutTextInput, mode) {
    if (!ctx) return false;
    const rawText = (calloutTextInput !== undefined && calloutTextInput !== null)
      ? String(calloutTextInput).trim()
      : (snapReviewCalloutText || (typeof document !== 'undefined' && document.getElementById('snap-review-callout')?.value) || '').trim();
    if (!rawText) return false;

    const uiScale = Math.max(targetW / 1280, 1.0);
    const isLightBg = (mode === 'white');
    const panelBg = isLightBg ? '#F8FAFC' : '#15181E';
    const borderCol = isLightBg ? '#CBD5E1' : '#262B35';
    const textCol = isLightBg ? '#0F172A' : '#F8FAFC';
    const accentCol = '#EA580C';

    const pad = Math.round(24 * uiScale);
    const tagW = Math.round(74 * uiScale);
    const fontPx = Math.round(11 * uiScale);
    ctx.save();
    ctx.font = `600 ${fontPx}px "JetBrains Mono", Consolas, sans-serif`;
    const measuredW = typeof ctx.measureText === 'function' ? ctx.measureText(rawText).width : (rawText.length * fontPx * 0.6);
    const boxW = Math.min(targetW - pad * 2, Math.round(tagW + measuredW + 32 * uiScale));
    const boxH = Math.round(32 * uiScale);
    const x0 = pad;
    const y0 = pad;

    ctx.fillStyle = panelBg;
    ctx.fillRect(x0, y0, boxW, boxH);

    ctx.fillStyle = accentCol;
    ctx.fillRect(x0, y0, tagW, boxH);

    ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));
    ctx.strokeStyle = borderCol;
    ctx.strokeRect(x0, y0, boxW, boxH);

    ctx.fillStyle = '#FFFFFF';
    ctx.font = `700 ${Math.round(9.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('REV NOTE', x0 + Math.round(tagW / 2), y0 + Math.round(boxH / 2));

    ctx.fillStyle = textCol;
    ctx.font = `600 ${fontPx}px "Inter", "Segoe UI", sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText(rawText, x0 + tagW + Math.round(12 * uiScale), y0 + Math.round(boxH / 2));

    ctx.restore();
    return true;
  }

  /**
   * Draws the ISO 7200 Engineering Drawing Frame & Structured Title Block (Mode 3)
   * or minimalist QR Badge, or delegates Mode 2 (Review Shot).
   */
  function drawEngineeringTitleBlock(ctx, targetW, targetH, mode, options) {
    if (!ctx) return null;
    const opts = (options && typeof options === 'object') ? options : {};
    const activeTbMode = opts.titleBlockMode || snapTitleBlockMode;

    if (activeTbMode === 'none' || activeTbMode === 'clean' || activeTbMode === 'studio') {
      return null;
    }

    if (activeTbMode === 'review') {
      const scaleSpec = (opts.includeScaleBar !== false && snapExportIncludeScaleBar)
        ? drawDynamicScaleBar(ctx, targetW, targetH, mode, opts)
        : null;
      const drewCallout = drawReviewCalloutBanner(ctx, targetW, targetH, opts.calloutText, mode);
      return { mode: 'review', scaleBar: scaleSpec, drewCallout };
    }

    const uiScale = Math.max(targetW / 1280, 1.0);
    const unitId = getActiveUnitId(opts.unit);

    const rawName = opts.fileName ||
      ((typeof window !== 'undefined' && window.pendingFileName) ? window.pendingFileName :
        (typeof pendingFileName !== 'undefined' && pendingFileName ? pendingFileName : 'CAD_Model'));
    const cleanName = rawName.length > 34 ? rawName.slice(0, 32) + '...' : rawName;
    const dateStr = opts.date || new Date().toISOString().slice(0, 10);

    const physProps = opts.physicalProps ||
      ((typeof window !== 'undefined' && window.modelPhysicalProps) ? window.modelPhysicalProps :
        (typeof modelPhysicalProps !== 'undefined' ? modelPhysicalProps : null));

    const dimStr = (physProps && physProps.bbox)
      ? formatBoundingEnvelope(physProps.bbox, unitId)
      : 'Bounding: -';

    const bodies = opts.bodies ||
      ((typeof window !== 'undefined' && Array.isArray(window.modelBodies)) ? window.modelBodies :
        (typeof modelBodies !== 'undefined' && Array.isArray(modelBodies) ? modelBodies : []));

    const massInfo = computeAssemblyMassAndMaterial(bodies, physProps, opts);
    const visibleCount = massInfo.visibleBodyCount || (bodies.length > 0 ? bodies.length : 1);
    const partCountStr = `${visibleCount} Solid${visibleCount > 1 ? 's' : ''}`;
    const triNum = (physProps && physProps.triangles)
      ? Math.round(physProps.triangles).toLocaleString()
      : '0';
    const topologyStr = `${partCountStr} • ${triNum} Tri`;
    const formatStandard = resolveCadFormatStandard(opts.format);

    const includeQR = (activeTbMode === 'badge') ||
      (opts.includeQR !== undefined ? Boolean(opts.includeQR) : Boolean(snapExportIncludeQR));
    const includeMat = opts.includeMat !== undefined ? Boolean(opts.includeMat) : Boolean(snapExportIncludeMat);

    const customNote = (opts.note !== undefined)
      ? String(opts.note).trim()
      : (snapQrNoteText ||
          (typeof document !== 'undefined' && document.getElementById('snap-qr-note')?.value) ||
          snapReviewCalloutText ||
          (typeof document !== 'undefined' && document.getElementById('snap-review-callout')?.value) ||
          '').trim();

    let qr = null;
    if (includeQR) {
      try {
        let passportText = '';
        if (customNote.startsWith('http://') || customNote.startsWith('https://')) {
          passportText = customNote;
        } else {
          passportText = `PART: ${rawName}\nENV: ${dimStr}\nMASS: ${massInfo.summaryLine}\nSTD: ${formatStandard}`;
          if (customNote) passportText += `\nNOTE: ${customNote}`;
        }
        qr = generateQRCode(passportText);
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[CaptureStudio] QR generation skipped:', err);
        }
      }
    }

    const isLightBg = (mode === 'white');
    const panelBg = isLightBg ? '#F8FAFC' : '#15181E';
    const headerBg = isLightBg ? '#F1F5F9' : '#1C2028';
    const borderCol = isLightBg ? '#94A3B8' : '#323846';
    const frameCol = isLightBg ? '#CBD5E1' : '#262B35';
    const titleCol = isLightBg ? '#0F172A' : '#F8FAFC';
    const valueCol = isLightBg ? '#1E293B' : '#E2E8F0';
    const labelCol = isLightBg ? '#64748B' : '#94A3B8';
    const accentCol = '#EA580C';

    ctx.save();
    ctx.lineWidth = Math.max(1, Math.round(1 * uiScale));

    // Legacy Opt-In Badge Mode
    if (activeTbMode === 'badge') {
      const badgeSize = Math.round(108 * uiScale);
      const pad = Math.round(20 * uiScale);
      const bx = targetW - badgeSize - pad;
      const by = targetH - badgeSize - pad;

      ctx.fillStyle = panelBg;
      ctx.fillRect(bx, by, badgeSize, badgeSize);
      ctx.strokeStyle = borderCol;
      ctx.strokeRect(bx, by, badgeSize, badgeSize);

      if (qr) {
        const qrSize = Math.round(78 * uiScale);
        const qx = bx + Math.round((badgeSize - qrSize) / 2);
        const qy = by + Math.round(8 * uiScale);
        drawQRCodeOnCanvas(ctx, qr, qx, qy, qrSize, '#0F172A', '#FFFFFF');

        ctx.fillStyle = accentCol;
        ctx.font = `700 ${Math.round(8 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText('ISO PASSPORT', bx + Math.round(badgeSize / 2), qy + qrSize + Math.round(5 * uiScale));
      }

      ctx.restore();
      return { mode: 'badge', formatStandard, dimStr, massInfo };
    }

    // Mode 3: ISO 7200 Engineering Drawing Frame & Structured Title Block
    const frameMargin = Math.round(16 * uiScale);
    const frameW = targetW - frameMargin * 2;
    const frameH = targetH - frameMargin * 2;

    // Outer 1px ISO Drawing Sheet Border
    ctx.strokeStyle = frameCol;
    ctx.strokeRect(frameMargin, frameMargin, frameW, frameH);

    // Optional Dynamic Scale Bar in bottom-left inside ISO frame
    if (opts.includeScaleBar !== false && snapExportIncludeScaleBar) {
      drawDynamicScaleBar(ctx, targetW, targetH, mode, opts);
    }

    // Optional Top-Left Callout Banner if present
    if (customNote && !customNote.startsWith('http')) {
      drawReviewCalloutBanner(ctx, targetW, targetH, customNote, mode);
    }

    // Structured ISO 7200 Title Block anchored to bottom-right corner of drawing frame
    const qrColW = (includeQR && qr) ? Math.round(104 * uiScale) : 0;
    const mainGridW = Math.round(440 * uiScale);
    const tbW = mainGridW + qrColW;
    const rowH = Math.round(32 * uiScale);
    const headerH = Math.round(24 * uiScale);
    const tbH = headerH + rowH * 3;
    const tbX = frameMargin + frameW - tbW;
    const tbY = frameMargin + frameH - tbH;

    // Solid matte background for title block
    ctx.fillStyle = panelBg;
    ctx.fillRect(tbX, tbY, tbW, tbH);

    // Top Header Band
    ctx.fillStyle = headerBg;
    ctx.fillRect(tbX, tbY, tbW, headerH);

    // Left Technical Orange Datum Accent Strip (3px)
    ctx.fillStyle = accentCol;
    ctx.fillRect(tbX, tbY, Math.max(2, Math.round(3 * uiScale)), headerH);

    // Outer Title Block Border (1px hairline)
    ctx.strokeStyle = borderCol;
    ctx.strokeRect(tbX, tbY, tbW, tbH);

    // Internal Horizontal Row Dividers
    const r1Y = tbY + headerH;
    const r2Y = r1Y + rowH;
    const r3Y = r2Y + rowH;

    ctx.beginPath();
    ctx.moveTo(tbX, r1Y);
    ctx.lineTo(tbX + tbW, r1Y);
    ctx.moveTo(tbX, r2Y);
    ctx.lineTo(tbX + mainGridW, r2Y);
    ctx.moveTo(tbX, r3Y);
    ctx.lineTo(tbX + mainGridW, r3Y);

    // Internal Vertical Column Divider (splits mainGridW into 56% / 44%)
    const colSplitX = tbX + Math.round(mainGridW * 0.56);
    ctx.moveTo(colSplitX, r1Y);
    ctx.lineTo(colSplitX, tbY + tbH);

    if (qrColW > 0) {
      const qrSplitX = tbX + mainGridW;
      ctx.moveTo(qrSplitX, r1Y);
      ctx.lineTo(qrSplitX, tbY + tbH);
    }
    ctx.stroke();

    // Header Band Typography
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillStyle = accentCol;
    ctx.font = `700 ${Math.round(9 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillText('ISO 7200 TECHNICAL SPECIFICATION SHEET', tbX + Math.round(10 * uiScale), tbY + Math.round(headerH / 2));

    ctx.textAlign = 'right';
    ctx.fillStyle = labelCol;
    ctx.font = `600 ${Math.round(8.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
    ctx.fillText(`UNITS: ${unitId.toUpperCase()}`, tbX + tbW - Math.round(8 * uiScale), tbY + Math.round(headerH / 2));

    // Helper to render structured ISO cell (top micro-label + bottom tabular value)
    const drawCell = (cellX, cellY, cellW, label, value, isAccentValue) => {
      const padX = Math.round(8 * uiScale);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillStyle = labelCol;
      ctx.font = `700 ${Math.round(7.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
      ctx.fillText(label, cellX + padX, cellY + Math.round(4 * uiScale));

      ctx.fillStyle = isAccentValue ? accentCol : valueCol;
      ctx.font = `600 ${Math.round(10 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
      let valStr = String(value || '-');
      const maxChars = Math.max(12, Math.floor((cellW - padX * 2) / (6.2 * uiScale)));
      if (valStr.length > maxChars) {
        valStr = valStr.slice(0, maxChars - 2) + '..';
      }
      ctx.fillText(valStr, cellX + padX, cellY + Math.round(15 * uiScale));
    };

    const col1W = colSplitX - tbX;
    const col2W = (tbX + mainGridW) - colSplitX;

    // Row 1: Part / Assembly Title | Format Standard
    drawCell(tbX, r1Y, col1W, 'PART / ASSEMBLY', cleanName, false);
    drawCell(colSplitX, r1Y, col2W, 'FORMAT STANDARD', formatStandard, false);

    // Row 2: Bounding Envelope (L x W x H) | Topology & Solids
    drawCell(tbX, r2Y, col1W, `BOUNDING ENVELOPE (${unitId.toUpperCase()})`, dimStr, true);
    drawCell(colSplitX, r2Y, col2W, 'TOPOLOGY / SOLIDS', topologyStr, false);

    // Row 3: Total Assembly Mass & Material | Date & Revision
    const massCellText = includeMat ? massInfo.summaryLine : 'Mass omitted';
    const revText = customNote && !customNote.startsWith('http')
      ? `${dateStr} • ${customNote}`
      : `${dateStr} • REV 3.0`;
    drawCell(tbX, r3Y, col1W, 'TOTAL ASSEMBLY MASS & MATERIAL', massCellText, false);
    drawCell(colSplitX, r3Y, col2W, 'DATE / REVISION', revText, false);

    // Opt-In Monochrome QR Cell inside Title Block Grid
    if (qrColW > 0 && qr) {
      const qrBoxX = tbX + mainGridW;
      const qrBoxY = r1Y;
      const qrBoxH = rowH * 3;
      const qrSize = Math.round(Math.min(qrColW - 16 * uiScale, qrBoxH - 20 * uiScale));
      const qx = qrBoxX + Math.round((qrColW - qrSize) / 2);
      const qy = qrBoxY + Math.round(6 * uiScale);

      drawQRCodeOnCanvas(ctx, qr, qx, qy, qrSize, '#0F172A', '#FFFFFF');

      ctx.fillStyle = labelCol;
      ctx.font = `700 ${Math.round(7 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('PLM / PASSPORT', qrBoxX + Math.round(qrColW / 2), qy + qrSize + Math.round(3 * uiScale));
    }

    ctx.restore();
    return {
      mode: 'spec_sheet',
      partName: cleanName,
      dimStr,
      topologyStr,
      formatStandard,
      massInfo,
      includeQR: Boolean(qrColW > 0 && qr)
    };
  }

  // ---------------------------------------------------------------------------
  // 4-Up Multi-View Contact Sheet Renderer (2x2 Grid: Iso + Front + Top + Right)
  // ---------------------------------------------------------------------------
  function renderFourViewContactSheetToCanvas(compCtx, targetW, targetH, sceneObj, cameraObj, rendererObj, controlsObj, mode) {
    const ThreeLib = (typeof window !== 'undefined' && window.THREE) ? window.THREE : (typeof THREE !== 'undefined' ? THREE : null);
    if (!compCtx || !ThreeLib || !sceneObj || !cameraObj || !rendererObj) return false;

    const halfW = Math.floor(targetW / 2);
    const halfH = Math.floor(targetH / 2);
    const center = (controlsObj && controlsObj.target) ? controlsObj.target.clone() : new ThreeLib.Vector3(0, 0, 0);
    const dist = (cameraObj.position && typeof cameraObj.position.distanceTo === 'function')
      ? Math.max(cameraObj.position.distanceTo(center), 10)
      : 100;

    const views = [
      { label: 'FRONT', x: 0, y: 0, dir: new ThreeLib.Vector3(0, 0, 1), up: new ThreeLib.Vector3(0, 1, 0) },
      { label: 'RIGHT', x: halfW, y: 0, dir: new ThreeLib.Vector3(1, 0, 0), up: new ThreeLib.Vector3(0, 1, 0) },
      { label: 'TOP', x: 0, y: halfH, dir: new ThreeLib.Vector3(0, 1, 0), up: new ThreeLib.Vector3(0, 0, -1) },
      { label: 'ISOMETRIC', x: halfW, y: halfH, dir: new ThreeLib.Vector3(1, 0.85, 1).normalize(), up: new ThreeLib.Vector3(0, 1, 0) }
    ];

    rendererObj.setPixelRatio(1);
    rendererObj.setSize(halfW, halfH, false);
    if (cameraObj.isOrthographicCamera && cameraObj.userData && cameraObj.userData.baseHalfH) {
      const hH = cameraObj.userData.baseHalfH;
      const asp = halfW / halfH;
      cameraObj.left = -hH * asp;
      cameraObj.right = hH * asp;
      cameraObj.top = hH;
      cameraObj.bottom = -hH;
    } else {
      cameraObj.aspect = halfW / halfH;
    }
    cameraObj.updateProjectionMatrix();

    const uiScale = Math.max(targetW / 1280, 1.0);
    const isLightBg = (mode === 'white');

    for (let i = 0; i < views.length; i++) {
      const v = views[i];
      cameraObj.position.copy(center).add(v.dir.clone().multiplyScalar(dist));
      cameraObj.up.copy(v.up);
      cameraObj.lookAt(center);
      if (controlsObj && typeof controlsObj.update === 'function') {
        controlsObj.target.copy(center);
        controlsObj.update();
      }
      rendererObj.render(sceneObj, cameraObj);
      compCtx.drawImage(rendererObj.domElement, v.x, v.y, halfW, halfH);

      // Quadrant designation tag
      compCtx.save();
      const tagPad = Math.round(22 * uiScale);
      const tagX = v.x + tagPad;
      const tagY = v.y + tagPad;
      compCtx.fillStyle = isLightBg ? 'rgba(241, 245, 249, 0.92)' : 'rgba(21, 24, 30, 0.90)';
      compCtx.strokeStyle = isLightBg ? '#CBD5E1' : '#262B35';
      compCtx.lineWidth = 1;
      const tw = Math.round(78 * uiScale);
      const th = Math.round(20 * uiScale);
      compCtx.fillRect(tagX, tagY, tw, th);
      compCtx.strokeRect(tagX, tagY, tw, th);
      compCtx.fillStyle = '#EA580C';
      compCtx.font = `700 ${Math.round(8.5 * uiScale)}px "JetBrains Mono", Consolas, monospace`;
      compCtx.textAlign = 'center';
      compCtx.textBaseline = 'middle';
      compCtx.fillText(v.label, tagX + Math.round(tw / 2), tagY + Math.round(th / 2));
      compCtx.restore();
    }

    // Hairline quadrant cross dividers
    compCtx.save();
    compCtx.strokeStyle = isLightBg ? '#CBD5E1' : '#262B35';
    compCtx.lineWidth = Math.max(1, Math.round(1 * uiScale));
    compCtx.beginPath();
    compCtx.moveTo(halfW + 0.5, 0);
    compCtx.lineTo(halfW + 0.5, targetH);
    compCtx.moveTo(0, halfH + 0.5);
    compCtx.lineTo(targetW, halfH + 0.5);
    compCtx.stroke();
    compCtx.restore();

    return true;
  }

  // ---------------------------------------------------------------------------
  // Auto-Frame with 15% Margin & Live Safe-Frame Viewfinder
  // ---------------------------------------------------------------------------
  function autoFrameModel(paddingFraction = 0.15) {
    const ThreeLib = (typeof window !== 'undefined' && window.THREE) ? window.THREE : (typeof THREE !== 'undefined' ? THREE : null);
    const grp = (typeof window !== 'undefined' && window.modelGroup) ? window.modelGroup : (typeof modelGroup !== 'undefined' ? modelGroup : null);
    const cam = (typeof window !== 'undefined' && window.camera) ? window.camera : (typeof camera !== 'undefined' ? camera : null);
    const ctrls = (typeof window !== 'undefined' && window.controls) ? window.controls : (typeof controls !== 'undefined' ? controls : null);

    if (!ThreeLib || !grp || !cam) return false;
    const box = new ThreeLib.Box3().setFromObject(grp);
    if (box.isEmpty()) return false;

    const paddingMultiplier = 1 / Math.max(0.2, 1 - Math.max(0, Math.min(0.45, Number(paddingFraction) || 0.15)));
    const center = box.getCenter(new ThreeLib.Vector3());
    const sphere = new ThreeLib.Sphere();
    box.getBoundingSphere(sphere);
    const radius = Math.max(sphere.radius, 1.0);

    const dims = computeTargetDimensions();
    const aspect = Math.max(0.1, dims.aspectRatio || 1.0);
    const fov = (cam.fov && cam.fov > 0) ? cam.fov : 45;
    const vFovRad = (fov * Math.PI) / 180;
    const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * aspect);

    const distV = radius / Math.sin(vFovRad / 2);
    const distH = radius / Math.sin(hFovRad / 2);
    const safeDistance = Math.max(distV, distH, 10) * paddingMultiplier;

    const currentTarget = (ctrls && ctrls.target) ? ctrls.target.clone() : center;
    const viewDir = cam.position.clone().sub(currentTarget);
    if (viewDir.lengthSq() < 1e-5) {
      viewDir.set(1, 0.85, 1);
    }
    viewDir.normalize();

    const newPos = center.clone().add(viewDir.multiplyScalar(safeDistance));
    cam.position.copy(newPos);
    cam.lookAt(center);

    if (cam.isOrthographicCamera) {
      const vpAspect = (typeof window !== 'undefined' && window.innerWidth && window.innerHeight)
        ? (window.innerWidth / window.innerHeight)
        : aspect;
      const halfH = safeDistance * Math.tan(vFovRad / 2);
      const halfW = halfH * vpAspect;
      cam.left = -halfW;
      cam.right = halfW;
      cam.top = halfH;
      cam.bottom = -halfH;
      cam.zoom = 1.0;
      cam.userData = Object.assign({}, cam.userData, { baseHalfH: halfH, baseDistance: safeDistance });
    }
    cam.updateProjectionMatrix();

    if (ctrls) {
      ctrls.target.copy(center);
      if (typeof ctrls.update === 'function') ctrls.update();
    }

    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast('Auto-Framed model with 15% studio margin');
    }
    return true;
  }

  function updateViewfinderOverlay() {
    if (typeof document === 'undefined') return;
    const dims = computeTargetDimensions();
    const resStr = `${dims.targetW} × ${dims.targetH} px`;

    const resPill = document.getElementById('snap-live-res-readout');
    if (resPill) resPill.innerText = resStr;

    const frameReadout = document.getElementById('capture-frame-readout');
    if (frameReadout) {
      frameReadout.innerText = `${resStr} • ${dims.aspectLabel.toUpperCase()}`;
    }

    const safeFrame = document.getElementById('capture-safe-frame');
    const overlay = document.getElementById('capture-viewfinder-overlay');
    if (!safeFrame || !overlay) return;

    const ratio = ASPECT_RATIOS[snapAspectRatio];
    if (!ratio) {
      safeFrame.style.width = '100%';
      safeFrame.style.height = '100%';
    } else {
      const availW = Math.max(200, ((typeof window !== 'undefined' && window.innerWidth) || 1024) - (isSnapshotActive ? 410 : 48));
      const availH = Math.max(200, ((typeof window !== 'undefined' && window.innerHeight) || 768) - 120);
      let boxW = availW;
      let boxH = Math.round(boxW / ratio);
      if (boxH > availH) {
        boxH = availH;
        boxW = Math.round(boxH * ratio);
      }
      safeFrame.style.width = `${boxW}px`;
      safeFrame.style.height = `${boxH}px`;
    }
  }

  function onCaptureStudioVisibilityChanged(isOpen) {
    isSnapshotActive = Boolean(isOpen);
    if (typeof document === 'undefined') return;
    const overlay = document.getElementById('capture-viewfinder-overlay');
    if (overlay) {
      overlay.style.display = isSnapshotActive ? 'flex' : 'none';
      overlay.setAttribute('aria-hidden', isSnapshotActive ? 'false' : 'true');
    }
    if (isSnapshotActive) {
      updateViewfinderOverlay();
    }
  }

  // ---------------------------------------------------------------------------
  // Reliability-First Export Execution (Guaranteed try / finally Restoration)
  // ---------------------------------------------------------------------------
  async function executeEngineeringExport(destination = 'clipboard', targetPath = '', overrideOptions = null) {
    const opts = (overrideOptions && typeof overrideOptions === 'object') ? overrideOptions : {};
    const exportMode = opts.mode || snapExportMode;
    const exportScale = opts.scale || snapExportScale;
    const exportTbMode = opts.titleBlockMode || snapTitleBlockMode;
    const exportAspect = opts.aspectRatio || snapAspectRatio;
    const exportFormatKey = String(opts.format || snapExportFormat || 'png').toLowerCase();
    const formatMeta = FORMAT_MIME_MAP[exportFormatKey] || FORMAT_MIME_MAP.png;
    const includeShadow = opts.includeShadow !== undefined ? Boolean(opts.includeShadow) : Boolean(snapExportIncludeShadow);
    const includeDims = opts.includeDims !== undefined ? Boolean(opts.includeDims) : Boolean(snapExportIncludeDims);
    const use4View = opts.fourView !== undefined ? Boolean(opts.fourView) : Boolean(snapExport4View && (exportTbMode === 'full' || exportTbMode === 'spec_sheet'));

    const copyLabel = (typeof document !== 'undefined') ? document.getElementById('snap-copy-label') : null;
    const origCopyText = copyLabel ? copyLabel.innerText : 'Copy Image';
    if (destination === 'clipboard' && copyLabel) {
      copyLabel.innerText = 'Rendering...';
    }

    const sceneObj = opts.scene || (typeof window !== 'undefined' && window.scene) || (typeof scene !== 'undefined' ? scene : null);
    const cameraObj = opts.camera || (typeof window !== 'undefined' && window.camera) || (typeof camera !== 'undefined' ? camera : null);
    const rendererObj = opts.renderer || (typeof window !== 'undefined' && window.renderer) || (typeof renderer !== 'undefined' ? renderer : null);
    const controlsObj = opts.controls || (typeof window !== 'undefined' && window.controls) || (typeof controls !== 'undefined' ? controls : null);
    const ThreeLib = opts.THREE || (typeof window !== 'undefined' && window.THREE) || (typeof THREE !== 'undefined' ? THREE : null);

    const gridObj = opts.gridHelper !== undefined ? opts.gridHelper : ((typeof window !== 'undefined' && window.gridHelper) || (typeof gridHelper !== 'undefined' ? gridHelper : null));
    const snapIndObj = opts.snapIndicator !== undefined ? opts.snapIndicator : ((typeof window !== 'undefined' && window.snapIndicator) || (typeof snapIndicator !== 'undefined' ? snapIndicator : null));
    const hoverEdgeObj = opts.hoverEdgeMesh !== undefined ? opts.hoverEdgeMesh : ((typeof window !== 'undefined' && window.hoverEdgeMesh) || (typeof hoverEdgeMesh !== 'undefined' ? hoverEdgeMesh : null));
    const measureGrpObj = opts.measureGroup !== undefined ? opts.measureGroup : ((typeof window !== 'undefined' && window.measureGroup) || (typeof measureGroup !== 'undefined' ? measureGroup : null));
    const shadowMeshObj = opts.contactShadowMesh !== undefined ? opts.contactShadowMesh : ((typeof window !== 'undefined' && window.contactShadowMesh) || (typeof contactShadowMesh !== 'undefined' ? contactShadowMesh : null));
    const shadowMatObj = opts.contactShadowMaterial !== undefined ? opts.contactShadowMaterial : ((typeof window !== 'undefined' && window.contactShadowMaterial) || (typeof contactShadowMaterial !== 'undefined' ? contactShadowMaterial : null));
    const secGizmoObj = opts.sectionGizmoMesh !== undefined ? opts.sectionGizmoMesh : ((typeof window !== 'undefined' && window.sectionGizmoMesh) || (typeof sectionGizmoMesh !== 'undefined' ? sectionGizmoMesh : null));

    if (!sceneObj || !cameraObj || !rendererObj) {
      if (copyLabel) copyLabel.innerText = origCopyText;
      throw new Error('Viewport renderer or scene is not initialized');
    }

    const origW = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : 1280;
    const origH = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 800;
    const { targetW, targetH } = computeTargetDimensions(origW, origH, exportScale, exportAspect);

    // 1. Capture complete immutable state snapshot BEFORE any mutation
    const prevBg = sceneObj.background;
    const prevPixelRatio = (typeof rendererObj.getPixelRatio === 'function')
      ? rendererObj.getPixelRatio()
      : ((typeof window !== 'undefined' && window.devicePixelRatio) || 1);
    const prevClearColor = (ThreeLib && typeof ThreeLib.Color === 'function') ? new ThreeLib.Color() : { r: 0, g: 0, b: 0 };
    if (typeof rendererObj.getClearColor === 'function') {
      rendererObj.getClearColor(prevClearColor);
    }
    const prevClearAlpha = (typeof rendererObj.getClearAlpha === 'function') ? rendererObj.getClearAlpha() : 1;

    const prevCamAspect = cameraObj.aspect;
    const prevCamLeft = cameraObj.left;
    const prevCamRight = cameraObj.right;
    const prevCamTop = cameraObj.top;
    const prevCamBottom = cameraObj.bottom;
    const prevCamZoom = cameraObj.zoom;
    const prevCamPos = (cameraObj.position && typeof cameraObj.position.clone === 'function') ? cameraObj.position.clone() : null;
    const prevCamQuat = (cameraObj.quaternion && typeof cameraObj.quaternion.clone === 'function') ? cameraObj.quaternion.clone() : null;
    const prevCamUp = (cameraObj.up && typeof cameraObj.up.clone === 'function') ? cameraObj.up.clone() : null;
    const prevTarget = (controlsObj && controlsObj.target && typeof controlsObj.target.clone === 'function') ? controlsObj.target.clone() : null;

    const prevGridVisible = gridObj ? gridObj.visible : false;
    const prevSnapVisible = snapIndObj ? snapIndObj.visible : false;
    const prevHoverVisible = hoverEdgeObj ? hoverEdgeObj.visible : false;
    const prevMeasureVisible = measureGrpObj ? measureGrpObj.visible : false;
    const prevShadowVisible = shadowMeshObj ? shadowMeshObj.visible : false;
    const prevShadowOpacity = shadowMatObj ? shadowMatObj.opacity : 0.30;
    const prevSecGizmoVisible = secGizmoObj ? secGizmoObj.visible : false;

    let dataUrl = null;

    try {
      // 2. Configure scene & gizmos for clean engineering capture
      if (gridObj) gridObj.visible = false;
      if (snapIndObj) snapIndObj.visible = false;
      if (hoverEdgeObj) hoverEdgeObj.visible = false;
      if (secGizmoObj) secGizmoObj.visible = false;
      if (measureGrpObj) {
        measureGrpObj.visible = (exportTbMode === 'none' || exportTbMode === 'studio' || exportTbMode === 'clean')
          ? false
          : includeDims;
      }

      const effectiveBackdrop = (exportFormatKey === 'jpeg' || exportFormatKey === 'jpg') && exportMode === 'transparent'
        ? 'dark'
        : exportMode;

      if (shadowMeshObj && shadowMatObj) {
        if (!includeShadow || effectiveBackdrop === 'transparent') {
          shadowMeshObj.visible = false;
        } else {
          shadowMeshObj.visible = true;
          shadowMatObj.opacity = effectiveBackdrop === 'white' ? 0.24 : 0.50;
        }
      }

      if (effectiveBackdrop === 'transparent' || effectiveBackdrop === 'blueprint') {
        sceneObj.background = null;
        if (typeof rendererObj.setClearColor === 'function') rendererObj.setClearColor(0x000000, 0);
      } else if (effectiveBackdrop === 'white') {
        if (ThreeLib) sceneObj.background = new ThreeLib.Color(0xFFFFFF);
        if (typeof rendererObj.setClearColor === 'function') rendererObj.setClearColor(0xFFFFFF, 1);
      } else {
        if (ThreeLib) sceneObj.background = new ThreeLib.Color(0x111317);
        if (typeof rendererObj.setClearColor === 'function') rendererObj.setClearColor(0x111317, 1);
      }

      // 3. Create 2D composite canvas
      const compCanvas = (opts.createCanvas && typeof opts.createCanvas === 'function')
        ? opts.createCanvas(targetW, targetH)
        : document.createElement('canvas');
      compCanvas.width = targetW;
      compCanvas.height = targetH;
      const ctx = compCanvas.getContext('2d');

      if (effectiveBackdrop === 'blueprint') {
        drawBlueprintGridBackdrop(ctx, targetW, targetH);
      }

      // 4. Render either 4-Up Multi-View Contact Sheet or Single Supersampled View
      if (use4View) {
        renderFourViewContactSheetToCanvas(ctx, targetW, targetH, sceneObj, cameraObj, rendererObj, controlsObj, effectiveBackdrop);
      } else {
        if (typeof rendererObj.setPixelRatio === 'function') rendererObj.setPixelRatio(1);
        if (typeof rendererObj.setSize === 'function') rendererObj.setSize(targetW, targetH, false);

        const targetAspect = targetW / targetH;
        if (cameraObj.isOrthographicCamera && cameraObj.userData && cameraObj.userData.baseHalfH) {
          const halfH = cameraObj.userData.baseHalfH;
          cameraObj.left = -halfH * targetAspect;
          cameraObj.right = halfH * targetAspect;
          cameraObj.top = halfH;
          cameraObj.bottom = -halfH;
        } else {
          cameraObj.aspect = targetAspect;
        }
        if (typeof cameraObj.updateProjectionMatrix === 'function') {
          cameraObj.updateProjectionMatrix();
        }

        if (typeof window !== 'undefined' && typeof window.updateScreenSpaceAnnotations === 'function' && includeDims) {
          window.updateScreenSpaceAnnotations();
        }

        rendererObj.render(sceneObj, cameraObj);
        ctx.drawImage(rendererObj.domElement, 0, 0, targetW, targetH);
      }

      // 5. Composite Mode Overlays (Mode 1: none, Mode 2: Review Shot, Mode 3: ISO 7200 Spec Sheet)
      if (exportTbMode !== 'none' && exportTbMode !== 'clean' && exportTbMode !== 'studio') {
        drawEngineeringTitleBlock(ctx, targetW, targetH, effectiveBackdrop, Object.assign({}, opts, {
          titleBlockMode: exportTbMode,
          camera: cameraObj,
          controls: controlsObj
        }));
      }

      dataUrl = (formatMeta.quality !== undefined)
        ? compCanvas.toDataURL(formatMeta.mime, formatMeta.quality)
        : compCanvas.toDataURL(formatMeta.mime);

      // 6. Dispatch to destination
      const rawFileName = (typeof window !== 'undefined' && window.pendingFileName)
        ? window.pendingFileName
        : (typeof pendingFileName !== 'undefined' && pendingFileName ? pendingFileName : 'CAD_Model');
      const baseName = rawFileName.replace(/\.[^/.]+$/, '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
      const dateStr = new Date().toISOString().slice(0, 10);
      const modeTag = (exportTbMode === 'none' || exportTbMode === 'studio' || exportTbMode === 'clean')
        ? 'studio'
        : (exportTbMode === 'review' ? 'review' : 'iso7200');
      const defaultName = `${baseName}_${modeTag}_${targetW}x${targetH}_${dateStr}.${formatMeta.ext}`;

      if (destination === 'clipboard') {
        if (typeof window !== 'undefined' && window.chrome && window.chrome.webview) {
          window.chrome.webview.postMessage({
            type: 'COPY_SNAPSHOT_CLIPBOARD',
            action: 'COPY_SNAPSHOT_CLIPBOARD',
            data: dataUrl
          });
        }

        if (typeof compCanvas.toBlob === 'function' && typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem !== 'undefined') {
          compCanvas.toBlob((blob) => {
            if (blob) {
              navigator.clipboard.write([new ClipboardItem({ [formatMeta.mime]: blob })]).catch((clipErr) => {
                if (typeof console !== 'undefined' && typeof console.warn === 'function') {
                  console.warn('[CaptureStudio] Browser clipboard write fallback:', clipErr);
                }
              });
            }
          }, formatMeta.mime);
        }

        if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
          window.showToast(`Copied ${targetW}×${targetH} ${modeTag.toUpperCase()} render to Clipboard`);
        }
        if (copyLabel) {
          copyLabel.innerText = 'Copied! ✓';
          setTimeout(() => {
            if (copyLabel) copyLabel.innerText = origCopyText;
          }, 1800);
        }
      } else if (destination === 'test' || destination === 'memory') {
        // Pure in-memory return
      } else {
        if (typeof window !== 'undefined' && window.chrome && window.chrome.webview) {
          window.chrome.webview.postMessage({
            type: 'SAVE_SNAPSHOT',
            action: 'SAVE_SNAPSHOT',
            format: formatMeta.ext,
            data: dataUrl,
            defaultName: defaultName,
            targetPath: targetPath || ''
          });
        } else if (typeof document !== 'undefined') {
          const a = document.createElement('a');
          a.href = dataUrl;
          a.download = defaultName;
          if (document.body) {
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
          }
          if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
            window.showToast('Saved: ' + defaultName);
          }
        }
      }

      return dataUrl;
    } finally {
      // 7. Guaranteed 100% restoration of scene, camera, renderer & gizmos even if render or toDataURL throws
      sceneObj.background = prevBg;
      if (typeof rendererObj.setClearColor === 'function') {
        rendererObj.setClearColor(prevClearColor, prevClearAlpha);
      }
      if (gridObj) gridObj.visible = prevGridVisible;
      if (snapIndObj) snapIndObj.visible = prevSnapVisible;
      if (hoverEdgeObj) hoverEdgeObj.visible = prevHoverVisible;
      if (secGizmoObj) secGizmoObj.visible = prevSecGizmoVisible;
      if (measureGrpObj) measureGrpObj.visible = prevMeasureVisible;
      if (shadowMeshObj && shadowMatObj) {
        shadowMeshObj.visible = prevShadowVisible;
        shadowMatObj.opacity = prevShadowOpacity;
      }

      if (prevCamPos && cameraObj.position && typeof cameraObj.position.copy === 'function') {
        cameraObj.position.copy(prevCamPos);
      }
      if (prevCamQuat && cameraObj.quaternion && typeof cameraObj.quaternion.copy === 'function') {
        cameraObj.quaternion.copy(prevCamQuat);
      }
      if (prevCamUp && cameraObj.up && typeof cameraObj.up.copy === 'function') {
        cameraObj.up.copy(prevCamUp);
      }
      if (prevTarget && controlsObj && controlsObj.target && typeof controlsObj.target.copy === 'function') {
        controlsObj.target.copy(prevTarget);
        if (typeof controlsObj.update === 'function') controlsObj.update();
      }

      cameraObj.aspect = prevCamAspect;
      if (cameraObj.isOrthographicCamera) {
        cameraObj.left = prevCamLeft;
        cameraObj.right = prevCamRight;
        cameraObj.top = prevCamTop;
        cameraObj.bottom = prevCamBottom;
        cameraObj.zoom = prevCamZoom;
      }
      if (typeof cameraObj.updateProjectionMatrix === 'function') {
        cameraObj.updateProjectionMatrix();
      }

      if (typeof rendererObj.setPixelRatio === 'function') {
        rendererObj.setPixelRatio(prevPixelRatio);
      }
      if (typeof rendererObj.setSize === 'function') {
        rendererObj.setSize(origW, origH);
      }
      if (typeof window !== 'undefined' && typeof window.updateScreenSpaceAnnotations === 'function') {
        window.updateScreenSpaceAnnotations();
      }
      try {
        rendererObj.render(sceneObj, cameraObj);
      } catch (restoreRenderErr) {
        // Ignore re-render error during failure recovery so original error or state restoration is preserved
      }
      if (copyLabel && copyLabel.innerText === 'Rendering...') {
        copyLabel.innerText = origCopyText;
      }
    }
  }

  /**
   * Ctrl+Shift+C Quick Copy: Copies a clean 2x Studio Render directly to clipboard even when Capture Studio is closed.
   */
  async function quickCopyStudioRender() {
    return executeEngineeringExport('clipboard', '', {
      titleBlockMode: 'none',
      scale: 2,
      fourView: false
    });
  }

  // ---------------------------------------------------------------------------
  // State Persistence & UI Synchronization
  // ---------------------------------------------------------------------------
  function initSnapshotSystem() {
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        const savedMode = localStorage.getItem('stepviewer_snap_mode');
        if (savedMode) snapExportMode = savedMode;
        const savedScale = localStorage.getItem('stepviewer_snap_scale');
        if (savedScale) snapExportScale = parseInt(savedScale, 10) || 2;
        const savedTb = localStorage.getItem('stepviewer_snap_tb');
        if (savedTb) snapTitleBlockMode = savedTb;
        const savedAspect = localStorage.getItem('stepviewer_snap_aspect');
        if (savedAspect && ASPECT_RATIOS[savedAspect] !== undefined) snapAspectRatio = savedAspect;
        const savedFormat = localStorage.getItem('stepviewer_snap_format');
        if (savedFormat && FORMAT_MIME_MAP[savedFormat]) snapExportFormat = savedFormat;
        const savedQR = localStorage.getItem('stepviewer_snap_qr');
        if (savedQR !== null) snapExportIncludeQR = (savedQR === 'true');
        const savedMat = localStorage.getItem('stepviewer_snap_mat');
        if (savedMat !== null) snapExportIncludeMat = (savedMat === 'true');
        const savedShadow = localStorage.getItem('stepviewer_snap_shadow');
        if (savedShadow !== null) snapExportIncludeShadow = (savedShadow === 'true');
        const savedDims = localStorage.getItem('stepviewer_snap_dims');
        if (savedDims !== null) snapExportIncludeDims = (savedDims === 'true');
        const savedScaleBar = localStorage.getItem('stepviewer_snap_scalebar');
        if (savedScaleBar !== null) snapExportIncludeScaleBar = (savedScaleBar === 'true');
        const saved4View = localStorage.getItem('stepviewer_snap_4view');
        if (saved4View !== null) snapExport4View = (saved4View === 'true');
      }
    } catch (err) {
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[CaptureStudio] Storage init skipped:', err);
      }
    }

    updateSnapshotUIFromState();
  }

  function updateSnapshotUIFromState() {
    if (typeof document === 'undefined') return;

    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.snap-mode-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-mode') === snapExportMode);
      });
      document.querySelectorAll('.snap-res-btn').forEach(btn => {
        btn.classList.toggle('active', parseInt(btn.getAttribute('data-scale'), 10) === snapExportScale);
      });
      document.querySelectorAll('.snap-tb-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-tb') === snapTitleBlockMode);
      });
      document.querySelectorAll('.snap-aspect-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-aspect') === snapAspectRatio);
      });
      document.querySelectorAll('.snap-format-btn').forEach(btn => {
        btn.classList.toggle('active', btn.getAttribute('data-format') === snapExportFormat);
      });
    }

    const qrBox = document.getElementById('snap-opt-qr');
    if (qrBox) qrBox.checked = snapExportIncludeQR;
    const matBox = document.getElementById('snap-opt-mat');
    if (matBox) matBox.checked = snapExportIncludeMat;
    const shadowBox = document.getElementById('snap-opt-shadow');
    if (shadowBox) shadowBox.checked = snapExportIncludeShadow;
    const dimsBox = document.getElementById('snap-opt-dims');
    if (dimsBox) dimsBox.checked = snapExportIncludeDims;
    const scaleBarBox = document.getElementById('snap-opt-scalebar');
    if (scaleBarBox) scaleBarBox.checked = snapExportIncludeScaleBar;
    const fourViewBox = document.getElementById('snap-opt-4view');
    if (fourViewBox) fourViewBox.checked = snapExport4View;

    const isSpecSheet = (snapTitleBlockMode === 'full' || snapTitleBlockMode === 'spec_sheet');
    const isReview = (snapTitleBlockMode === 'review');

    const rowQR = document.getElementById('row-opt-qr');
    if (rowQR) rowQR.style.display = isSpecSheet ? 'flex' : 'none';

    const row4View = document.getElementById('row-opt-4view');
    if (row4View) row4View.style.display = isSpecSheet ? 'flex' : 'none';

    const rowMat = document.getElementById('row-opt-mat');
    if (rowMat) rowMat.style.display = isSpecSheet ? 'flex' : 'none';

    const rowScaleBar = document.getElementById('row-opt-scalebar');
    if (rowScaleBar) rowScaleBar.style.display = (isReview || isSpecSheet) ? 'flex' : 'none';

    const calloutContainer = document.getElementById('snap-review-callout-container');
    if (calloutContainer) {
      calloutContainer.style.display = (isReview || isSpecSheet) ? 'flex' : 'none';
    }

    const customQRContainer = document.getElementById('snap-qr-custom-container');
    if (customQRContainer) {
      const showQR = (snapTitleBlockMode === 'badge') || (isSpecSheet && snapExportIncludeQR);
      customQRContainer.style.display = showQR ? 'flex' : 'none';
    }

    updateViewfinderOverlay();
  }

  function toggleSnapshotModal(enable) {
    if (typeof window !== 'undefined' && window.WorkbenchUI && typeof window.WorkbenchUI.toggleDrawer === 'function') {
      if (enable === true) {
        window.WorkbenchUI.openDrawer('export');
      } else if (enable === false) {
        if (window.WorkbenchUI.getActiveTab?.() === 'export') {
          window.WorkbenchUI.closeDrawer();
        }
      } else {
        window.WorkbenchUI.toggleDrawer('export');
      }
      return;
    }
    isSnapshotActive = (enable !== undefined) ? enable : !isSnapshotActive;
    if (typeof document !== 'undefined') {
      const panel = document.getElementById('snapshot-panel');
      const btn = document.getElementById('btn-snapshot');
      if (isSnapshotActive) {
        initSnapshotSystem();
        if (panel) panel.style.display = 'flex';
        if (btn) btn.classList.add('active');
      } else {
        if (panel) panel.style.display = 'none';
        if (btn) btn.classList.remove('active');
      }
    }
    onCaptureStudioVisibilityChanged(isSnapshotActive);
  }

  function setupSnapshotListeners() {
    if (typeof document === 'undefined') return;

    const btnCloseSnap = document.getElementById('btn-close-snapshot');
    if (btnCloseSnap) {
      btnCloseSnap.addEventListener('click', () => {
        if (typeof window !== 'undefined' && window.WorkbenchUI?.closeDrawer) window.WorkbenchUI.closeDrawer();
        else toggleSnapshotModal(false);
      });
    }

    const saveLocal = (k, v) => {
      try {
        if (typeof localStorage !== 'undefined' && localStorage) localStorage.setItem(k, String(v));
      } catch (err) {
        if (typeof console !== 'undefined' && typeof console.warn === 'function') {
          console.warn('[CaptureStudio] LocalStorage write skipped:', err);
        }
      }
    };

    if (typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.snap-mode-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const mode = btn.getAttribute('data-mode');
          if (mode) {
            snapExportMode = mode;
            saveLocal('stepviewer_snap_mode', mode);
            updateSnapshotUIFromState();
          }
        });
      });

      document.querySelectorAll('.snap-res-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const sc = parseInt(btn.getAttribute('data-scale'), 10);
          if (sc) {
            snapExportScale = sc;
            saveLocal('stepviewer_snap_scale', sc);
            updateSnapshotUIFromState();
          }
        });
      });

      document.querySelectorAll('.snap-aspect-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const asp = btn.getAttribute('data-aspect');
          if (asp && ASPECT_RATIOS[asp] !== undefined) {
            snapAspectRatio = asp;
            saveLocal('stepviewer_snap_aspect', asp);
            updateSnapshotUIFromState();
          }
        });
      });

      document.querySelectorAll('.snap-format-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const fmt = btn.getAttribute('data-format');
          if (fmt && FORMAT_MIME_MAP[fmt]) {
            snapExportFormat = fmt;
            saveLocal('stepviewer_snap_format', fmt);
            updateSnapshotUIFromState();
          }
        });
      });

      document.querySelectorAll('.snap-angle-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const angle = btn.getAttribute('data-angle');
          const viewId = 'btn-view-' + angle;
          const viewBtn = document.getElementById(viewId);
          if (viewBtn && typeof viewBtn.click === 'function') {
            viewBtn.click();
          }
          document.querySelectorAll('.snap-angle-btn').forEach(b => {
            b.classList.toggle('active', b === btn);
          });
        });
      });

      document.querySelectorAll('.snap-tb-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const tb = btn.getAttribute('data-tb');
          if (tb) {
            snapTitleBlockMode = tb;
            saveLocal('stepviewer_snap_tb', tb);
            updateSnapshotUIFromState();
          }
        });
      });
    }

    const btnAutoFrame = document.getElementById('snap-btn-autoframe');
    if (btnAutoFrame) {
      btnAutoFrame.addEventListener('click', () => autoFrameModel(0.15));
    }

    const optQR = document.getElementById('snap-opt-qr');
    if (optQR) {
      optQR.addEventListener('change', () => {
        snapExportIncludeQR = optQR.checked;
        saveLocal('stepviewer_snap_qr', optQR.checked);
        updateSnapshotUIFromState();
      });
    }

    const optMat = document.getElementById('snap-opt-mat');
    if (optMat) {
      optMat.addEventListener('change', () => {
        snapExportIncludeMat = optMat.checked;
        saveLocal('stepviewer_snap_mat', optMat.checked);
      });
    }

    const optShadow = document.getElementById('snap-opt-shadow');
    if (optShadow) {
      optShadow.addEventListener('change', () => {
        snapExportIncludeShadow = optShadow.checked;
        saveLocal('stepviewer_snap_shadow', optShadow.checked);
        const shadowMesh = (typeof window !== 'undefined' && window.contactShadowMesh) || (typeof contactShadowMesh !== 'undefined' ? contactShadowMesh : null);
        if (shadowMesh) shadowMesh.visible = snapExportIncludeShadow;
      });
    }

    const optDims = document.getElementById('snap-opt-dims');
    if (optDims) {
      optDims.addEventListener('change', () => {
        snapExportIncludeDims = optDims.checked;
        saveLocal('stepviewer_snap_dims', optDims.checked);
      });
    }

    const optScaleBar = document.getElementById('snap-opt-scalebar');
    if (optScaleBar) {
      optScaleBar.addEventListener('change', () => {
        snapExportIncludeScaleBar = optScaleBar.checked;
        saveLocal('stepviewer_snap_scalebar', optScaleBar.checked);
      });
    }

    const opt4View = document.getElementById('snap-opt-4view');
    if (opt4View) {
      opt4View.addEventListener('change', () => {
        snapExport4View = opt4View.checked;
        saveLocal('stepviewer_snap_4view', opt4View.checked);
      });
    }

    const calloutInput = document.getElementById('snap-review-callout');
    if (calloutInput) {
      calloutInput.addEventListener('input', () => {
        snapReviewCalloutText = calloutInput.value;
      });
    }

    const qrNoteInput = document.getElementById('snap-qr-note');
    if (qrNoteInput) {
      qrNoteInput.addEventListener('input', () => {
        snapQrNoteText = qrNoteInput.value;
        saveLocal('stepviewer_snap_note', qrNoteInput.value);
      });
    }

    const btnSnapCopy = document.getElementById('snap-btn-copy');
    if (btnSnapCopy) {
      btnSnapCopy.addEventListener('click', () => {
        executeEngineeringExport('clipboard');
      });
    }

    const btnSnapSave = document.getElementById('snap-btn-save');
    if (btnSnapSave) {
      btnSnapSave.addEventListener('click', () => {
        executeEngineeringExport('file');
      });
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('resize', () => {
        if (isSnapshotActive) updateViewfinderOverlay();
      });
    }

    initSnapshotSystem();
  }

  const SnapshotEngine = {
    init: initSnapshotSystem,
    setupListeners: setupSnapshotListeners,
    toggleModal: toggleSnapshotModal,
    executeEngineeringExport,
    quickCopyStudioRender,
    drawEngineeringTitleBlock,
    drawDynamicScaleBar,
    drawReviewCalloutBanner,
    formatBoundingEnvelope,
    computeAssemblyMassAndMaterial,
    resolveCadFormatStandard,
    computeTargetDimensions,
    computeScaleBarSpec,
    autoFrameModel,
    updateViewfinderOverlay,
    onCaptureStudioVisibilityChanged,
    generateQRCode,
    drawQRCodeOnCanvas,
    getState: () => ({
      isSnapshotActive,
      snapExportMode,
      snapExportScale,
      snapTitleBlockMode,
      snapAspectRatio,
      snapExportFormat,
      snapExportIncludeQR,
      snapExportIncludeMat,
      snapExportIncludeShadow,
      snapExportIncludeDims,
      snapExportIncludeScaleBar,
      snapExport4View
    }),
    setState: (partial) => {
      if (!partial || typeof partial !== 'object') return;
      if (partial.snapExportMode !== undefined) snapExportMode = partial.snapExportMode;
      if (partial.snapExportScale !== undefined) snapExportScale = partial.snapExportScale;
      if (partial.snapTitleBlockMode !== undefined) snapTitleBlockMode = partial.snapTitleBlockMode;
      if (partial.snapAspectRatio !== undefined) snapAspectRatio = partial.snapAspectRatio;
      if (partial.snapExportFormat !== undefined) snapExportFormat = partial.snapExportFormat;
      if (partial.snapExportIncludeQR !== undefined) snapExportIncludeQR = Boolean(partial.snapExportIncludeQR);
      if (partial.snapExportIncludeMat !== undefined) snapExportIncludeMat = Boolean(partial.snapExportIncludeMat);
      if (partial.snapExportIncludeShadow !== undefined) snapExportIncludeShadow = Boolean(partial.snapExportIncludeShadow);
      if (partial.snapExportIncludeDims !== undefined) snapExportIncludeDims = Boolean(partial.snapExportIncludeDims);
      if (partial.snapExportIncludeScaleBar !== undefined) snapExportIncludeScaleBar = Boolean(partial.snapExportIncludeScaleBar);
      if (partial.snapExport4View !== undefined) snapExport4View = Boolean(partial.snapExport4View);
      updateSnapshotUIFromState();
    }
  };

  if (typeof window !== 'undefined') {
    window.SnapshotEngine = SnapshotEngine;
    window.CaptureStudio = SnapshotEngine;
    window.drawEngineeringTitleBlock = drawEngineeringTitleBlock;
    window.executeEngineeringExport = executeEngineeringExport;
    window.toggleSnapshotPanel = toggleSnapshotModal;
    window.toggleSnapshotModal = toggleSnapshotModal;
    window.initSnapshotSystem = initSnapshotSystem;
    window.setupSnapshotListeners = setupSnapshotListeners;
  } else if (rootScope) {
    rootScope.SnapshotEngine = SnapshotEngine;
    rootScope.CaptureStudio = SnapshotEngine;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SnapshotEngine;
  }
})(typeof self !== 'undefined' ? self : this);

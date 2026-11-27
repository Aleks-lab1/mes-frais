// Remplaçant de test de UTIF.js (même interface : decode / decodeImage / toRGBA8), limité aux TIFF non compressés.
(function () {
  function rd(view, le) {
    return {
      u16: (o) => view.getUint16(o, le),
      u32: (o) => view.getUint32(o, le),
    };
  }
  const UTIF = {
    decode: function (buf) {
      const view = new DataView(buf);
      const le = view.getUint16(0) === 0x4949;
      const r = rd(view, le);
      const ifds = [];
      let off = r.u32(4);
      while (off) {
        const n = r.u16(off);
        const ifd = {};
        for (let i = 0; i < n; i++) {
          const e = off + 2 + i * 12;
          const tag = r.u16(e);
          const type = r.u16(e + 2);
          const count = r.u32(e + 4);
          const size = type === 3 ? 2 : 4;
          const valOff = count * size > 4 ? r.u32(e + 8) : e + 8;
          const vals = [];
          for (let k = 0; k < count; k++) vals.push(size === 2 ? r.u16(valOff + k * 2) : r.u32(valOff + k * 4));
          ifd['t' + tag] = vals;
        }
        ifds.push(ifd);
        off = r.u32(off + 2 + n * 12);
      }
      window.__utifCalls = (window.__utifCalls || 0) + 1;
      return ifds;
    },
    decodeImage: function (buf, ifd) {
      if ((ifd.t259 || [1])[0] !== 1) throw new Error('mock: seulement non compressé');
      ifd.width = ifd.t256[0];
      ifd.height = ifd.t257[0];
      const bytes = new Uint8Array(buf);
      const out = new Uint8Array(ifd.t279.reduce((a, b) => a + b, 0));
      let p = 0;
      ifd.t273.forEach((o, i) => {
        out.set(bytes.subarray(o, o + ifd.t279[i]), p);
        p += ifd.t279[i];
      });
      ifd.data = out;
    },
    toRGBA8: function (ifd) {
      const spp = (ifd.t277 || [1])[0];
      const n = ifd.width * ifd.height;
      const rgba = new Uint8Array(n * 4);
      for (let i = 0; i < n; i++) {
        const v = ifd.data;
        rgba[i * 4] = v[i * spp];
        rgba[i * 4 + 1] = v[i * spp + (spp > 1 ? 1 : 0)];
        rgba[i * 4 + 2] = v[i * spp + (spp > 2 ? 2 : 0)];
        rgba[i * 4 + 3] = 255;
      }
      return rgba;
    },
  };
  window.UTIF = UTIF;
})();

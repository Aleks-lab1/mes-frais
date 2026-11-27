// Remplaçant de test de Tesseract.js 5 (même interface) : la reconnaissance est faite par le serveur de test.
(function () {
  window.__tessCalls = 0;
  window.Tesseract = {
    PSM: { SINGLE_COLUMN: '4' },
    createWorker: async function (lang, oem, opts) {
      if (lang !== 'fra' || oem !== 1) throw new Error('createWorker: paramètres inattendus ' + lang + ' ' + oem);
      const logger = (opts && opts.logger) || function () {};
      logger({ status: 'loading tesseract core', progress: 0.5 });
      logger({ status: 'loading language traineddata', progress: 1 });
      let params = {};
      return {
        setParameters: async function (p) {
          params = Object.assign({}, params, p);
          window.__tessParams = params;
        },
        recognize: async function (image) {
          window.__tessCalls++;
          if (!(image instanceof Blob)) throw new Error('recognize: Blob attendu');
          logger({ status: 'recognizing text', progress: 0.2 });
          const res = await fetch('/__ocr?psm=' + (params.tessedit_pageseg_mode || '3'), { method: 'POST', body: image });
          const data = await res.json();
          logger({ status: 'recognizing text', progress: 1 });
          return { data: data };
        },
        terminate: async function () {},
      };
    },
  };
})();

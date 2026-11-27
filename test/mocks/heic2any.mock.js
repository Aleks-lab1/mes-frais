// Remplaçant de test de heic2any : renvoie la photo de test convertie en JPEG.
window.heic2any = async function (opts) {
  if (!opts || !(opts.blob instanceof Blob) || opts.toType !== 'image/jpeg') throw new Error('heic2any: paramètres inattendus');
  window.__heicCalls = (window.__heicCalls || 0) + 1;
  const res = await fetch('/__fixtures/restaurant.jpg');
  return await res.blob();
};

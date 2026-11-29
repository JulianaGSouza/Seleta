// Worker da IA: calcula um "embedding" (vetor que resume a imagem) para cada miniatura.
// Modelo DINOv2-small quantizado (~25 MB), baixado do Hugging Face só na primeira vez e guardado
// no cache do navegador. Roda fora da tela principal para o app não travar.
const LIB = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2/dist/transformers.min.js';
const MODEL = 'Xenova/dinov2-small';

let extractor = null;
let RawImage = null;

async function init() {
  const T = await import(LIB);
  RawImage = T.RawImage;
  T.env.allowLocalModels = false;
  const files = {};
  extractor = await T.pipeline('image-feature-extraction', MODEL, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: (e) => {
      if (e.status === 'progress' && e.total) {
        files[e.file] = { loaded: e.loaded, total: e.total };
        let loaded = 0, total = 0;
        for (const f of Object.values(files)) { loaded += f.loaded; total += f.total; }
        postMessage({ type: 'download', loaded, total });
      }
    },
  });
  postMessage({ type: 'ready' });
}

// vetor CLS normalizado e quantizado para Int8 (384 bytes por foto)
function toInt8(data, dim) {
  let max = 0;
  for (let i = 0; i < dim; i++) max = Math.max(max, Math.abs(data[i]));
  const q = new Int8Array(dim);
  if (max) for (let i = 0; i < dim; i++) q[i] = Math.round((data[i] / max) * 127);
  return q;
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'init') {
    try { await init(); } catch (err) { postMessage({ type: 'fail', error: String(err?.message || err) }); }
  } else if (m.type === 'embed') {
    try {
      const img = await RawImage.fromBlob(m.blob);
      const out = await extractor(img); // [1, 1 + patches, 384]; o primeiro é o token CLS
      const dim = out.dims[out.dims.length - 1];
      const q = toInt8(out.data, dim);
      postMessage({ type: 'emb', id: m.id, emb: q }, [q.buffer]);
    } catch (err) {
      postMessage({ type: 'emb', id: m.id, error: String(err?.message || err) });
    }
  }
};

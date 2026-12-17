// Modelli Whisper e varianti: condiviso tra l'app (download) e il motore (caricamento),
// così "Prepara offline" scarica esattamente i file che il motore userà.
export const HF = 'https://huggingface.co';
export const CACHE_NAME = 'transformers-cache'; // la stessa memoria usata dal motore

export const MODELS = {
  turbo: {
    id: 'onnx-community/whisper-large-v3-turbo',
    // Sui telefoni prima la versione compressa a 4 bit (circa un terzo della memoria), poi la fp16.
    webgpu: (f16, mobile) => !f16 ? [] : mobile
      ? [{ encoder_model: 'q4f16', decoder_model_merged: 'q4f16' }, { encoder_model: 'fp16', decoder_model_merged: 'q4f16' }]
      : [{ encoder_model: 'fp16', decoder_model_merged: 'q4' }, { encoder_model: 'q4f16', decoder_model_merged: 'q4f16' }],
    wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' },
  },
  small: {
    id: 'onnx-community/whisper-small',
    webgpu: (f16) => [{ encoder_model: f16 ? 'fp16' : 'fp32', decoder_model_merged: 'q4' }],
    wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' },
  },
  base: {
    id: 'onnx-community/whisper-base',
    webgpu: () => [{ encoder_model: 'fp32', decoder_model_merged: 'q4' }],
    wasm: { encoder_model: 'q8', decoder_model_merged: 'q8' },
  },
};
export const ORDER = ['turbo', 'small', 'base'];

/** Combinazioni da provare in ordine: GPU (variante più adatta), processore, poi modelli più leggeri. */
export function attempts(key, gpu, allowWasmTurbo, mobile) {
  const list = [];
  for (const k of ORDER.slice(ORDER.indexOf(key))) {
    const m = MODELS[k];
    if (gpu.webgpu) for (const dtype of m.webgpu(gpu.f16, mobile)) list.push({ key: k, device: 'webgpu', dtype });
    if (k !== 'turbo' || allowWasmTurbo) list.push({ key: k, device: 'wasm', dtype: m.wasm });
  }
  return list;
}

// Suffisso dei file ONNX per ogni precisione (convenzione di Transformers.js).
const SUFFIX = { fp32: '', fp16: '_fp16', q8: '_quantized', int8: '_int8', uint8: '_uint8', q4: '_q4', q4f16: '_q4f16', bnb4: '_bnb4' };

export const fileUrl = (id, file) => `${HF}/${id}/resolve/main/${file}`;

/** Elenco dei file necessari per una combinazione modello + precisione. */
export async function requiredFiles(attempt) {
  const { id } = MODELS[attempt.key];
  const wanted = Object.entries(attempt.dtype).map(([part, dt]) => `onnx/${part}${SUFFIX[dt] ?? ''}.onnx`);
  try {
    const r = await fetch(`${HF}/api/models/${id}`, { mode: 'cors' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const all = (await r.json()).siblings.map((s) => s.rfilename);
    const json = all.filter((f) => !f.includes('/') && f.endsWith('.json'));
    // il file del modello più gli eventuali pezzi di dati esterni (…onnx_data, …onnx_data_1)
    const onnx = all.filter((f) => wanted.some((w) => f === w || f.startsWith(w + '_data')));
    if (!onnx.length) throw new Error('file del modello non trovati');
    return [...json, ...onnx];
  } catch (_) {
    return ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json', ...wanted];
  }
}

// Loadscribe – motore di trascrizione (Whisper) che gira nel dispositivo.
// Usa la scheda video (WebGPU) quando c'è, altrimenti il processore (WASM multi-thread).
import { pipeline, env } from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@3';
import { MODELS, attempts } from './models.js';

env.allowLocalModels = false;
env.useBrowserCache = true; // i modelli restano salvati: dopo il primo download funziona offline
try {
  env.backends.onnx.wasm.numThreads = self.crossOriginIsolated
    ? Math.min(8, Math.max(2, (navigator.hardwareConcurrency || 4) - 1))
    : 1;
} catch (_) { /* versione senza questa opzione */ }

let asr = null;
let loaded = null; // { key, device }

async function gpuInfo() {
  try {
    if (!self.navigator?.gpu) return { webgpu: false, f16: false };
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return { webgpu: false, f16: false };
    return { webgpu: true, f16: adapter.features.has('shader-f16') };
  } catch (_) {
    return { webgpu: false, f16: false };
  }
}

async function load({ key, allowWasmTurbo, mobile }) {
  if (asr && loaded?.key === key) return loaded;
  const gpu = await gpuInfo();
  let lastErr = null;
  for (const a of attempts(key, gpu, allowWasmTurbo, mobile)) {
    try {
      const variant = typeof a.dtype === 'string' ? a.dtype : `${a.dtype.encoder_model}/${a.dtype.decoder_model_merged}`;
      postMessage({ type: 'status', text: `Carico il modello ${a.key} (${a.device === 'webgpu' ? 'scheda video' : 'processore'}, ${variant})…` });
      if (asr) { try { await asr.dispose(); } catch (_) {} asr = null; }
      asr = await pipeline('automatic-speech-recognition', MODELS[a.key].id, {
        device: a.device,
        dtype: a.dtype,
        progress_callback: (p) => {
          if (p.status === 'progress' && p.total) {
            postMessage({ type: 'download', file: p.file, loaded: p.loaded, total: p.total });
          }
        },
      });
      // Riscaldamento: compila i kernel della GPU subito, così la prima parte non è lenta.
      await asr(new Float32Array(16000), { language: 'it', task: 'transcribe' });
      loaded = { key: a.key, device: a.device, variant, requested: key, threads: env.backends?.onnx?.wasm?.numThreads ?? 1 };
      return loaded;
    } catch (e) {
      lastErr = e;
      postMessage({ type: 'status', text: `Modello ${a.key} su ${a.device} non disponibile (${String(e?.message || e).slice(0, 200)}), provo un'alternativa…` });
    }
  }
  throw new Error('Impossibile caricare il motore di trascrizione: ' + (lastErr?.message || lastErr));
}

async function transcribe({ audio, language }) {
  const short = audio.length <= 30 * 16000;
  const opts = { task: 'transcribe', return_timestamps: true };
  // Blocchi fino a 30 s: Whisper li elabora in un colpo solo, senza tagli e ricuciture.
  if (!short) { opts.chunk_length_s = 30; opts.stride_length_s = 5; }
  if (language) opts.language = language;
  const out = await asr(audio, opts);
  const dur = audio.length / 16000;
  let chunks = (out.chunks || []).map((c) => ({
    start: Math.min(c.timestamp?.[0] ?? 0, dur),
    end: Math.min(c.timestamp?.[1] ?? dur, dur),
    text: (c.text || '').trim(),
  })).filter((c) => c.text);
  // Se i segmenti hanno perso del testo rispetto al testo completo, uso il testo completo.
  const joined = chunks.map((c) => c.text).join(' ');
  if (out.text?.trim() && out.text.trim().length > joined.length * 1.15) {
    chunks = [{ start: 0, end: dur, text: out.text.trim() }];
  }
  if (!chunks.length && out.text?.trim()) chunks.push({ start: 0, end: dur, text: out.text.trim() });
  return chunks;
}

self.onmessage = async (ev) => {
  const { id, type } = ev.data;
  try {
    let result;
    if (type === 'load') result = await load(ev.data);
    else if (type === 'transcribe') result = await transcribe(ev.data);
    else if (type === 'gpu') result = await gpuInfo();
    else throw new Error('Comando sconosciuto: ' + type);
    postMessage({ id, ok: true, result });
  } catch (e) {
    postMessage({ id, ok: false, error: String(e?.message || e) });
  }
};

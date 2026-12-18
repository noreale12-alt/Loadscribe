// Loadscribe – interfaccia e flusso di lavoro.
import { FORMATS, exportFile, exportZip, cleanSegments, paragraphs, fullText, ts, applyConfidence } from './exporters.js';
import * as store from './store.js';
import { attempts, requiredFiles, fileUrl, MODELS, CACHE_NAME } from './models.js';
const BRIDGE_LATEST = 5;
import { sniffFormat, parseMp4, canDecode, decodeMp4Audio } from './mp4audio.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const SR = 16000;
const IS_ANDROID = /Android/i.test(navigator.userAgent);

/* ------------------------------------------------------------------ Registro */
const LOG_KEY = 'loadscribe-log';
const LOG_MAX = 400;
let logLines = [];
try { logLines = JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch (_) {}
function log(level, ...parts) {
  const msg = parts.map((p) => (p instanceof Error ? `${p.name}: ${p.message}${p.stack ? '\n' + p.stack.split('\n').slice(1, 4).join('\n') : ''}`
    : typeof p === 'object' ? JSON.stringify(p) : String(p))).join(' ');
  const line = `${new Date().toLocaleTimeString('it-IT')} [${level}] ${msg}`;
  logLines.push(line);
  if (logLines.length > LOG_MAX) logLines = logLines.slice(-LOG_MAX);
  try { localStorage.setItem(LOG_KEY, JSON.stringify(logLines)); } catch (_) {}
  (level === 'ERRORE' ? console.error : console.log)('[Loadscribe]', line);
}
const logInfo = (...p) => log('info', ...p);
const logError = (...p) => log('ERRORE', ...p);
window.addEventListener('error', (e) => logError('Errore pagina:', e.message, `${e.filename || ''}:${e.lineno || ''}`));
window.addEventListener('unhandledrejection', (e) => logError('Promessa non gestita:', e.reason));

function deviceReport() {
  return [
    `Loadscribe – registro del ${new Date().toLocaleString('it-IT')}`,
    `Browser: ${navigator.userAgent}`,
    `Scheda video (WebGPU): ${gpu.webgpu ? 'sì' : 'no'} · 16 bit: ${gpu.f16 ? 'sì' : 'no'}`,
    `Multi-thread: ${self.crossOriginIsolated ? 'sì' : 'no'} · core: ${navigator.hardwareConcurrency || '?'} · RAM: ${navigator.deviceMemory ? navigator.deviceMemory + ' GB' : '?'}`,
    `Qualità: ${settings.quality} → ${resolveQuality()} · motore attivo: ${engineInfo ? engineInfo.key + ' su ' + engineInfo.device : 'non caricato'}`,
    `Lingua: ${settings.lang || 'auto'} · Online: ${navigator.onLine ? 'sì' : 'no'} · Motore scelto: ${settings.engine === 'cloud' ? 'online veloce (' + (settings.cloudUrl || 'non configurato') + ')' : 'dispositivo'}`,
    '─'.repeat(40),
  ].join('\n');
}
const fullLog = () => deviceReport() + '\n' + (logLines.join('\n') || '(vuoto)');

// Segnalino delle operazioni pesanti: se Chrome chiude la pagina (memoria finita),
// al riavvio lo troviamo ancora qui e possiamo spiegare cosa è successo.
const CRASH_KEY = 'loadscribe-inprogress';
const markBusy = (what) => { try { localStorage.setItem(CRASH_KEY, JSON.stringify({ what, quality: resolveQuality(), at: Date.now() })); } catch (_) {} };
const clearBusy = () => { try { localStorage.removeItem(CRASH_KEY); } catch (_) {} };

function showError(message, err) {
  logError(message, err || '');
  $('#errorText').textContent = message;
  openSheet('errorSheet');
}

/* ------------------------------------------------------------------ Impostazioni */
const LANGS = [
  ['it', 'Italiano'], ['en', 'Inglese'], ['es', 'Spagnolo'], ['fr', 'Francese'], ['de', 'Tedesco'],
  ['pt', 'Portoghese'], ['ro', 'Romeno'], ['sq', 'Albanese'], ['ar', 'Arabo'], ['uk', 'Ucraino'],
  ['ru', 'Russo'], ['pl', 'Polacco'], ['zh', 'Cinese'], ['', 'Rilevamento automatico'],
];
const QUALITIES = {
  auto: ['Automatica', 'Sceglie il massimo che il dispositivo regge'],
  turbo: ['Massima', 'Whisper Large v3 Turbo · circa 1 GB · consigliata su PC'],
  small: ['Alta', 'Whisper Small · circa 250–500 MB · ottima sui telefoni'],
  base: ['Veloce', 'Whisper Base · circa 80–150 MB · per telefoni datati'],
};
const DEFAULTS = {
  lang: 'it', quality: 'auto', timestamps: false, formats: ['txt', 'docx', 'pdf'],
  onlineUrl: 'https://trascrivitutto.streamlit.app', offlineReady: null,
  engine: 'device', cloudUrl: '', cloudKey: '',
};
let settings = { ...DEFAULTS };
try { settings = { ...DEFAULTS, ...JSON.parse(localStorage.getItem('loadscribe') || '{}') }; } catch (_) {}
const saveSettings = () => { try { localStorage.setItem('loadscribe', JSON.stringify(settings)); } catch (_) {} };

let gpu = { webgpu: false, f16: false };

async function detectGpu() {
  try {
    if (!navigator.gpu) return { webgpu: false, f16: false };
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    return adapter ? { webgpu: true, f16: adapter.features.has('shader-f16') } : { webgpu: false, f16: false };
  } catch (_) { return { webgpu: false, f16: false }; }
}

function resolveQuality() {
  if (settings.quality !== 'auto') return settings.quality;
  if (gpu.webgpu && gpu.f16 && !IS_ANDROID) return 'turbo';
  if (gpu.webgpu) return 'small';
  return IS_ANDROID ? 'base' : 'small';
}

/* ------------------------------------------------------------------ Navigazione */
function show(id) {
  $$('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  $$('.nav-item').forEach((n) => n.classList.toggle('active', n.dataset.nav === id));
  window.scrollTo({ top: 0 });
  if (id === 'archive') renderArchive();
  if (id === 'home') renderRecent();
}
let busy = false;
document.addEventListener('click', (e) => {
  const nav = e.target.closest('[data-nav]');
  if (nav && !busy) { closeSheets(); show(nav.dataset.nav); }
  const open = e.target.closest('[data-open]');
  if (open) openSheet(open.dataset.open);
  if (e.target.closest('[data-close]') || e.target.id === 'scrim') closeSheets();
});

function openSheet(id) {
  closeSheets();
  if (id === 'settingsSheet') refreshStorageInfo();
  if (id === 'logSheet') { $('#logBox').textContent = fullLog(); requestAnimationFrame(() => { $('#logBox').scrollTop = 1e9; }); }
  $('#scrim').classList.add('show');
  $('#' + id).classList.add('show');
}
function closeSheets() {
  $$('.sheet.show').forEach((s) => s.classList.remove('show'));
  $('#scrim').classList.remove('show');
  if (recorder?.state === 'recording') stopRecording();
}

let toastTimer;
function toast(msg, ms = 2800) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}

/* ------------------------------------------------------------------ Valori in Home */
function renderSettings() {
  $('#langValue').textContent = (LANGS.find(([c]) => c === settings.lang) || LANGS[0])[1];
  const q = resolveQuality();
  $('#qualityValue').textContent = settings.quality === 'auto' ? `Auto · ${QUALITIES[q][0]}` : QUALITIES[q][0];
  $('#tsValue').textContent = settings.timestamps ? 'Sì' : 'No';
  $('#formatsValue').textContent = settings.formats.map((k) => FORMATS[k].label.replace('Sottotitoli ', '')).join('·') || 'Nessuno';
  $('#offlineValue').textContent = settings.offlineReady === q ? 'Pronto ✓' : 'Da fare';
  const cloud = settings.engine === 'cloud';
  const pill = $('#enginePill');
  pill.textContent = cloud ? 'Online veloce' : gpu.webgpu ? 'Scheda video' : 'Processore';
  pill.classList.toggle('warn', !cloud && !gpu.webgpu);
  $('#engineValue').textContent = cloud ? 'Online veloce' : 'Dispositivo';
  $$('#engineOptions [data-engine]').forEach((b) => b.classList.toggle('selected', b.dataset.engine === settings.engine));
  $('#cloudFields').hidden = !cloud;
  $('#cloudUrlInput').value = settings.cloudUrl;
  $('#cloudKeyInput').value = settings.cloudKey;
  $('#onlineUrlInput').value = settings.onlineUrl;

  $('#langOptions').innerHTML = LANGS.map(([c, n]) =>
    `<button class="opt ${c === settings.lang ? 'selected' : ''}" data-lang="${c}"><span>${n}</span><span class="check"></span></button>`).join('');
  $('#qualityOptions').innerHTML = Object.entries(QUALITIES).map(([k, [n, d]]) =>
    `<button class="opt ${k === settings.quality ? 'selected' : ''}" data-quality="${k}"><span>${n}<small>${d}</small></span><span class="check"></span></button>`).join('');
  $('#formatOptions').innerHTML = Object.entries(FORMATS).map(([k, f]) =>
    `<button class="opt ${settings.formats.includes(k) ? 'selected' : ''}" data-format="${k}"><span>${f.label} <small>.${f.ext}</small></span><span class="check"></span></button>`).join('');
  $('#deviceNote').textContent = gpu.webgpu
    ? `Questo dispositivo usa la scheda video${gpu.f16 ? ' (modalità veloce a 16 bit)' : ''}: trascrizione accelerata.`
    : 'Questo browser non offre la scheda video all\'app: si usa il processore, più lento. Su Android e Windows usa Chrome o Edge aggiornati.';
}

$('#langOptions').addEventListener('click', (e) => {
  const b = e.target.closest('[data-lang]'); if (!b) return;
  settings.lang = b.dataset.lang; saveSettings(); renderSettings(); closeSheets();
});
$('#qualityOptions').addEventListener('click', (e) => {
  const b = e.target.closest('[data-quality]'); if (!b) return;
  settings.quality = b.dataset.quality; saveSettings(); renderSettings(); closeSheets();
});
$('#formatOptions').addEventListener('click', (e) => {
  const b = e.target.closest('[data-format]'); if (!b) return;
  const k = b.dataset.format;
  settings.formats = settings.formats.includes(k) ? settings.formats.filter((x) => x !== k) : [...settings.formats, k];
  saveSettings(); renderSettings();
});
$('#tsToggle').addEventListener('click', () => {
  settings.timestamps = !settings.timestamps; saveSettings(); renderSettings();
  toast(settings.timestamps ? 'Minutaggi inclusi nel testo' : 'Minutaggi esclusi dal testo');
});
$('#onlineUrlInput').addEventListener('change', (e) => { settings.onlineUrl = e.target.value.trim() || DEFAULTS.onlineUrl; saveSettings(); });
const openOnline = () => window.open(settings.onlineUrl, '_blank', 'noopener');
$('#linkOnlineBtn').addEventListener('click', openOnline);

/* ------------------------------------------------------------------ Scelta del motore */
$('#engineOptions').addEventListener('click', (e) => {
  const b = e.target.closest('[data-engine]'); if (!b) return;
  settings.engine = b.dataset.engine; saveSettings(); renderSettings();
  logInfo('Motore scelto:', settings.engine === 'cloud' ? 'online veloce' : 'dispositivo');
  if (settings.engine === 'device') closeSheets();
});
$('#cloudUrlInput').addEventListener('change', (e) => {
  let v = e.target.value.trim().replace(/\/+$/, '');
  if (v && !/^https?:\/\//i.test(v)) v = 'https://' + v;
  settings.cloudUrl = v; saveSettings(); renderSettings();
});
$('#cloudKeyInput').addEventListener('change', (e) => { settings.cloudKey = e.target.value.trim(); saveSettings(); });
$('#genKeyBtn').addEventListener('click', () => {
  if (settings.cloudKey && !confirm('Generare una nuova chiave? Dovrai aggiornarla anche su Cloudflare.')) return;
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  settings.cloudKey = 'ls_' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  saveSettings(); renderSettings(); toast('Chiave generata: copiala e incollala su Cloudflare');
});
$('#copyKeyBtn').addEventListener('click', async () => {
  if (!settings.cloudKey) return toast('Prima genera o incolla una chiave');
  try { await navigator.clipboard.writeText(settings.cloudKey); toast('Chiave copiata'); }
  catch (_) { $('#cloudKeyInput').select(); toast('Tieni premuto sulla chiave e scegli Copia'); }
});
$('#testCloudBtn').addEventListener('click', async () => {
  settings.cloudUrl = $('#cloudUrlInput').value.trim().replace(/\/+$/, '');
  settings.cloudKey = $('#cloudKeyInput').value.trim(); saveSettings();
  if (!settings.cloudUrl || !settings.cloudKey) return toast('Inserisci indirizzo e chiave');
  try {
    const r = await fetch(settings.cloudUrl, { headers: { 'X-Loadscribe-Key': settings.cloudKey } });
    const data = await r.json().catch(() => ({}));
    if (r.ok && data.ok) {
      logInfo('Server Cloudflare collegato:', data.model, 'versione ponte', data.version || 1, '· Groq di riserva:', data.groq ? 'sì' : 'no');
      if ((data.version || 1) < BRIDGE_LATEST) toast('Collegato ✓ ma il ponte è di una versione vecchia: collega il Worker a GitHub (guida CLOUDFLARE.md) e si aggiornerà da solo', 7000);
      else toast(data.groq ? 'Collegato ✓ Cloudflare risponde, con Groq di riserva' : 'Collegato ✓ Il server Cloudflare risponde', 5000);
    }
    else throw new Error(data.error || 'HTTP ' + r.status);
  } catch (e) {
    showError(`Il server non risponde correttamente: ${e.message}. Controlla indirizzo, chiave e i passaggi della guida CLOUDFLARE.md.`, e);
  }
});

/* ------------------------------------------------------------------ Trascrizione online (Cloudflare) */
function encodeWav(samples) {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o, t) => { for (let i = 0; i < t.length; i++) v.setUint8(o + i, t.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, SR, true); v.setUint32(28, SR * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * 2, true);
  for (let i = 0, o = 44; i < samples.length; i++, o += 2) {
    const x = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(o, x < 0 ? x * 0x8000 : x * 0x7fff, true);
  }
  return new Blob([buf], { type: 'audio/wav' });
}
const blobToBase64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(',')[1]);
  r.onerror = () => reject(r.error);
  r.readAsDataURL(blob);
});

class DailyLimitError extends Error {
  constructor(msg, provider = 'cf', until = 0) { super(msg); this.provider = provider; this.until = until; }
}
let cloudBasicWarned = false;
const nextUtcMidnight = () => { const d = new Date(); d.setUTCHours(24, 0, 0, 0); return d.getTime(); };
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

/** Manda un blocco al ponte. provider: 'cf' (Workers AI) oppure 'groq' (attraverso lo stesso ponte). */
async function cloudTranscribe(samples, language, mode = '', provider = 'cf') {
  const wav = encodeWav(samples);
  const body = provider === 'groq' ? wav : await blobToBase64(wav);
  let lastErr, waits = 0;
  for (let attempt = 1; attempt <= 4; attempt++) {
    try {
      const r = await fetch(settings.cloudUrl, {
        method: 'POST',
        headers: {
          'Content-Type': provider === 'groq' ? 'audio/wav' : 'text/plain',
          'X-Loadscribe-Key': settings.cloudKey, 'X-Language': language || '',
          ...(mode ? { 'X-Mode': mode } : {}), ...(provider === 'groq' ? { 'X-Engine': 'groq' } : {}),
        },
        body,
      });
      const data = await r.json().catch(() => ({ error: 'risposta non valida (HTTP ' + r.status + ')' }));
      if (r.ok && !data.error) {
        const dur = samples.length / SR;
        const segs = (data.segments || []).map((x) => ({
          start: Math.min(x.start ?? 0, dur), end: Math.min(x.end ?? dur, dur), text: (x.text || '').trim(),
          avg_logprob: x.avg_logprob ?? null, no_speech_prob: x.no_speech_prob ?? null,
          compression_ratio: x.compression_ratio ?? null, temperature: x.temperature ?? null,
          words: x.words || null,
        })).filter((x) => x.text);
        if (data.mode === 'basic' && !cloudBasicWarned) { cloudBasicWarned = true; logInfo('Il server ha usato le impostazioni di base (quelle avanzate non sono accettate)'); }
        return segs.length ? segs : (data.text?.trim() ? [{ start: 0, end: dur, text: data.text.trim() }] : []);
      }
      const msg = data.error || 'HTTP ' + r.status;
      if (r.status === 401) throw Object.assign(new Error('La chiave del server non corrisponde: controllala in Motore e su Cloudflare.'), { fatal: true });
      if (provider === 'groq') {
        if (r.status === 501) throw new DailyLimitError('Groq non è configurato sul ponte', 'groq', Date.now() + 3600e3);
        if (r.status === 429) {
          const wait = data.retryAfter || 20;
          if (/per day|ASD|RPD/i.test(msg) || wait > 150) {
            throw new DailyLimitError('Minuti gratuiti di Groq finiti per ora', 'groq', Date.now() + Math.max(wait, 300) * 1000);
          }
          // limite al minuto: aspetto e riprovo senza contare il tentativo
          if (waits++ < 12) { logInfo(`Groq chiede una pausa di ${wait} s`); await sleep(wait * 1000 + 500); attempt--; continue; }
        }
      } else if (/neuron|daily|4006/i.test(msg)) {
        throw new DailyLimitError('Minuti gratuiti di Cloudflare finiti per oggi', 'cf', nextUtcMidnight());
      }
      lastErr = new Error(msg);
      logError(`Server: tentativo ${attempt}/4 non riuscito`, msg);
    } catch (e) {
      if (e.fatal || e instanceof DailyLimitError) throw e;
      lastErr = e;
      logError(`Rete: tentativo ${attempt}/4 non riuscito`, e);
    }
    await sleep(1500 * attempt * attempt);
  }
  throw new Error('Il server Cloudflare non risponde: ' + (lastErr?.message || 'errore sconosciuto'));
}

/** Trascrive un blocco con il motore del dispositivo (uno alla volta). */
let deviceQueue = Promise.resolve();
function deviceTranscribe(samples, language) {
  const job = deviceQueue.then(async () => {
    await ensureEngine((ev) => { if (ev.kind === 'download') stage('Scarico il motore del dispositivo…', `${fmtMB(ev.loaded)} di ${fmtMB(ev.total)}`); });
    const out = [];
    const cuts = silenceCuts(samples);
    for (let i = 0; i < cuts.length - 1; i++) {
      if (cancelled) throw new Error('annullato');
      const part = samples.slice(cuts[i], cuts[i + 1]);
      const st = cuts[i] / SR, len = part.length / SR;
      const chunks = await call('transcribe', { audio: part, language }, [part.buffer]);
      for (const c of chunks) out.push({ start: st + c.start, end: st + (c.end ?? len), text: c.text });
    }
    return out;
  });
  deviceQueue = job.catch(() => {});
  return job;
}

/** Esegue i lavori in parallelo (al massimo `n` insieme). */
async function runPool(items, n, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; await fn(items[i], i); }
  });
  await Promise.all(workers);
}

/* ------------------------------------------------------------------ Motore (worker) */
let worker = null;
let loadedKey = null;
let engineInfo = null; // modello e dispositivo effettivamente in uso
let msgId = 0;
const pending = new Map();
let onEngineEvent = () => {};

function getWorker() {
  if (worker) return worker;
  worker = new Worker('./worker.js', { type: 'module' });
  worker.onmessage = (ev) => {
    const m = ev.data;
    if (m.id && pending.has(m.id)) {
      const { resolve, reject } = pending.get(m.id);
      pending.delete(m.id);
      m.ok ? resolve(m.result) : reject(new Error(m.error));
    } else {
      onEngineEvent(m);
    }
  };
  worker.onerror = (e) => {
    logError('Errore nel motore:', e.message || 'sconosciuto', e.filename ? `${e.filename}:${e.lineno}` : '');
    for (const { reject } of pending.values()) reject(new Error(e.message || 'Errore del motore'));
    pending.clear(); worker = null; loadedKey = null; engineInfo = null;
  };
  return worker;
}
function call(type, payload = {}, transfer = []) {
  return new Promise((resolve, reject) => {
    const id = ++msgId;
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, type, ...payload }, transfer);
  });
}

async function ensureEngine(onEvent) {
  const key = resolveQuality();
  if (loadedKey === key && engineInfo) return engineInfo;
  const files = new Map();
  onEngineEvent = (m) => {
    if (m.type === 'download') {
      files.set(m.file, m);
      let loaded = 0, total = 0;
      for (const f of files.values()) { loaded += f.loaded; total += f.total; }
      onEvent?.({ kind: 'download', loaded, total });
    } else if (m.type === 'status') { logInfo('Motore:', m.text); onEvent?.({ kind: 'status', text: m.text }); }
  };
  logInfo(`Carico il motore: richiesto ${key}`);
  markBusy('caricamento del motore');
  const info = await call('load', { key, allowWasmTurbo: !IS_ANDROID, mobile: IS_ANDROID });
  logInfo(`Motore pronto: ${info.key} su ${info.device} (${info.variant}), thread ${info.threads}`);
  clearBusy();
  loadedKey = key;
  engineInfo = info;
  settings.offlineReady = key; saveSettings();
  try { await navigator.storage?.persist?.(); } catch (_) {}
  if (info.key !== key) toast(`Uso il modello ${QUALITIES[info.key][0].toLowerCase()}: quello scelto non è supportato qui.`, 4500);
  return info;
}

/* ------------------------------------------------------------------ Download del modello (senza caricarlo) */
/** Scarica i file del modello e li salva nel dispositivo, a flusso: non occupa memoria. */
async function downloadModel(onProgress) {
  const key = resolveQuality();
  const first = attempts(key, gpu, !IS_ANDROID, IS_ANDROID)[0];
  const variant = typeof first.dtype === 'string' ? first.dtype : `${first.dtype.encoder_model}/${first.dtype.decoder_model_merged}`;
  logInfo(`Download del modello ${first.key} (${first.device}, ${variant})`);
  const files = await requiredFiles(first);
  const cache = await caches.open(CACHE_NAME);
  const id = MODELS[first.key].id;

  // dimensioni per la barra di avanzamento
  const sizes = {};
  await Promise.all(files.map(async (f) => {
    if (await cache.match(fileUrl(id, f))) { sizes[f] = 0; return; }
    try { const h = await fetch(fileUrl(id, f), { method: 'HEAD' }); sizes[f] = +h.headers.get('content-length') || 0; }
    catch (_) { sizes[f] = 0; }
  }));
  const total = Object.values(sizes).reduce((a, b) => a + b, 0);
  let done = 0;

  for (const f of files) {
    const url = fileUrl(id, f);
    if (await cache.match(url)) { logInfo(`Già presente: ${f}`); continue; }
    let lastErr;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const resp = await fetch(url);
        if (!resp.ok) throw new Error(`HTTP ${resp.status} per ${f}`);
        let got = 0;
        const counter = new TransformStream({
          transform(chunk, ctrl) { got += chunk.length; onProgress?.(done + got, total, f); ctrl.enqueue(chunk); },
        });
        const headers = new Headers({ 'content-type': resp.headers.get('content-type') || 'application/octet-stream' });
        const len = resp.headers.get('content-length');
        if (len) headers.set('content-length', len);
        await cache.put(url, new Response(resp.body.pipeThrough(counter), { headers }));
        done += got;
        logInfo(`Scaricato ${f} (${fmtMB(got)})`);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        logError(`Download di ${f} non riuscito (tentativo ${attempt}/3)`, e);
        await new Promise((r) => setTimeout(r, 1500 * attempt));
      }
    }
    if (lastErr) throw new Error(`Download interrotto (${f}). Controlla la connessione e riprova: i file già scaricati restano.`);
  }
  try { await navigator.storage?.persist?.(); } catch (_) {}
  settings.offlineReady = key; saveSettings();
  return { key: first.key, device: first.device, variant, total };
}

/* ------------------------------------------------------------------ Lettura audio */
async function decodeToMono(arrayBuffer) {
  const ctx = new OfflineAudioContext(1, 1, SR);
  const audio = await ctx.decodeAudioData(arrayBuffer);
  if (audio.numberOfChannels === 1) return audio.getChannelData(0);
  const out = new Float32Array(audio.length);
  for (let c = 0; c < audio.numberOfChannels; c++) {
    const d = audio.getChannelData(c);
    for (let i = 0; i < d.length; i++) out[i] += d[i];
  }
  for (let i = 0; i < out.length; i++) out[i] /= audio.numberOfChannels;
  return out;
}

function mediaDuration(file) {
  return new Promise((resolve) => {
    const el = document.createElement(file.type.startsWith('video') ? 'video' : 'audio');
    const url = URL.createObjectURL(file);
    const done = (v) => { URL.revokeObjectURL(url); resolve(Number.isFinite(v) ? v : 0); };
    el.preload = 'metadata';
    el.onloadedmetadata = () => done(el.duration);
    el.onerror = () => done(0);
    setTimeout(() => done(0), 8000);
    el.src = url;
  });
}

/** Chiude ogni pezzo nella pausa più vicina alla fine e passa il resto al pezzo successivo,
 *  così nessuna parola viene spezzata tra un pezzo e l'altro. */
async function* smoothPieces(raw) {
  let offset = 0, carry = null;
  for await (const { samples: s } of raw) {
    let samples = s;
    if (carry) { const j = new Float32Array(carry.length + samples.length); j.set(carry); j.set(samples, carry.length); samples = j; }
    if (samples.length < SR * 30) { carry = samples; continue; }
    const cut = quietestPoint(samples, samples.length - 15 * SR, samples.length - SR / 2);
    yield { samples: samples.subarray(0, cut), offset };
    offset += cut / SR;
    carry = samples.slice(cut);
  }
  if (carry?.length) yield { samples: carry, offset };
}

async function decodeWhole(file) {
  logInfo('Leggo il file intero');
  try {
    const samples = await decodeToMono(await file.arrayBuffer());
    logInfo(`Audio letto: ${(samples.length / SR / 60).toFixed(1)} minuti`);
    return samples;
  } catch (e) {
    const big = file.size > 150 * 1048576;
    throw new Error(big
      ? 'Il file è troppo grande per essere letto tutto insieme dal browser. Convertilo in MP3 (o M4A) e riprova.'
      : 'Questo formato non è leggibile dal browser. Convertilo in MP3 e riprova.');
  }
}

/** Legge l'audio a pezzi, in base al formato REALE del file (non al nome). */
async function* readAudio(file) {
  const fmt = await sniffFormat(file);
  logInfo(`Formato reale del file: ${fmt.toUpperCase()}${/\.mp3$/i.test(file.name) && fmt !== 'mp3' ? ' (il nome dice .mp3, ma non lo è)' : ''}`);

  // MP4, M4A, MOV e video: lettura a flusso della sola traccia audio
  if (fmt === 'mp4') {
    try {
      const info = await parseMp4(file);
      logInfo(`Traccia audio: ${info.codec || info.format} · ${info.sampleRate} Hz · ${info.channels} canali · ${(info.duration / 60).toFixed(1)} min`);
      if (await canDecode(info)) {
        let last = 0;
        yield* smoothPieces(decodeMp4Audio(file, info, {
          onProgress: (f) => { if (f - last >= 0.1) { last = f; logInfo(`Lettura audio ${Math.round(f * 100)}%`); } },
        }));
        return;
      }
      logInfo('Il dispositivo non decodifica questa traccia a flusso: provo la lettura intera');
    } catch (e) {
      logError('Lettura a flusso non riuscita, provo la lettura intera', e);
    }
    yield { samples: await decodeWhole(file), offset: 0 };
    return;
  }

  // MP3 veri: pezzi da ~3 MB letti uno alla volta
  const PIECE = 3 * 1024 * 1024;
  if (fmt === 'mp3' && file.size > PIECE * 1.3) {
    const tot = Math.ceil(file.size / PIECE);
    let fails = 0, ok = 0;
    async function* mp3Pieces() {
      for (let pos = 0, n = 1; pos < file.size; pos += PIECE, n++) {
        logInfo(`Leggo il pezzo ${n} di ${tot}`);
        const buf = await file.slice(pos, Math.min(file.size, pos + PIECE)).arrayBuffer();
        try { const samples = await decodeToMono(buf); ok++; yield { samples }; }
        catch (e) {
          fails++;
          logError(`Pezzo ${n} non leggibile`, e);
          if (!ok && fails >= 2) throw Object.assign(new Error('pezzi illeggibili'), { fallback: true });
        }
      }
    }
    try {
      yield* smoothPieces(mp3Pieces());
      return;
    } catch (e) {
      if (!e.fallback) throw e;
      logInfo('I pezzi non si leggono separatamente: provo la lettura intera');
    }
  }

  yield { samples: await decodeWhole(file), offset: 0 };
}

/** Punto più silenzioso tra due posizioni (in campioni). */
function quietestPoint(samples, from, to) {
  const frame = Math.round(SR * 0.04);
  from = Math.max(0, Math.round(from)); to = Math.min(samples.length - frame, Math.round(to));
  let best = to, bestE = Infinity;
  for (let s = from; s < to; s += frame) {
    let e = 0;
    for (let i = s; i < s + frame; i++) e += samples[i] * samples[i];
    if (e < bestE) { bestE = e; best = s + (frame >> 1); }
  }
  return best;
}

/** Punti di taglio nelle pause: blocchi di massimo 30 secondi (la finestra nativa di Whisper),
 *  così non servono sovrapposizioni da ricucire. */
function silenceCuts(samples, target = 25, search = 4.5, maxLen = 29.5) {
  const cuts = [0];
  const frame = Math.round(SR * 0.04);
  let pos = 0;
  while (samples.length - pos > maxLen * SR) {
    const from = Math.round(pos + (target - search) * SR);
    const to = Math.min(Math.round(pos + Math.min(target + search, maxLen) * SR), samples.length - frame);
    let best = Math.round(pos + target * SR), bestE = Infinity;
    for (let s = from; s < to; s += frame) {
      let e = 0;
      for (let i = s; i < s + frame; i++) e += samples[i] * samples[i];
      if (e < bestE) { bestE = e; best = s + (frame >> 1); }
    }
    cuts.push(best);
    pos = best;
  }
  cuts.push(samples.length);
  return cuts;
}

/* ------------------------------------------------------------------ Elaborazione */
let cancelled = false;
let wakeLock = null;

function setProgress(p, eta) {
  const v = Math.max(0, Math.min(100, p));
  $('#ring').style.setProperty('--p', v.toFixed(1));
  $('#ringPct').textContent = `${Math.floor(v)}%`;
  $('#ringEta').textContent = eta || '—';
}
const stage = (t, d = '') => { $('#procStage').textContent = t; $('#procDetail').textContent = d; };
const fmtMB = (b) => `${(b / 1048576).toFixed(0)} MB`;
const fmtEta = (s) => (s > 5400 ? `~${Math.round(s / 3600)} h` : s > 90 ? `~${Math.round(s / 60)} min` : `~${Math.max(1, Math.round(s))} s`);

async function transcribeOnline(file, title) {
  stage('Leggo l\'audio…');
  setProgress(0);
  const total = (await mediaDuration(file)) || 0;
  logInfo(`File: "${file.name}" · ${(file.size / 1048576).toFixed(1)} MB · durata ${total ? ts(total, ',', false) : 'sconosciuta'} · online`);
  let lang = settings.lang || null, mode = '';
  const segments = [];
  let done = 0, blocks = 0;
  // Quale servizio usare: Cloudflare, poi Groq (se configurato sul ponte), poi il dispositivo.
  let hasGroq = false;
  try {
    const g = await fetch(settings.cloudUrl, { headers: { 'X-Loadscribe-Key': settings.cloudKey } }).then((r) => r.json());
    hasGroq = !!g.groq;
  } catch (_) {}
  const now = Date.now();
  let provider = (settings.cfOffUntil || 0) > now
    ? (hasGroq && (settings.groqOffUntil || 0) <= now ? 'groq' : 'device')
    : 'cf';
  const used = new Set();
  const names = { cf: 'Cloudflare', groq: 'Groq', device: 'motore del dispositivo' };
  if (provider !== 'cf') logInfo(`Minuti di Cloudflare già finiti oggi: uso ${names[provider]}`);
  const switchFrom = (e) => {
    if (e.provider === 'cf') { settings.cfOffUntil = e.until; }
    else { settings.groqOffUntil = e.until; }
    saveSettings();
    const next = e.provider === 'cf' && hasGroq && (settings.groqOffUntil || 0) <= Date.now() ? 'groq' : 'device';
    if (provider !== next) {
      logInfo(`${e.message}: continuo con ${names[next]}`);
      toast(`${e.message}: continuo con ${names[next]}`, 5000);
      provider = next;
    }
  };
  const transcribeBlock = async (part) => {
    for (;;) {
      if (provider === 'device') return deviceTranscribe(part, lang);
      const p = provider;
      try { return await cloudTranscribe(part, lang, mode, p); }
      catch (e) {
        if (!(e instanceof DailyLimitError)) throw e;
        if (provider === p) switchFrom(e);
      }
    }
  };
  const t0 = performance.now();

  // Sempre 3 blocchi in viaggio: mentre il server lavora, l'app legge già il pezzo successivo.
  const inflight = new Set();
  let failure = null;
  const sendBlock = async (part, start) => {
    const n = ++blocks;
    if (n === 1 || n % 5 === 0) logInfo(`Invio il blocco ${n} (da ${ts(start, ',', false)})`);
    const segs = await transcribeBlock(part);
    used.add(provider);
    for (const x of segs) segments.push({ ...x, start: start + x.start, end: start + x.end });
    done += part.length / SR;
    const elapsed = (performance.now() - t0) / 1000;
    const rate = done / Math.max(elapsed, 0.1);
    setProgress(total ? (done / total) * 100 : Math.min(95, done / 6),
      total ? `${fmtEta((total - done) / rate)} · ${rate.toFixed(0)}×` : `${rate.toFixed(0)}×`);
    stage(provider === 'device' ? 'Trascrivo sul dispositivo…' : 'Trascrivo online…', `${ts(done, ',', false)} di ${total ? ts(total, ',', false) : '?'} · ${names[provider]}`);
    segments.sort((x, y) => x.start - y.start);
    $('#liveText').textContent = segments.slice(-12).map((x) => x.text).join(' ');
  };
  const launch = async (part, start) => {
    while (inflight.size >= 3) await Promise.race(inflight);
    if (failure) throw failure;
    if (cancelled) throw new Error('annullato');
    const p = sendBlock(part, start).catch((e) => { failure ??= e; }).finally(() => inflight.delete(p));
    inflight.add(p);
  };

  const pass = async () => {
    for await (const { samples, offset } of readAudio(file)) {
      // blocchi di circa 2 minuti tagliati nelle pause
      const cuts = silenceCuts(samples, 105, 12, 119);
      for (let i = 0; i < cuts.length - 1; i++) {
        await launch(samples.subarray(cuts[i], cuts[i + 1]), offset + cuts[i] / SR);
      }
      if (failure) break;
    }
    await Promise.all(inflight);
    if (failure) throw failure;
  };
  await pass();
  if (!segments.length) {
    // Le impostazioni severe hanno scartato tutto (musica di sottofondo, lingua diversa da quella scelta…):
    // riprovo una volta con impostazioni permissive e lingua automatica. I punti dubbi avranno [?].
    logInfo(`Nessun parlato con le impostazioni severe${lang ? ' e lingua ' + lang : ''}: riprovo in modo permissivo con lingua automatica`);
    stage('Riprovo con impostazioni permissive…');
    lang = null; mode = 'lenient'; done = 0; blocks = 0;
    setProgress(0);
    await pass();
  }

  segments.sort((x, y) => x.start - y.start);
  const conf = applyConfidence(segments);
  if (conf.scored) logInfo(`Sicurezza: ${conf.dropped} frasi di silenzio tolte, ${conf.marked} punti incerti segnati con [?]`);
  else if (segments.length) logInfo('Il server non ha restituito i valori di sicurezza: il ponte è vecchio: collegalo a GitHub (guida CLOUDFLARE.md) per averlo sempre aggiornato');
  const clean = cleanSegments(conf.segs);
  if (!clean.length) throw new Error('Non ho trovato parlato in questo file.');
  const rec = {
    uncertain: clean.reduce((n, x) => n + (x.text.match(/\[\?\]/g) || []).length, 0),
    id: String(Date.now()), title, source: file.name,
    duration: total || clean[clean.length - 1].end,
    language: lang || 'automatica', model: ['Online veloce', used.has('groq') && 'Groq', used.has('device') && 'dispositivo'].filter(Boolean).join(' + '), createdAt: Date.now(), segments: clean,
  };
  await store.save(rec);
  logInfo(`Completato online: ${clean.length} segmenti in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
  setProgress(100, 'fatto');
  openResult(rec);
}

async function transcribeFile(file, title) {
  if (busy) return toast('Attendi la fine della trascrizione in corso');
  busy = true; cancelled = false;
  show('processing');
  $('#procTitle').textContent = title;
  $('#liveText').textContent = '';
  setProgress(0);
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (_) {}

  try {
    let useCloud = settings.engine === 'cloud' && !!settings.cloudUrl && !!settings.cloudKey;
    if (settings.engine === 'cloud' && !useCloud) toast('Server Cloudflare non configurato: uso il motore del dispositivo', 4500);
    if (useCloud && !navigator.onLine) { useCloud = false; toast('Sei offline: uso il motore del dispositivo', 4500); }
    if (useCloud) {
      logInfo('Motore: online veloce (Cloudflare)');
      markBusy(`trascrizione online di "${file.name}"`);
      await transcribeOnline(file, title);
      return;
    }
    stage('Preparo il motore…');
    const info = await ensureEngine((ev) => {
      if (ev.kind === 'download') {
        setProgress((ev.loaded / ev.total) * 100, 'download');
        stage('Scarico il motore (solo la prima volta)…', `${fmtMB(ev.loaded)} di ${fmtMB(ev.total)}`);
      } else stage(ev.text);
    });

    stage('Leggo l\'audio…');
    setProgress(0);
    const total = (await mediaDuration(file)) || 0;
    markBusy(`trascrizione di "${file.name}"`);
    logInfo(`File: "${file.name}" · ${(file.size / 1048576).toFixed(1)} MB · tipo ${file.type || '?'} · durata ${total ? ts(total, ',', false) : 'sconosciuta'}`);
    const segments = [];
    let done = 0, blockNo = 0;
    const t0 = performance.now();
    const lang = settings.lang || null;

    for await (const { samples, offset } of readAudio(file)) {
      const cuts = silenceCuts(samples);
      for (let i = 0; i < cuts.length - 1; i++) {
        if (cancelled) throw new Error('annullato');
        const part = samples.slice(cuts[i], cuts[i + 1]);
        const partStart = offset + cuts[i] / SR;
        const partLen = part.length / SR;
        blockNo++;
        if (blockNo === 1 || blockNo % 10 === 0) logInfo(`Trascrivo il blocco ${blockNo} (da ${ts(partStart, ',', false)})`);
        stage('Trascrivo…', total ? `${ts(partStart, ',', false)} di ${ts(total, ',', false)}` : `da ${ts(partStart, ',', false)}`);
        let chunks;
        try {
          chunks = await call('transcribe', { audio: part, language: lang }, [part.buffer]);
          if (!chunks.length) logInfo(`Nessun parlato tra ${ts(partStart, ',', false)} e ${ts(partStart + partLen, ',', false)}`);
        } catch (err) {
          throw new Error(`Errore nella parte da ${ts(partStart, ',', false)}: ${err.message}`);
        }
        for (const c of chunks) {
          segments.push({ start: partStart + c.start, end: partStart + (c.end ?? partLen), text: c.text });
        }
        done += partLen;
        const elapsed = (performance.now() - t0) / 1000;
        const pct = total ? (done / total) * 100 : Math.min(95, done / 6);
        const rate = done / Math.max(elapsed, 0.1); // secondi di audio al secondo
        setProgress(pct, total ? `${fmtEta((total - done) / rate)} · ${rate.toFixed(1)}×` : `${rate.toFixed(1)}×`);
        $('#liveText').textContent = segments.slice(-12).map((s) => s.text).join(' ');
      }
    }

    const clean = cleanSegments(segments);
    if (!clean.length) throw new Error('Non ho trovato parlato in questo file.');
    const rec = {
      id: String(Date.now()),
      title,
      source: file.name,
      duration: total || clean[clean.length - 1].end,
      language: lang || 'automatica',
      model: QUALITIES[info.key]?.[0] || info.key,
      createdAt: Date.now(),
      segments: clean,
    };
    await store.save(rec);
    logInfo(`Completato: ${clean.length} segmenti in ${((performance.now() - t0) / 1000).toFixed(0)} s`);
    setProgress(100, 'fatto');
    openResult(rec);
  } catch (e) {
    show('home');
    if (e.message !== 'annullato') showError(e.message, e);
    else { logInfo('Trascrizione annullata'); toast('Trascrizione annullata'); }
  } finally {
    busy = false;
    clearBusy();
    try { await wakeLock?.release(); } catch (_) {}
    wakeLock = null;
  }
}

$('#cancelBtn').addEventListener('click', () => { cancelled = true; stage('Annullo dopo la parte in corso…'); });
document.addEventListener('visibilitychange', async () => {
  if (busy && document.visibilityState === 'visible' && !wakeLock) {
    try { wakeLock = await navigator.wakeLock?.request('screen'); } catch (_) {}
  }
});

/* ------------------------------------------------------------------ Sorgenti */
$('#pickFileBtn').addEventListener('click', () => $('#fileInput').click());
$('#fileInput').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const f of files) {
    await transcribeFile(f, f.name.replace(/\.[^.]+$/, ''));
    if (cancelled) break;
  }
});

function normalizeLink(url) {
  if (/dropbox\.com/.test(url)) url = url.replace(/([?&])dl=0/, '$1dl=1').replace('www.dropbox.com', 'dl.dropboxusercontent.com');
  return url;
}
$('#linkGoBtn').addEventListener('click', async () => {
  const raw = $('#linkInput').value.trim();
  if (!/^https?:\/\//i.test(raw)) return toast('Incolla un link che inizia con https://');
  if (/youtube\.com|youtu\.be|drive\.google|docs\.google/i.test(raw)) {
    toast('YouTube e Google Drive funzionano solo nella versione online: la apro.', 4000);
    return openOnline();
  }
  closeSheets();
  try {
    const resp = await fetch(normalizeLink(raw));
    if (!resp.ok) throw new Error('HTTP ' + resp.status);
    const type = resp.headers.get('content-type') || '';
    if (type.includes('text/html')) throw new Error('il link porta a una pagina, non a un file');
    const total = +resp.headers.get('content-length') || 0;
    const reader = resp.body.getReader();
    const parts = []; let got = 0;
    toast('Scarico il file…');
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value); got += value.length;
      if (total) $('#toast').textContent = `Scarico il file… ${Math.round((got / total) * 100)}%`;
    }
    let name = decodeURIComponent(new URL(raw).pathname.split('/').pop() || 'audio');
    const cd = resp.headers.get('content-disposition');
    const m = cd && /filename\*?=(?:UTF-8'')?"?([^";]+)/i.exec(cd);
    if (m) name = decodeURIComponent(m[1]);
    const file = new File(parts, name, { type: type || 'application/octet-stream' });
    await transcribeFile(file, name.replace(/\.[^.]+$/, ''));
  } catch (e) {
    showError(`Non riesco a scaricare questo link (${e.message}). Il sito potrebbe bloccare le app: prova la versione online.`, e);
  }
});

/* ------------------------------------------------------------------ Registrazione */
let recorder = null, recChunks = [], recStart = 0, recTimer = null;
async function startRecording() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    recorder = new MediaRecorder(stream);
    recChunks = [];
    recorder.ondataavailable = (e) => e.data.size && recChunks.push(e.data);
    recorder.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      clearInterval(recTimer);
      $('#recDot').classList.remove('on');
      $('#recBtn').textContent = 'Avvia';
      if (!recChunks.length) return;
      const type = recorder.mimeType || 'audio/webm';
      const name = `Registrazione ${new Date().toLocaleString('it-IT').replace(/[/:]/g, '-')}`;
      const file = new File(recChunks, `${name}.${type.includes('mp4') ? 'm4a' : 'webm'}`, { type });
      $('#scrim').classList.remove('show');
      $$('.sheet.show').forEach((s) => s.classList.remove('show'));
      await transcribeFile(file, name);
    };
    recorder.start(1000);
    recStart = Date.now();
    $('#recDot').classList.add('on');
    $('#recBtn').textContent = 'Ferma e trascrivi';
    recTimer = setInterval(() => { $('#recTime').textContent = ts((Date.now() - recStart) / 1000, ',', false).slice(3); }, 500);
  } catch (e) {
    showError('Microfono non disponibile: controlla i permessi del browser.', e);
  }
}
function stopRecording() { if (recorder?.state === 'recording') recorder.stop(); }
$('#recBtn').addEventListener('click', () => (recorder?.state === 'recording' ? stopRecording() : startRecording()));

/* ------------------------------------------------------------------ Risultato */
let current = null;
function esc(t) { return t.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c])); }

function openResult(rec) {
  current = rec;
  $('#resTitle').textContent = rec.title;
  $('#resMeta').textContent = `${ts(rec.duration, ',', false)} · ${rec.language} · qualità ${String(rec.model).toLowerCase()} · ${new Date(rec.createdAt).toLocaleString('it-IT')}`;
  $('#resText').innerHTML = paragraphs(rec.segments).map((p) =>
    `<p>${settings.timestamps ? `<span class="t">${ts(p.start, ',', false)}</span>` : ''}${esc(p.text).replace(/\[\?\]/g, '<mark class="unsure" title="Punto incerto: verifica ascoltando l\'audio">[?]</mark>')}</p>`).join('');
  const nUnsure = (rec.segments || []).reduce((n, x) => n + (x.text.match(/\[\?\]/g) || []).length, 0);
  if (nUnsure) $('#resMeta').textContent += ` · ${nUnsure} ${nUnsure === 1 ? 'punto incerto' : 'punti incerti'} [?]`;
  const keys = settings.formats.length ? settings.formats : Object.keys(FORMATS);
  $('#formatButtons').innerHTML = keys.map((k) =>
    `<button class="fmt-btn" data-fmt="${k}">⬇ ${FORMATS[k].label}<small>.${FORMATS[k].ext}</small></button>`).join('');
  show('result');
}

function downloadBlob({ name, blob }) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}
$('#formatButtons').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-fmt]'); if (!b || !current) return;
  try { downloadBlob(await exportFile(current, b.dataset.fmt, settings.timestamps)); logInfo('Esportato', b.dataset.fmt); }
  catch (err) { showError('Esportazione non riuscita: ' + err.message, err); }
});
$('#zipBtn').addEventListener('click', async () => {
  if (!current) return;
  const keys = settings.formats.length ? settings.formats : ['txt'];
  try { downloadBlob(await exportZip(current, keys, settings.timestamps)); logInfo('Esportato ZIP', keys.join(',')); }
  catch (err) { showError('Esportazione non riuscita: ' + err.message, err); }
});
$('#copyBtn').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(fullText(current)); toast('Testo copiato'); }
  catch (_) { toast('Copia non riuscita'); }
});
$('#shareBtn').addEventListener('click', async () => {
  if (!current) return;
  try {
    const f = await exportFile(current, settings.formats[0] || 'txt', settings.timestamps);
    const file = new File([f.blob], f.name, { type: f.blob.type });
    if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: current.title });
    else if (navigator.share) await navigator.share({ title: current.title, text: fullText(current) });
    else { await navigator.clipboard.writeText(fullText(current)); toast('Condivisione non disponibile: testo copiato'); }
  } catch (_) { /* annullata dall'utente */ }
});

/* ------------------------------------------------------------------ Archivio */
function itemHtml(r) {
  const words = r.segments.reduce((n, s) => n + s.text.split(/\s+/).length, 0);
  return `<div class="item" data-id="${r.id}">
    <div class="item-badge">${(r.language || '··').slice(0, 2).toUpperCase()}</div>
    <button class="item-body" data-open-id="${r.id}">
      <div class="item-title">${esc(r.title)}</div>
      <div class="item-sub">${ts(r.duration, ',', false)} · ${words} parole · ${new Date(r.createdAt).toLocaleDateString('it-IT')}</div>
    </button>
    <button class="icon-btn" data-del="${r.id}" aria-label="Elimina"><svg><use href="#i-trash"/></svg></button>
  </div>`;
}
async function renderArchive() {
  const all = await store.list().catch(() => []);
  $('#archiveList').innerHTML = all.map(itemHtml).join('');
  $('#archiveEmpty').hidden = all.length > 0;
  $('#archiveCount').textContent = all.length;
}
async function renderRecent() {
  const all = await store.list().catch(() => []);
  $('#archiveCount').textContent = all.length;
  $('#recentWrap').hidden = !all.length;
  $('#recentList').innerHTML = all.slice(0, 3).map(itemHtml).join('');
}
document.addEventListener('click', async (e) => {
  const o = e.target.closest('[data-open-id]');
  if (o) { const r = await store.get(o.dataset.openId); if (r) openResult(r); }
  const d = e.target.closest('[data-del]');
  if (d && confirm('Eliminare questa trascrizione dal dispositivo?')) {
    await store.remove(d.dataset.del); renderArchive(); renderRecent();
  }
});

/* ------------------------------------------------------------------ Offline */
$('#preloadBtn').addEventListener('click', async () => {
  if (busy) return;
  if (!navigator.onLine) return toast('Serve internet (meglio il Wi-Fi) per scaricare il modello.');
  busy = true;
  show('processing');
  $('#procTitle').textContent = 'Preparazione per l\'uso offline';
  $('#liveText').textContent = '';
  setProgress(0);
  markBusy('download del modello');
  try {
    stage('Controllo i file da scaricare…');
    const info = await downloadModel((loaded, total, file) => {
      setProgress(total ? (loaded / total) * 100 : 0, total ? fmtMB(total) : '');
      stage('Scarico il modello di trascrizione…', `${fmtMB(loaded)}${total ? ' di ' + fmtMB(total) : ''} · ${file.split('/').pop()}`);
    });
    await fetch('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', { mode: 'cors' }).catch(() => {});
    setProgress(100, 'pronto');
    logInfo(`Modello pronto per l'uso offline: ${info.key} (${info.variant})`);
    toast(`Pronto: modello «${QUALITIES[info.key][0]}» salvato nel dispositivo. Ora funziona anche senza internet.`, 5000);
  } catch (e) {
    show('home');
    showError(e.message, e);
  } finally {
    busy = false;
    clearBusy();
    if ($('#processing').classList.contains('active')) show('home');
    renderSettings();
  }
});

async function refreshStorageInfo() {
  try {
    const { usage, quota } = await navigator.storage.estimate();
    const persisted = await navigator.storage.persisted?.();
    $('#storageInfo').textContent = `Spazio usato dall'app: ${fmtMB(usage)} su ${fmtMB(quota)} disponibili.` +
      (persisted ? ' Dati protetti dalla pulizia automatica.' : '');
  } catch (_) { $('#storageInfo').textContent = 'Spazio usato: non disponibile.'; }
}
$('#clearModelsBtn').addEventListener('click', async () => {
  if (!confirm('Eliminare i modelli scaricati? Le trascrizioni restano. Servirà internet per riscaricarli.')) return;
  for (const k of await caches.keys()) if (k.includes('transformers')) await caches.delete(k);
  worker?.terminate(); worker = null; loadedKey = null; engineInfo = null;
  settings.offlineReady = null; saveSettings(); renderSettings(); refreshStorageInfo();
  toast('Modelli eliminati');
});

/* ------------------------------------------------------------------ Pulsanti registro */
async function copyLog() {
  try { await navigator.clipboard.writeText(fullLog()); toast('Registro copiato: incollalo dove ti serve'); }
  catch (_) {
    // ripiego: seleziona il testo così si può copiare a mano
    openSheet('logSheet');
    const r = document.createRange(); r.selectNodeContents($('#logBox'));
    const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
    toast('Tieni premuto sul testo selezionato e scegli Copia');
  }
}
$('#logCopyBtn').addEventListener('click', copyLog);
$('#errCopyBtn').addEventListener('click', copyLog);
$('#logSaveBtn').addEventListener('click', () => downloadBlob({
  name: `loadscribe-registro-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.txt`,
  blob: new Blob([fullLog()], { type: 'text/plain' }),
}));
$('#logClearBtn').addEventListener('click', () => {
  logLines = []; try { localStorage.removeItem(LOG_KEY); } catch (_) {}
  $('#logBox').textContent = fullLog(); toast('Registro svuotato');
});

/* ------------------------------------------------------------------ Avvio */
async function registerSW() {
  if (!('serviceWorker' in navigator)) return;
  try {
    await navigator.serviceWorker.register('./sw.js');
    // Il service worker abilita il multi-thread (isolamento): serve un solo ricaricamento iniziale.
    if (!self.crossOriginIsolated && !sessionStorage.getItem('ls-reloaded')) {
      await navigator.serviceWorker.ready;
      if (navigator.serviceWorker.controller || (await navigator.serviceWorker.getRegistration())?.active) {
        sessionStorage.setItem('ls-reloaded', '1');
        location.reload();
      }
    }
  } catch (e) { logError('Service worker non registrato:', e); }
}

function checkPreviousCrash() {
  let prev = null;
  try { prev = JSON.parse(localStorage.getItem(CRASH_KEY) || 'null'); } catch (_) {}
  if (!prev) return;
  clearBusy();
  const order = ['turbo', 'small', 'base'];
  const lower = order[Math.min(order.indexOf(prev.quality) + 1, order.length - 1)];
  logError(`L'app si è chiusa all'improvviso durante: ${prev.what} (qualità ${prev.quality}). Probabile memoria insufficiente.`);
  const advice = prev.quality !== 'base'
    ? ` Ti consiglio la qualità «${QUALITIES[lower][0]}»: tocca Qualità e sceglila.`
    : ' Chiudi le altre app e schede di Chrome e riprova.';
  setTimeout(() => showError(
    `L'ultima volta Loadscribe si è chiusa durante ${prev.what} con la qualità «${QUALITIES[prev.quality]?.[0] || prev.quality}». ` +
    `Di solito succede quando il telefono non ha abbastanza memoria per quel modello.` + advice), 400);
}

(async function init() {
  renderSettings();
  renderRecent();
  registerSW();
  gpu = await detectGpu();
  renderSettings();
  checkPreviousCrash();
  logInfo(`Avvio · WebGPU ${gpu.webgpu ? 'sì' : 'no'} · 16 bit ${gpu.f16 ? 'sì' : 'no'} · multi-thread ${self.crossOriginIsolated ? 'sì' : 'no'}`);
  // App aperta da "Condividi" o file di un'altra app (se supportato)
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async (params) => {
      for (const h of params.files || []) { const f = await h.getFile(); await transcribeFile(f, f.name.replace(/\.[^.]+$/, '')); }
    });
  }
})();

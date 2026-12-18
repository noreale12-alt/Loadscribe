// Loadscribe – lettura a flusso dell'audio dei file MP4 / M4A / MOV (anche video di ore).
// Legge l'indice del file, prende solo i pacchetti audio e li decodifica a blocchi
// con il decodificatore del dispositivo (WebCodecs): la memoria resta bassa.

const td = new TextDecoder('latin1');
const fourcc = (dv, o) => td.decode(new Uint8Array(dv.buffer, dv.byteOffset + o, 4));

/** Riconosce il formato reale guardando i primi byte (il nome del file può mentire). */
export async function sniffFormat(file) {
  const b = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const s = (o, n) => String.fromCharCode(...b.subarray(o, o + n));
  if (s(4, 4) === 'ftyp' || s(4, 4) === 'moov' || s(4, 4) === 'mdat' || s(4, 4) === 'free' || s(4, 4) === 'wide') return 'mp4';
  if (s(0, 3) === 'ID3') return 'mp3';
  if (s(0, 4) === 'RIFF') return 'wav';
  if (s(0, 4) === 'OggS') return 'ogg';
  if (s(0, 4) === 'fLaC') return 'flac';
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
  // sincronismo dei frame: MP3 (layer III) oppure AAC "ADTS"
  for (let i = 0; i < b.length - 1; i++) {
    if (b[i] === 0xff && (b[i + 1] & 0xe0) === 0xe0) {
      const layer = (b[i + 1] >> 1) & 3;
      if (layer === 1) return 'mp3';
      if (layer === 0 && (b[i + 1] & 0xf6) === 0xf0) return 'adts';
    }
  }
  return 'other';
}

/* ------------------------------------------------------------------ analisi MP4 */
function boxes(dv, start, end) {
  const out = [];
  let p = start;
  while (p + 8 <= end) {
    let size = dv.getUint32(p);
    const type = fourcc(dv, p + 4);
    let hdr = 8;
    if (size === 1) { size = Number(dv.getBigUint64(p + 8)); hdr = 16; } else if (size === 0) size = end - p;
    if (size < hdr || p + size > end) break;
    out.push({ type, start: p, body: p + hdr, end: p + size });
    p += size;
  }
  return out;
}
const child = (dv, box, type) => boxes(dv, box.body, box.end).find((b) => b.type === type);
const path = (dv, box, ...types) => types.reduce((b, t) => (b ? child(dv, b, t) : null), box);

function readDescLen(dv, p) {
  let len = 0, n = 0;
  for (; n < 4; n++) { const c = dv.getUint8(p + n); len = (len << 7) | (c & 0x7f); if (!(c & 0x80)) { n++; break; } }
  return { len, n };
}

/** Dall'esds: tipo di oggetto e configurazione del decodificatore (AudioSpecificConfig). */
function parseEsds(dv, esds) {
  let p = esds.body + 4; // version + flags
  if (dv.getUint8(p) !== 0x03) return null;
  let d = readDescLen(dv, p + 1); p += 1 + d.n;
  p += 2; // ES_ID
  const flags = dv.getUint8(p); p += 1;
  if (flags & 0x80) p += 2;
  if (flags & 0x40) p += 1 + dv.getUint8(p);
  if (flags & 0x20) p += 2;
  if (dv.getUint8(p) !== 0x04) return null;
  d = readDescLen(dv, p + 1); p += 1 + d.n;
  const oti = dv.getUint8(p);
  p += 13;
  let asc = null;
  if (dv.getUint8(p) === 0x05) {
    d = readDescLen(dv, p + 1); p += 1 + d.n;
    asc = new Uint8Array(dv.buffer.slice(dv.byteOffset + p, dv.byteOffset + p + d.len));
  }
  return { oti, asc };
}

/** Legge l'indice del file e restituisce la traccia audio con la posizione di ogni pacchetto. */
export async function parseMp4(file) {
  // cerca il blocco "moov" tra i blocchi principali (può essere all'inizio o alla fine)
  let pos = 0, moov = null;
  while (pos + 8 <= file.size) {
    const h = new DataView(await file.slice(pos, pos + 16).arrayBuffer());
    let size = h.getUint32(0);
    const type = fourcc(h, 4);
    if (size === 1) size = Number(h.getBigUint64(8)); else if (size === 0) size = file.size - pos;
    if (size < 8) break;
    if (type === 'moov') { moov = new DataView(await file.slice(pos, pos + size).arrayBuffer()); break; }
    pos += size;
  }
  if (!moov) throw new Error('indice del file (moov) non trovato');
  const root = { body: 8, end: moov.byteLength };

  for (const trak of boxes(moov, root.body, root.end).filter((b) => b.type === 'trak')) {
    const mdia = child(moov, trak, 'mdia');
    const hdlr = mdia && child(moov, mdia, 'hdlr');
    if (!hdlr || fourcc(moov, hdlr.body + 8) !== 'soun') continue;

    const mdhd = child(moov, mdia, 'mdhd');
    const v = moov.getUint8(mdhd.body);
    const timescale = moov.getUint32(mdhd.body + (v === 1 ? 20 : 12));
    const stbl = path(moov, mdia, 'minf', 'stbl');
    const stsd = child(moov, stbl, 'stsd');

    // descrizione del formato audio
    const entry = boxes(moov, stsd.body + 8, stsd.end)[0];
    const fmt = entry.type;
    const sv = moov.getUint16(entry.body + 8);
    let channels = moov.getUint16(entry.body + 16);
    let sampleRate = moov.getUint32(entry.body + 24) >>> 16;
    let childStart = entry.body + 28 + (sv === 1 ? 16 : sv === 2 ? 36 : 0);
    if (sv === 2) { sampleRate = Math.round(moov.getFloat64(entry.body + 32)); channels = moov.getUint32(entry.body + 40); }
    let codec = null, description;
    if (fmt === 'mp4a') {
      let esds = boxes(moov, childStart, entry.end).find((b) => b.type === 'esds');
      if (!esds) { const wave = boxes(moov, childStart, entry.end).find((b) => b.type === 'wave'); esds = wave && child(moov, wave, 'esds'); }
      const e = esds && parseEsds(moov, esds);
      if (e?.oti === 0x40 && e.asc?.length) {
        const aot = e.asc[0] >> 3;
        codec = `mp4a.40.${aot === 31 ? 32 + (((e.asc[0] & 7) << 3) | (e.asc[1] >> 5)) : aot}`;
        description = e.asc;
        // la frequenza vera è nell'AudioSpecificConfig
        const idx = ((e.asc[0] & 7) << 1) | (e.asc[1] >> 7);
        const rates = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
        if (rates[idx]) sampleRate = rates[idx];
        const ch = (e.asc[1] >> 3) & 0x0f;
        if (ch) channels = ch;
      } else if (e && (e.oti === 0x6b || e.oti === 0x69)) codec = 'mp3';
    } else if (fmt === '.mp3') codec = 'mp3';
    else if (fmt === 'Opus') {
      codec = 'opus';
      const dops = boxes(moov, childStart, entry.end).find((b) => b.type === 'dOps');
      if (dops) {
        // dOps (big endian) → OpusHead (little endian) per WebCodecs
        const b = dops.body;
        const head = new Uint8Array(19);
        head.set([79, 112, 117, 115, 72, 101, 97, 100, 1]);
        head[9] = moov.getUint8(b + 1);
        const pre = moov.getUint16(b + 2), rate = moov.getUint32(b + 4), gain = moov.getInt16(b + 8);
        new DataView(head.buffer).setUint16(10, pre, true);
        new DataView(head.buffer).setUint32(12, rate, true);
        new DataView(head.buffer).setInt16(16, gain, true);
        head[18] = moov.getUint8(b + 10);
        description = head;
        channels = head[9];
        sampleRate = 48000;
      }
    }

    // tabelle dei pacchetti
    const stsz = child(moov, stbl, 'stsz') || child(moov, stbl, 'stz2');
    const stsc = child(moov, stbl, 'stsc');
    const stco = child(moov, stbl, 'stco') || child(moov, stbl, 'co64');
    if (!stsz || !stsc || !stco) continue;
    const fixed = moov.getUint32(stsz.body + 4);
    const count = moov.getUint32(stsz.body + 8);
    const sizes = new Uint32Array(count);
    for (let i = 0; i < count; i++) sizes[i] = fixed || moov.getUint32(stsz.body + 12 + i * 4);

    const nChunks = moov.getUint32(stco.body + 4);
    const is64 = stco.type === 'co64';
    const chunkOff = new Float64Array(nChunks);
    for (let i = 0; i < nChunks; i++) {
      chunkOff[i] = is64 ? Number(moov.getBigUint64(stco.body + 8 + i * 8)) : moov.getUint32(stco.body + 8 + i * 4);
    }
    const nSc = moov.getUint32(stsc.body + 4);
    const sc = [];
    for (let i = 0; i < nSc; i++) {
      const o = stsc.body + 8 + i * 12;
      sc.push([moov.getUint32(o) - 1, moov.getUint32(o + 4)]);
    }
    const offsets = new Float64Array(count);
    let s = 0;
    for (let k = 0; k < sc.length && s < count; k++) {
      const first = sc[k][0], per = sc[k][1];
      const last = k + 1 < sc.length ? sc[k + 1][0] : nChunks;
      for (let c = first; c < last && s < count; c++) {
        let off = chunkOff[c];
        for (let j = 0; j < per && s < count; j++, s++) { offsets[s] = off; off += sizes[s]; }
      }
    }

    // durata totale (dalla tabella dei tempi)
    const stts = child(moov, stbl, 'stts');
    let ticks = 0;
    if (stts) {
      const n = moov.getUint32(stts.body + 4);
      for (let i = 0; i < n; i++) ticks += moov.getUint32(stts.body + 8 + i * 8) * moov.getUint32(stts.body + 12 + i * 8);
    }
    return { codec, description, sampleRate, channels, count, offsets, sizes, duration: ticks / timescale, format: fmt };
  }
  throw new Error('nessuna traccia audio nel file');
}

/* ------------------------------------------------------------------ ricampionamento */
async function toMono16k(chans, sr) {
  const len = chans[0].length;
  if (!len) return new Float32Array(0);
  const mono = new Float32Array(len);
  for (const c of chans) for (let i = 0; i < len; i++) mono[i] += c[i];
  if (chans.length > 1) for (let i = 0; i < len; i++) mono[i] /= chans.length;
  if (sr === 16000) return mono;
  const ctx = new OfflineAudioContext(1, Math.max(1, Math.round((len * 16000) / sr)), 16000);
  const buf = ctx.createBuffer(1, len, sr);
  buf.copyToChannel(mono, 0);
  const src = ctx.createBufferSource();
  src.buffer = buf; src.connect(ctx.destination); src.start();
  return (await ctx.startRendering()).getChannelData(0);
}

/** Il dispositivo sa decodificare questa traccia? */
export async function canDecode(info) {
  if (typeof AudioDecoder === 'undefined' || !info.codec) return false;
  try {
    const r = await AudioDecoder.isConfigSupported({
      codec: info.codec, sampleRate: info.sampleRate, numberOfChannels: info.channels,
      ...(info.description ? { description: info.description } : {}),
    });
    return !!r.supported;
  } catch (_) { return false; }
}

/**
 * Decodifica l'audio a blocchi di circa `pieceSec` secondi.
 * Restituisce pezzi { samples: Float32Array a 16 kHz mono }.
 */
export async function* decodeMp4Audio(file, info, { pieceSec = 150, onProgress } = {}) {
  let pending = [];
  let pendingFrames = 0;
  let err = null;
  let outRate = info.sampleRate, outCh = info.channels;
  const decoder = new AudioDecoder({
    output: (ad) => {
      try {
        outRate = ad.sampleRate; outCh = ad.numberOfChannels;
        const frames = ad.numberOfFrames;
        const chans = [];
        for (let c = 0; c < ad.numberOfChannels; c++) {
          const a = new Float32Array(frames);
          ad.copyTo(a, { planeIndex: c, format: 'f32-planar' });
          chans.push(a);
        }
        pending.push(chans);
        pendingFrames += frames;
      } finally { ad.close(); }
    },
    error: (e) => { err = e; },
  });
  decoder.configure({
    codec: info.codec, sampleRate: info.sampleRate, numberOfChannels: info.channels,
    ...(info.description ? { description: info.description } : {}),
  });

  const takePiece = async () => {
    const chans = Array.from({ length: outCh }, () => new Float32Array(pendingFrames));
    let o = 0;
    for (const part of pending) {
      for (let c = 0; c < outCh; c++) chans[c].set(part[Math.min(c, part.length - 1)], o);
      o += part[0].length;
    }
    pending = []; pendingFrames = 0;
    return toMono16k(chans, outRate);
  };

  // lettura a finestre del file: ogni finestra copre più pacchetti consecutivi
  const WIN = 4 * 1024 * 1024;
  let winStart = -1, winBuf = null;
  let ts = 0;
  const BATCH = 400;
  for (let i = 0; i < info.count; i += BATCH) {
    const end = Math.min(info.count, i + BATCH);
    for (let s = i; s < end; s++) {
      const off = info.offsets[s], size = info.sizes[s];
      if (!size) continue;
      if (winBuf === null || off < winStart || off + size > winStart + winBuf.byteLength) {
        winStart = off;
        winBuf = new Uint8Array(await file.slice(off, Math.min(file.size, off + Math.max(WIN, size))).arrayBuffer());
      }
      const data = winBuf.subarray(off - winStart, off - winStart + size);
      decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp: ts, data }));
      ts += 1;
      if (err) throw err;
    }
    await decoder.flush();
    if (err) throw err;
    onProgress?.(end / info.count);
    if (pendingFrames >= pieceSec * outRate) yield { samples: await takePiece() };
  }
  if (pendingFrames) yield { samples: await takePiece() };
  decoder.close();
}

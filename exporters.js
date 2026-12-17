// Pulizia del testo e creazione dei file: TXT, Word, PDF, SRT, VTT, Markdown, JSON.
import { zipFiles } from './zip.js';

const L = "[\\p{L}\\p{N}'’]";
const LOOP_PHRASE = new RegExp(
  `(?<![\\p{L}\\p{N}])((?:${L}+[\\s,;.]+){1,7}?${L}+)(?:[\\s,.;]+\\1(?![\\p{L}\\p{N}])){2,}`, 'giu');
const LOOP_WORD = new RegExp(`(?<![\\p{L}\\p{N}])(${L}+)(?:[\\s,.;]+\\1(?![\\p{L}\\p{N}])){4,}`, 'giu');

/** Toglie le ripetizioni in loop tipiche di Whisper ("di un estintore di un estintore di un…"). */
export function removeLoops(text) {
  let prev;
  do {
    prev = text;
    text = text.replace(LOOP_PHRASE, '$1').replace(LOOP_WORD, '$1');
  } while (prev !== text);
  return text;
}

// Frasi che Whisper "inventa" nei silenzi o a fine blocco (tipiche dei sottotitoli dei video).
const HALLUCINATIONS = [
  'grazie a tutti', 'grazie', 'grazie mille', 'grazie per la visione', 'grazie per l\'attenzione',
  'sottotitoli a cura di qtss', 'sottotitoli creati dalla comunità amara.org', 'iscriviti al canale',
  'thank you', 'thanks for watching', 'thank you for watching',
];
// Solo la prima lettera può essere maiuscola o minuscola; dopo la frase deve iniziarne
// un'altra (maiuscola) oppure finire il testo: così "grazie a tutti voi" resta.
const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const H_ALT = HALLUCINATIONS.map((h) => `[${h[0].toUpperCase()}${h[0]}]${esc(h.slice(1))}`).join('|');
const H_RE = new RegExp(`(^|[.!?…]\\s+|\\s)(?:${H_ALT})(?:[.!?…]+(?=\\s|$)|(?=\\s+\\p{Lu}|\\s*$))`, 'gu');

/** Toglie le frasi inventate. Alla fine della registrazione le lascia: lì possono essere vere. */
export function removeHallucinations(segs) {
  const out = [];
  segs.forEach((s, i) => {
    const isLast = i >= segs.length - 2;
    if (isLast) { out.push(s); return; }
    const text = s.text.replace(H_RE, '$1').replace(/\s{2,}/g, ' ').trim();
    if (text && !/^[.!?…,\s]*$/.test(text)) out.push({ ...s, text });
  });
  return out;
}

// Soglie dei valori di sicurezza di Whisper (stesse convenzioni del modello originale).
export const CONF = {
  dropNoSpeech: 0.6,   // probabilità che lì non si parli…
  dropLogprob: -0.8,   // …insieme a una sicurezza bassa → era silenzio: si toglie
  markLogprob: -0.75,  // sicurezza media della frase sotto questa soglia → [?]
  markNoSpeech: 0.45,  // possibile silenzio → [?]
  markTemp: 0.4,       // il modello ha dovuto "ritentare" la frase → [?]
  markWord: 0.35,      // parola singola poco sicura → [?] dopo la parola
};

/**
 * Usa i valori di sicurezza restituiti dal server:
 * toglie le frasi che erano quasi certamente silenzio e segna con [?] quelle incerte.
 * Restituisce { segs, dropped, marked, scored } (scored = quante frasi avevano i valori).
 */
export function applyConfidence(segs) {
  const out = [];
  let dropped = 0, marked = 0, scored = 0;
  for (const s of segs) {
    const lp = s.avg_logprob, ns = s.no_speech_prob, cr = s.compression_ratio, tp = s.temperature;
    const has = lp != null || ns != null;
    if (has) scored++;
    if ((ns != null && lp != null && ns >= CONF.dropNoSpeech && lp <= CONF.dropLogprob) ||
        (cr != null && lp != null && cr > 2.6 && lp < -0.6)) {
      dropped++;
      continue;
    }
    let text = s.text.trim();
    const words = Array.isArray(s.words) && s.words.some((w) => w.probability != null) ? s.words : null;
    let flagged = false;
    if (words) {
      // segno solo le singole parole poco sicure
      const parts = words.map((w) => {
        const t = String(w.word ?? '');
        if (w.probability != null && w.probability < CONF.markWord && /[\p{L}\p{N}]/u.test(t)) { flagged = true; return t.replace(/(\S+)\s*$/u, '$1 [?]'); }
        return t;
      });
      const rebuilt = parts.join('').replace(/\s+/g, ' ').trim();
      if (rebuilt) text = rebuilt;
    }
    const segUncertain = (lp != null && lp < CONF.markLogprob) || (ns != null && ns > CONF.markNoSpeech) ||
      (tp != null && tp >= CONF.markTemp);
    if (segUncertain && !flagged) { text = text.replace(/\s*$/, ' [?]'); flagged = true; }
    if (flagged) marked++;
    out.push({ start: s.start, end: s.end, text });
  }
  return { segs: out, dropped, marked, scored };
}

const norm = (w) => w.toLowerCase().replace(/\[\?\]/g, '').replace(/[^\p{L}\p{N}']/gu, '');

/** Se il testo nuovo ricomincia ripetendo la fine del precedente (≥ 3 parole), toglie la ripetizione. */
export function trimOverlap(prev, cur) {
  const a = prev.split(/\s+/).filter((w) => w !== '[?]'), b = cur.split(/\s+/);
  const max = Math.min(15, a.length, b.length);
  for (let k = max; k >= 3; k--) {
    let same = true;
    for (let i = 0; i < k; i++) {
      if (norm(a[a.length - k + i]) !== norm(b[i])) { same = false; break; }
    }
    if (same) return b.slice(k).join(' ').trim();
  }
  return cur;
}

// Parole comuni che, a metà frase, vanno sempre in minuscolo (mai nomi propri).
const COMMON = new Set(('che se e ed o oppure ma però perché poiché quindi poi allora anche ancora magari giusto ' +
  'sicuramente molto non il lo la i gli le un uno una dei delle degli del della dello di da in con su per tra fra ' +
  'dove come quando mentre questo questa questi queste quello quella quelli quelle cosa così ci ne si noi voi loro ' +
  'io tu lui lei è sono ha hanno abbiamo dobbiamo possiamo bisogna deve devono può importa infatti appunto diciamo ' +
  'cioè ovvero ok allo alla al ai agli nel nella nei negli sul sulla sui dal dalla dai già sempre solo solamente ' +
  'effettivamente praticamente veramente invece inoltre comunque tutto tutti tutte ogni altro altri altra').split(' '));
const isAcronym = (w) => /\d/.test(w) || (w.length > 1 && w === w.toUpperCase());
const lowerFirst = (t) => t.replace(/^(\s*)(\p{Lu})/u, (m, sp, c) => sp + c.toLowerCase());

/**
 * Ricuce i pezzi: dove un pezzo finisce senza punteggiatura, mette il punto se c'è una pausa,
 * altrimenti continua la frase con la minuscola. Dentro il testo corregge le maiuscole
 * sbagliate a metà frase sulle parole comuni.
 */
export function fixJoins(segs, pause = 0.8) {
  const out = segs.map((s) => ({ ...s }));
  for (let i = 0; i < out.length; i++) {
    // maiuscole a metà frase dentro lo stesso pezzo: "innesco Che formano"
    // (?![\p{L}\p{N}]) esclude le sigle: "ONU" non diventa "oNU"
    out[i].text = out[i].text.replace(/([\p{Ll}\d,])(\s+)(\p{Lu}[\p{Ll}'’]*)(?![\p{L}\p{N}])/gu, (m, before, sp, word) => {
      const bare = word.replace(/['’].*$/, '').toLowerCase();
      return COMMON.has(bare) ? before + sp + word.toLowerCase() : m;
    });
    if (i === 0) continue;
    const prev = out[i - 1], cur = out[i];
    const prevText = prev.text.replace(/\s*\[\?\]\s*$/, '');
    if (/[.!?…:;,]["»”]?$/.test(prevText.trim()) || /\.\.\.$/.test(prevText.trim())) continue;
    const gap = (cur.start ?? 0) - (prev.end ?? cur.start ?? 0);
    const first = (cur.text.trim().match(/^[\p{L}\p{N}]+/u) || [''])[0];
    if (gap >= pause) {
      // pausa vera: chiudo la frase precedente
      prev.text = prev.text.replace(/(\s*\[\?\])?\s*$/, (m, q) => '.' + (q || ''));
      cur.text = cur.text.replace(/^(\s*)(\p{Ll})/u, (m, sp, c) => sp + c.toUpperCase());
    } else if (first && !isAcronym(first) && COMMON.has(first.toLowerCase())) {
      // nessuna pausa: la frase continua (solo parole comuni, mai nomi propri)
      cur.text = lowerFirst(cur.text);
    }
  }
  // Dopo un punto (non dopo i puntini di sospensione) la frase inizia con la maiuscola.
  const upper = (t) => t.replace(/^(\s*)(\p{Ll})/u, (m, sp, c) => sp + c.toUpperCase());
  for (let i = 0; i < out.length; i++) {
    out[i].text = out[i].text.replace(/((?:^|[^.])[.!?])(\s+)(\p{Ll})/gu, (m, p, sp, c) => p + sp + c.toUpperCase());
    const prevEnd = i === 0 ? '.' : out[i - 1].text.replace(/\s*\[\?\]\s*$/, '').trim().slice(-3);
    if (i === 0 || (/[.!?]["»”]?$/.test(prevEnd) && !/\.\.\.$/.test(prevEnd))) out[i].text = upper(out[i].text);
  }
  return out;
}

/** Pulisce i segmenti: loop, segmenti vuoti, segmenti identici e ripetizioni ai bordi. */
export function cleanSegments(segs) {
  const out = [];
  for (const s of segs) {
    const text = removeLoops(s.text).replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const last = out[out.length - 1];
    if (last && last.text.toLowerCase() === text.toLowerCase()) {
      last.end = s.end ?? last.end;
      continue;
    }
    const trimmed = last ? trimOverlap(last.text, text) : text;
    if (!trimmed) { last.end = s.end ?? last.end; continue; }
    out.push({ start: s.start, end: s.end ?? s.start, text: trimmed });
  }
  return fixJoins(removeHallucinations(out));
}

const SENTENCE_END = /[.?!…]["»”]?$/;

/** Paragrafi: si va a capo solo a fine frase, su una pausa o quando il paragrafo è lungo. */
export function paragraphs(segs, target = 700, hardMax = 2000) {
  const out = [];
  let cur = [], start = 0, prevEnd = null;
  for (const s of segs) {
    if (cur.length) {
      const gap = s.start - (prevEnd ?? s.start);
      const len = cur.reduce((n, t) => n + t.length, 0);
      const atEnd = SENTENCE_END.test(cur[cur.length - 1]);
      if ((atEnd && (gap > 1.5 || len > target)) || len > hardMax) {
        out.push({ start, text: cur.join(' ') });
        cur = [];
      }
    }
    if (!cur.length) start = s.start;
    cur.push(s.text);
    prevEnd = s.end;
  }
  if (cur.length) out.push({ start, text: cur.join(' ') });
  return out;
}

export function ts(sec, sep = ',', millis = true) {
  sec = Math.max(0, sec || 0);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  const base = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return millis ? `${base}${sep}${String(Math.floor((sec % 1) * 1000)).padStart(3, '0')}` : base;
}

export function fullText(rec) {
  return paragraphs(rec.segments).map((p) => p.text).join('\n\n');
}

function header(rec) {
  return [
    `File: ${rec.source || rec.title}`,
    `Durata: ${ts(rec.duration, ',', false)}`,
    `Lingua: ${rec.language || 'automatica'}`,
    `Data: ${new Date(rec.createdAt).toLocaleString('it-IT')}`,
  ];
}

const toTxt = (rec, withTs) => withTs
  ? rec.segments.map((s) => `[${ts(s.start, ',', false)}] ${s.text}`).join('\n') + '\n'
  : fullText(rec) + '\n';

const toMd = (rec, withTs) => [
  `# ${rec.title}`, '', ...header(rec).map((h) => `- ${h}`), '',
  ...paragraphs(rec.segments).flatMap((p) => [withTs ? `**[${ts(p.start, ',', false)}]** ${p.text}` : p.text, '']),
].join('\n');

const toSrt = (rec) => rec.segments
  .map((s, i) => `${i + 1}\n${ts(s.start)} --> ${ts(s.end)}\n${s.text}\n`).join('\n');

const toVtt = (rec) => 'WEBVTT\n\n' + rec.segments
  .map((s) => `${ts(s.start, '.')} --> ${ts(s.end, '.')}\n${s.text}\n`).join('\n');

const toJson = (rec) => JSON.stringify({
  titolo: rec.title,
  file: rec.source,
  durata_secondi: Math.round(rec.duration * 100) / 100,
  lingua: rec.language,
  modello: rec.model,
  testo: fullText(rec),
  segmenti: rec.segments.map((s) => ({
    inizio: Math.round(s.start * 100) / 100, fine: Math.round(s.end * 100) / 100, testo: s.text,
  })),
}, null, 2);

const xml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');

function toDocx(rec, withTs) {
  const run = (text, props = '') =>
    `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
  const para = (runs, spacing = '<w:spacing w:after="160" w:line="300" w:lineRule="auto"/>') =>
    `<w:p><w:pPr>${spacing}</w:pPr>${runs}</w:p>`;
  const body = [
    para(run(rec.title, '<w:b/><w:sz w:val="36"/><w:color w:val="5A1FB8"/>')),
    para(run(header(rec).join('  ·  '), '<w:i/><w:sz w:val="18"/><w:color w:val="777777"/>')),
    ...paragraphs(rec.segments).map((p) => para(
      (withTs ? run(`[${ts(p.start, ',', false)}] `, '<w:b/><w:color w:val="C2185B"/>') : '') + run(p.text))),
  ].join('');
  const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
  const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/><w:lang w:val="it-IT"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`;
  return zipFiles([
    { name: '[Content_Types].xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>` },
    { name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>` },
    { name: 'word/_rels/document.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    { name: 'word/document.xml', data: doc },
    { name: 'word/styles.xml', data: styles },
  ]);
}

let jsPdfPromise = null;
function loadJsPdf() {
  if (window.jspdf) return Promise.resolve(window.jspdf.jsPDF);
  jsPdfPromise ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
    s.crossOrigin = 'anonymous';
    s.onload = () => resolve(window.jspdf.jsPDF);
    s.onerror = () => { jsPdfPromise = null; reject(new Error('Libreria PDF non disponibile: apri l\'app una volta con internet.')); };
    document.head.appendChild(s);
  });
  return jsPdfPromise;
}

// I caratteri del PDF standard coprono l'italiano; normalizzo solo virgolette e simboli rari.
const pdfSafe = (t) => t.replace(/[‘’]/g, "'").replace(/[“”«»]/g, '"').replace(/[–—]/g, '-')
  .replace(/…/g, '...').replace(/\u2011/g, '-').replace(/[^\u0000-\u00FF€]/g, '');

async function toPdf(rec, withTs) {
  const JsPDF = await loadJsPdf();
  const pdf = new JsPDF({ unit: 'mm', format: 'a4' });
  const W = 210, M = 18, maxW = W - 2 * M;
  let y = 22;
  const write = (text, size, style = 'normal', color = [20, 20, 30], gap = 2) => {
    pdf.setFont('helvetica', style); pdf.setFontSize(size); pdf.setTextColor(...color);
    const lh = size * 0.42;
    for (const line of pdf.splitTextToSize(pdfSafe(text), maxW)) {
      if (y > 297 - 18) { pdf.addPage(); y = 20; }
      pdf.text(line, M, y); y += lh;
    }
    y += gap;
  };
  write(rec.title, 18, 'bold', [90, 31, 184], 1);
  write(header(rec).join('  ·  '), 8.5, 'italic', [120, 120, 120], 5);
  for (const p of paragraphs(rec.segments)) {
    write((withTs ? `[${ts(p.start, ',', false)}] ` : '') + p.text, 11, 'normal', [20, 20, 30], 3);
  }
  return new Uint8Array(pdf.output('arraybuffer'));
}

export const FORMATS = {
  txt: { label: 'Testo', ext: 'txt', mime: 'text/plain', make: toTxt },
  docx: { label: 'Word', ext: 'docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', make: toDocx },
  pdf: { label: 'PDF', ext: 'pdf', mime: 'application/pdf', make: toPdf },
  srt: { label: 'Sottotitoli SRT', ext: 'srt', mime: 'application/x-subrip', make: toSrt },
  vtt: { label: 'Sottotitoli VTT', ext: 'vtt', mime: 'text/vtt', make: toVtt },
  md: { label: 'Markdown', ext: 'md', mime: 'text/markdown', make: toMd },
  json: { label: 'JSON', ext: 'json', mime: 'application/json', make: toJson },
};

export function safeName(title) {
  return (title || 'trascrizione').replace(/[–—]/g, '-').replace(/[^\p{L}\p{N} ._-]/gu, '_').trim().slice(0, 80) || 'trascrizione';
}

/** Restituisce { name, blob } per il formato richiesto. */
export async function exportFile(rec, key, withTs) {
  const f = FORMATS[key];
  let data = await f.make(rec, withTs);
  if (typeof data === 'string') data = new TextEncoder().encode(data);
  return { name: `${safeName(rec.title)}.${f.ext}`, blob: new Blob([data], { type: f.mime }) };
}

export async function exportZip(rec, keys, withTs) {
  const files = [];
  for (const k of keys) {
    const { name, blob } = await exportFile(rec, k, withTs);
    files.push({ name, data: new Uint8Array(await blob.arrayBuffer()) });
  }
  return { name: `${safeName(rec.title)}.zip`, blob: new Blob([zipFiles(files)], { type: 'application/zip' }) };
}

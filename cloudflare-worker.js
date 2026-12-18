// Loadscribe – ponte per la trascrizione online veloce su Cloudflare Workers AI.
//
// Da incollare nell'editor del Worker su dash.cloudflare.com (vedi CLOUDFLARE.md).
// Servono:
//   • un collegamento "Workers AI" con nome  AI
//   • un segreto con nome  LOADSCRIBE_KEY  (la stessa chiave che metti in Loadscribe)
// Facoltativo:
//   • un segreto con nome  GROQ_KEY  (chiave gratuita di console.groq.com): quando i minuti
//     di Cloudflare finiscono, Loadscribe passa a Groq attraverso questo ponte.
//
// Riceve da Loadscribe un pezzo di audio (codificato in base64, come testo semplice)
// e restituisce il testo con i minutaggi e i valori di sicurezza di ogni frase.
// Non salva nulla.

const VERSION = 5;
const GROQ_URL = 'https://api.groq.com/openai/v1/audio/transcriptions';
const GROQ_MODEL = 'whisper-large-v3-turbo';
const MODEL = '@cf/openai/whisper-large-v3-turbo';

// Impostazioni contro le parole inventate nei silenzi:
const STRICT = {
  vad_filter: true,                    // salta le parti senza voce
  beam_size: 5,                        // massima precisione
  condition_on_previous_text: false,   // non "continua" il testo precedente nei silenzi
  no_speech_threshold: 0.5,            // più severo nel riconoscere il silenzio (normale 0.6)
  compression_ratio_threshold: 2.2,    // scarta le ripetizioni (normale 2.4)
  hallucination_silence_threshold: 2,  // salta i silenzi > 2 s quando sembrano generare testo
};
const BASIC = { vad_filter: true, beam_size: 5, condition_on_previous_text: false };
// Seconda prova quando le impostazioni severe non trovano nulla (es. parlato sopra la musica)
const LENIENT = { beam_size: 5, condition_on_previous_text: false };

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': request.headers.get('Origin') || '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Loadscribe-Key, X-Language, X-Mode, X-Engine',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
    const reply = (obj, status = 200) => new Response(JSON.stringify(obj), {
      status, headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' },
    });

    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    // Solo chi conosce la chiave può usare i tuoi minuti gratuiti.
    if (!env.LOADSCRIBE_KEY) return reply({ error: 'Manca il segreto LOADSCRIBE_KEY nelle impostazioni del Worker.' }, 500);
    if (request.headers.get('X-Loadscribe-Key') !== env.LOADSCRIBE_KEY) return reply({ error: 'Chiave non valida.' }, 401);
    if (!env.AI) return reply({ error: 'Manca il collegamento Workers AI con nome AI.' }, 500);

    // Prova di collegamento dall'app
    if (request.method === 'GET') return reply({ ok: true, model: MODEL, version: VERSION, groq: !!env.GROQ_KEY });
    if (request.method !== 'POST') return reply({ error: 'Metodo non supportato.' }, 405);

    // Groq: l'audio arriva già come WAV binario e viene inoltrato così com'è.
    if (request.headers.get('X-Engine') === 'groq') {
      if (!env.GROQ_KEY) return reply({ error: 'Manca il segreto GROQ_KEY nelle impostazioni del Worker.', provider: 'groq' }, 501);
      const fd = new FormData();
      fd.append('file', new Blob([await request.arrayBuffer()], { type: 'audio/wav' }), 'audio.wav');
      fd.append('model', GROQ_MODEL);
      fd.append('response_format', 'verbose_json');
      fd.append('temperature', '0');
      const lang = request.headers.get('X-Language');
      if (lang) fd.append('language', lang);
      const g = await fetch(GROQ_URL, { method: 'POST', headers: { Authorization: 'Bearer ' + env.GROQ_KEY }, body: fd });
      if (!g.ok) {
        const t = await g.text();
        let msg = t; try { msg = JSON.parse(t).error?.message || t; } catch (_) {}
        return reply({ error: 'Groq: ' + String(msg).slice(0, 400), provider: 'groq',
          retryAfter: Number(g.headers.get('retry-after')) || null }, g.status === 429 ? 429 : 502);
      }
      const r = await g.json();
      const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
      return reply({
        version: VERSION, mode: 'groq', provider: 'groq', text: r.text || '',
        segments: (r.segments || []).map((x) => ({
          start: x.start, end: x.end, text: x.text,
          avg_logprob: num(x.avg_logprob), no_speech_prob: num(x.no_speech_prob),
          compression_ratio: num(x.compression_ratio), temperature: num(x.temperature), words: null,
        })),
      });
    }

    const audio = await request.text(); // base64 inviato dall'app
    if (!audio) return reply({ error: 'Audio mancante.' }, 400);
    const language = request.headers.get('X-Language') || undefined;
    const lenient = request.headers.get('X-Mode') === 'lenient';

    const run = (opts) => env.AI.run(MODEL, { audio, task: 'transcribe', ...(language ? { language } : {}), ...opts });

    try {
      let r, mode = lenient ? 'lenient' : 'strict';
      try {
        r = await run(lenient ? LENIENT : STRICT);
      } catch (e) {
        // Se il servizio non accetta qualche impostazione avanzata, riprova con quelle di base.
        if (/neuron|daily|limit|rate|4006|3036|capacity/i.test(String(e?.message || e))) throw e;
        r = await run(BASIC);
        mode = 'basic';
      }
      const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
      return reply({
        version: VERSION,
        mode,
        text: r.text || '',
        duration: r.transcription_info?.duration ?? null,
        segments: (r.segments || []).map((s) => ({
          start: s.start,
          end: s.end,
          text: s.text,
          avg_logprob: num(s.avg_logprob),
          no_speech_prob: num(s.no_speech_prob),
          compression_ratio: num(s.compression_ratio),
          temperature: num(s.temperature),
          words: Array.isArray(s.words)
            ? s.words.map((w) => ({ word: w.word, start: w.start, end: w.end, probability: num(w.probability) }))
            : null,
        })),
      });
    } catch (e) {
      const msg = String(e?.message || e);
      // 429 = limite raggiunto (giornaliero o momentaneo): l'app capisce cosa fare.
      const status = /neuron|daily|limit|rate|4006|3036|capacity/i.test(msg) ? 429 : 502;
      return reply({ error: msg }, status);
    }
  },
};

// Loadscribe – ponte per la trascrizione online veloce su Cloudflare Workers AI.
//
// Da incollare nell'editor del Worker su dash.cloudflare.com (vedi CLOUDFLARE.md).
// Servono:
//   • un collegamento "Workers AI" con nome  AI
//   • un segreto con nome  LOADSCRIBE_KEY  (la stessa chiave che metti in Loadscribe)
//
// Riceve da Loadscribe un pezzo di audio (codificato in base64, come testo semplice)
// e restituisce il testo con i minutaggi. Non salva nulla.

const MODEL = '@cf/openai/whisper-large-v3-turbo';

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': request.headers.get('Origin') || '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Loadscribe-Key, X-Language',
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
    if (request.method === 'GET') return reply({ ok: true, model: MODEL });
    if (request.method !== 'POST') return reply({ error: 'Metodo non supportato.' }, 405);

    const audio = await request.text(); // base64 inviato dall'app
    if (!audio) return reply({ error: 'Audio mancante.' }, 400);

    // vad_filter: salta i silenzi (meno frasi inventate). beam_size 5 = massima precisione.
    const input = { audio, task: 'transcribe', vad_filter: true, beam_size: 5 };
    const language = request.headers.get('X-Language');
    if (language) input.language = language;

    try {
      const r = await env.AI.run(MODEL, input);
      return reply({
        text: r.text || '',
        segments: (r.segments || []).map((s) => ({ start: s.start, end: s.end, text: s.text })),
        duration: r.transcription_info?.duration ?? null,
      });
    } catch (e) {
      const msg = String(e?.message || e);
      // 429 = limite raggiunto (giornaliero o momentaneo): l'app capisce cosa fare.
      const status = /neuron|daily|limit|rate|4006|3036|capacity/i.test(msg) ? 429 : 502;
      return reply({ error: msg }, status);
    }
  },
};

# 🎙️ Loadscribe

App di trascrizione **gratuita**, che funziona **offline** su **Android** e **Windows**. Niente abbonamenti, niente account, niente server: l'audio non esce mai dal tuo dispositivo.

## Cosa fa
- Trascrive file audio e video, registrazioni dal microfono e link diretti a file.
- Usa **Whisper** (OpenAI, open source) direttamente nel dispositivo:
  - **Massima**: Whisper Large v3 Turbo, la più precisa (consigliata su PC);
  - **Alta**: Whisper Small (consigliata sui telefoni);
  - **Veloce**: Whisper Base (per telefoni datati).
- Sfrutta la **scheda video** (WebGPU) quando c'è; altrimenti usa tutti i core del processore.
- I file lunghi vengono **divisi da soli nei punti di silenzio**. Gli MP3 grandi vengono letti a pezzi, così non si riempie la memoria.
- Elimina le frasi ripetute in loop, divide il testo in paragrafi a fine frase e mostra il testo mentre viene trascritto.
- Esporta in **TXT, Word, PDF, SRT, VTT, Markdown, JSON**, oppure tutto insieme in uno ZIP.
- Ha un **archivio** salvato nel dispositivo e un **registro errori** da copiare o salvare.
- **Online veloce (facoltativo):** trascrive con Whisper Large v3 Turbo sui server di **Cloudflare**, gratis fino a circa 3 ore e mezza di audio al giorno. Usa un server tuo, protetto da chiave. Guida: **CLOUDFLARE.md**.

## 1. Pubblicarla gratis con GitHub Pages
Tutti i file sono nella stessa cartella, senza sottocartelle, quindi il caricamento dal telefono è semplice.

1. Su GitHub crea un **nuovo repository** pubblico, per esempio `loadscribe`.
2. **Add file → Upload files**: seleziona **tutti i file** estratti dallo zip e premi **Commit changes**.
3. Vai in **Settings → Pages**.
4. In **Source** scegli **Deploy from a branch**, poi branch **main** e cartella **/ (root)**, e premi **Save**.
5. Dopo 1–2 minuti l'app è online all'indirizzo `https://TUONOME.github.io/loadscribe/`.

## 2. Installarla
- **Android (Chrome):** apri l'indirizzo, poi menu **⋮ → Installa app** (oppure **Aggiungi a schermata Home**).
- **Windows (Chrome o Edge):** apri l'indirizzo, poi premi l'icona **Installa** nella barra degli indirizzi.

## 3. Prepararla per l'uso offline (una volta sola)
Con il Wi-Fi tocca **Prepara offline**: l'app scarica soltanto i file del modello e li salva nel dispositivo, senza caricarli in memoria. Se il download si interrompe, riprende dai file mancanti.

| Qualità | Spazio indicativo |
|---|---|
| Massima (Turbo) | circa 1 GB |
| Alta (Small) | circa 250–500 MB |
| Veloce (Base) | circa 80–150 MB |

Da quel momento trascrive **senza internet**. Internet serve solo per scaricare file da un link.

## Note
- **YouTube e Google Drive** non permettono il download diretto dalle app web. Per quei link usa la **versione online** (pulsante nell'app); l'indirizzo si cambia in Impostazioni.
- **Video molto pesanti sul telefono:** se il browser non riesce a leggerli, convertili prima in MP3.
- **Velocità:** dipende dal dispositivo. Durante la trascrizione l'app mostra la velocità (es. "9.8×" significa 9,8 minuti di audio trascritti in un minuto) e il tempo che manca.
- Tieni lo schermo acceso e l'app aperta durante le trascrizioni lunghe. L'app chiede al telefono di non spegnere lo schermo.
- **Errori:** Impostazioni → **Registro errori** → **Copia**.

## Studiare le trascrizioni con Herm Notes
Loadscribe lavora insieme a **Herm Notes** (riassunti, schemi, mappe, quiz, evidenziatore).
- Dopo una trascrizione tocca **Studia**: si apre Herm Notes con la trascrizione già pronta, con minutaggi e segni [?]. Il testo passa da un'app all'altra nel dispositivo, senza server.
- Se pubblichi le due app nello stesso account GitHub (`TUONOME.github.io/loadscribe/` e `TUONOME.github.io/hermnotes/`) non devi configurare niente. Altrimenti scrivi l'indirizzo di Herm Notes in **Impostazioni**.
- Herm Notes usa un **suo** ponte Cloudflare: i minuti gratuiti di trascrizione di Loadscribe non vengono toccati.

## File
| File | A cosa serve |
|---|---|
| `index.html`, `style.css` | interfaccia |
| `app.js` | logica dell'app, lettura dell'audio, suddivisione, archivio, registro |
| `worker.js` | motore di trascrizione Whisper (WebGPU / WASM) |
| `models.js` | elenco dei modelli e download separato per l'uso offline |
| `exporters.js`, `zip.js` | creazione dei file TXT, Word, PDF, SRT, VTT, MD, JSON e ZIP |
| `store.js` | archivio nel dispositivo |
| `sw.js` | funzionamento offline e multi-thread |
| `cloudflare-worker.js`, `CLOUDFLARE.md` | ponte e guida per la modalità Online veloce |
| `manifest.webmanifest`, `icon*` | installazione e icona |

Licenza MIT.

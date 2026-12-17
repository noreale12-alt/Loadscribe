# ⚡ Loadscribe Online veloce (Cloudflare)

Con questa modalità l'audio viene trascritto da **Whisper Large v3 Turbo sui server di Cloudflare**: lo stesso modello della qualità "Massima", ma molto più veloce.

- **Gratis**, senza carta di credito: circa **3 ore e mezza di audio al giorno**. Il conteggio si azzera all'01:00 italiana (alle 02:00 con l'ora legale).
- Il server è **tuo**: lo crei una volta sul tuo account Cloudflare gratuito ed è protetto da una chiave segreta, così nessun altro può usare i tuoi minuti.
- L'audio va a Cloudflare solo il tempo di trascriverlo: il ponte non salva nulla. Se preferisci che non esca mai dal dispositivo, usa il motore **Dispositivo**.

Ci vogliono circa 10 minuti, una volta sola. Dal telefono conviene usare Chrome con **⋮ → Sito desktop** attivo.

---

## 1. Crea l'account
1. Vai su **dash.cloudflare.com** e scegli **Sign up**. Bastano email e password, non serve la carta.
2. Conferma l'email.

## 2. Crea il Worker
1. Nel menu a sinistra apri **Workers & Pages** (a volte si trova sotto **Compute**).
2. Premi **Create** e poi **Create Worker**. Se ti propone dei modelli, scegli **Hello World**.
3. Come nome scrivi `loadscribe` e premi **Deploy**.

## 3. Incolla il codice
1. Premi **Edit code**.
2. Cancella tutto il codice che vedi.
3. Apri il file **`cloudflare-worker.js`** (è nel repository di Loadscribe), copia **tutto** il contenuto e incollalo.
4. Premi **Deploy**.

## 4. Collega l'intelligenza artificiale
1. Torna al Worker e apri **Settings** e poi **Bindings**.
2. Premi **Add binding**, scegli **Workers AI** e come nome della variabile scrivi esattamente: `AI`
3. Salva con **Add binding** o **Deploy**.

## 5. Imposta la chiave segreta
1. In **Loadscribe**: tocca **Motore → Online veloce → Genera chiave → Copia chiave**.
2. Su Cloudflare: apri **Settings**, poi **Variables and Secrets** e premi **Add**.
   - Tipo: **Secret**
   - Nome: `LOADSCRIBE_KEY`
   - Valore: incolla la chiave copiata
3. Premi **Deploy** o **Save**.

## 6. Collega Loadscribe
1. Su Cloudflare copia l'indirizzo del Worker, nella forma `https://loadscribe.NOME.workers.dev`. Lo trovi nella pagina del Worker, alla voce **Domains & Routes** o vicino al titolo.
2. In Loadscribe, in **Motore**, incollalo nel campo **Indirizzo del tuo server Cloudflare**.
3. Premi **Prova collegamento**. Deve comparire **"Collegato ✓"**.

Fatto: da ora **Trascrivi file** usa il server. Senza internet, Loadscribe passa da sola al motore del dispositivo.

---

## Aggiornare il ponte
Quando ricevi un nuovo `cloudflare-worker.js`, apri il Worker su Cloudflare, premi **Edit code**, sostituisci tutto il codice con quello nuovo e premi **Deploy**. Collegamento AI e chiave restano come sono.
Per sapere quale versione hai, in Loadscribe premi **Prova collegamento**: se il ponte è vecchio, te lo segnala.

## Se qualcosa non va
| Messaggio | Cosa fare |
|---|---|
| "Chiave non valida" | La chiave in Loadscribe e il segreto `LOADSCRIBE_KEY` devono essere identici. Ricopiala e salva di nuovo su Cloudflare (**Deploy**). |
| "Manca il collegamento Workers AI con nome AI" | Ripeti il punto 4: il nome deve essere `AI`, in maiuscolo. |
| "Manca il segreto LOADSCRIBE_KEY" | Ripeti il punto 5. |
| "Hai finito i minuti gratuiti di oggi" | Hai superato le circa 3 ore e mezza giornaliere. Usa il motore **Dispositivo** o aspetta il giorno dopo. |
| Niente segni [?] nel testo | Il ponte è la versione vecchia: vedi "Aggiornare il ponte". |
| Altri errori | Impostazioni → **Registro errori** → **Copia**, e manda il testo a chi ti aiuta. |

Le voci del pannello di Cloudflare possono cambiare leggermente nome nel tempo; i passaggi restano gli stessi.

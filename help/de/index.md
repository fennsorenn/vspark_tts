# Sprachausgabe {#overview}

Liest Text in deinen Viewern vor (die Browserquelle in OBS oder der Editor mit
eingeschalteter Audiovorschau): Chatnachrichten, Alerts und alles, was eine
Aktion oder ein Logik-Graph erzeugt. Die Sprache kommt von einer von drei
Stellen:

- **Diesem Computer** – Stimmen, die lokal laufen, kostenlos und offline. Beim
  ersten Mal werden die Stimme und die Sprach-Engine einmalig heruntergeladen.
- **OpenAI-kompatibler Server** – OpenAI selbst oder ein eigener Server
  (Kokoro-FastAPI, Speaches, LocalAI, …).
- **ElevenLabs** – hochwertige Stimmen, mit einem ElevenLabs-API-Schlüssel.

## Sprechen aus einer Aktion {#step}

Füge die fertige Aktion **!tts-Chatbefehl** hinzu (Tab Aktionen → Schublade →
**Aktionen** → **Medien**): Zuschauer schreiben `!tts hallo`, und es wird als
„*Name*: hallo" vorgelesen. Oder füge einer beliebigen Aktion den Schritt
**Text sprechen** hinzu und schreibe seinen **Text** mit den Platzhaltern des
Auslösers, z. B. `${user} sagt ${message}`.

Mit **!skiptts für Mods** überspringen Moderatoren die Nachricht, die gerade
gelesen wird. Der Schritt **Sprachausgabe steuern** kann auch die wartenden
verwerfen oder alles stoppen.

## Stimmen auf diesem Computer {#local}

Wähle **Stimme von: Diesem Computer** und eine **Stimme**:

- **Piper**-Stimmen sind schnell und klingen natürlich. Deutsch: Thorsten
  (auch in höherer Qualität und in acht Stimmungen), Kerstin, Eva K,
  Karlsson, Pavoque, Ramona. Englisch (UK): Alba, Alan, Cori, Jenny, Northern
  English und die vier Semaine-Figuren (Prudence, Spike, Obadiah, Poppy).
  Englisch (US): Lessac (auch in höherer Qualität), Amy, Bryce, HFC (weiblich
  und männlich), Joe, John, Kristin, Norman, Ryan und vier
  LibriTTS-R-Sprecher. Die Stimmen in *x_low* und *low* (Eva K, Karlsson,
  Pavoque, Ramona, Kerstin) klingen etwas dumpf; die in *hoher Qualität* sind
  größer und etwas langsamer.
- **Kokoro**-Stimmen klingen voller und brauchen länger: auf einer normalen
  CPU etwa ein Fünftel der Sprechdauer (ein 5-Sekunden-Satz in etwa einer
  Sekunde), auf einer NVIDIA-Grafikkarte ein Mehrfaches schneller. Englisch,
  Spanisch, Französisch, Hindi, Italienisch und Portugiesisch.
- **Kokoro · Deutsch · Anna** ist eine deutsche Kokoro-Stimme (ein
  Community-Finetune). Sie braucht die normale Engine: mit `accel` auf `wasm`
  (unten) läuft sie nicht.

Die erste Nachricht mit einer neuen Stimme lädt sie herunter (20–160 MB) und
einmalig die Sprach-Engine (etwa 120 MB) in den Datenordner des Plugins; diese
Nachricht kommt verspätet, die nächsten nicht. Beim Sprechen wird nichts ins
Internet geschickt.

### Eine Stimme ausprobieren {#test}

Neben dem Feld **Stimme** (ab vspark 0.18.0):

- Der **Kreis** zeigt, ob die Stimme schon auf diesem Computer ist: ein
  Pfeil heißt noch nicht — klicken, um sie jetzt herunterzuladen, damit die
  erste Nachricht nicht verspätet kommt. Während des Downloads füllt sich der
  Ring; ein Haken heißt bereit. Ein rotes Zeichen heißt, der Download ist
  fehlgeschlagen: mit der Maus darauf zeigen für den Grund, klicken für einen
  neuen Versuch.
- **▶** spricht einen Testsatz mit den aktuellen Einstellungen (Stimme,
  Tempo, Lautstärke, Aussprache-Wörterbuch), in der Sprache der Stimme. Du
  hörst ihn nur in diesem Editor-Tab, auch wenn **Ton** in der oberen Leiste
  aus ist; Zuschauer und OBS nicht. Das geht auch mit OpenAI-kompatiblen
  Servern und ElevenLabs (in der Sprache des Editors) und verbraucht dort
  etwas Guthaben des Kontos.

### Aussprache-Wörterbuch {#pronunciations}

Deutsche Stimmen sprechen Wörter so aus, wie **Wiktionary** ihre Aussprache
angibt, wo die eigenen Regeln der Sprach-Engine danebenliegen würden:
Lehnwörter (*Raid*, *Hype*, *Streamer*, *Community*), zusammengesetzte Wörter
(*Kirchturm*, *Altstadt*) und die Betonung (*Hotel*). Das Wörterbuch enthält
rund 450.000 deutsche Wörter und wird mit der ersten deutschen Nachricht
einmalig heruntergeladen (3 MB).

Es ist für jede deutsche Stimme eingeschaltet. Zum Vergleich, oder wenn ein
Wort damit schlechter klingt, schalte **Aussprache-Wörterbuch** in den
Stimm-Einstellungen aus.

Kurze Alltagswörter (*der*, *die*, *ich*, *durch* …) kommen immer von der
Sprach-Engine: Sie verkürzt sie im Satz so, wie man spricht. Ein Wort mit
mehreren Bedeutungen (*Weg* / *weg*, *Sub*) bekommt die Aussprache des Worts,
wie es geschrieben ist, zuerst in seiner Groß- und Kleinschreibung.

Das Wörterbuch ist ein eigener Download mit eigener Lizenz (CC BY-SA 4.0, von
den Wiktionary-Autorinnen und -Autoren, über das Projekt OLaPh), nicht Teil
des Plugins.

### Grafikkarte und CPU {#accel}

Die Stimmen laufen auf der Grafikkarte, wenn eine nutzbar ist, sonst auf der
CPU. Mit `accel` in der `config.json` von vspark unter `plugins.config.tts` (neben
`maxQueue` und `maxChars`) wählst du:

- `auto` (Standard) – Kokoro auf der Grafikkarte, wenn sie funktioniert,
  sonst auf der CPU. Piper und Community-Stimmen nutzen die CPU: Dort sind
  sie schneller.
- `gpu` – die Grafikkarte für alle Stimmen (mit der CPU als Ausweichlösung).
- `cpu` – nie die Grafikkarte.
- `wasm` – die langsamere, ältere Engine (WebAssembly, ein CPU-Kern). Sie
  springt auch von selbst ein, wenn die normale Engine auf diesem Computer
  nicht startet.

Für die Grafikkarte braucht es unter **Windows** nichts weiter (DirectML).
Unter **Linux** eine NVIDIA-Karte mit installierter **CUDA-13**-Laufzeit und
**cuDNN 9** (für CUDA 13), so dass Programme sie finden. vspark lädt dann
einmalig den CUDA-Teil der Engine (etwa 245 MB) und ein Kokoro-Modell in voller
Genauigkeit (etwa 330 MB). Fehlt etwas, steht im Server-Log, was – und die
Stimmen nutzen die CPU.

### Community-Stimmen {#community}

Wähle **Community-Stimme…** und gib ein Hugging-Face-Repository im
**sherpa-onnx-Format** an (`besitzer/repo`): ein Kokoro-Modell (`.onnx`-Modell,
`voices.bin`, `tokens.txt`) oder ein Piper/VITS-Modell (`.onnx` mit
sherpa-onnx-Metadaten und `tokens.txt`). Hänge `#2` an, um Sprecher 2 zu
nutzen, und `@de` (ein beliebiger espeak-Sprachcode), wenn das Modell Phoneme
dieser Sprache liest – zum Beispiel ein deutsches Kokoro-Modell.
Community-Stimmen prüft vspark nicht: Nutze nur Repositories, denen du
vertraust.

## OpenAI-kompatible Server und ElevenLabs {#accounts}

Diese brauchen ein Konto im Fenster **Konten** – die Spracheinstellungen
zeigen **Unter Konten einrichten**, bis es eines gibt.

- **OpenAI-kompatibel**: die Serveradresse (endet auf `/v1`; leer = OpenAI),
  der API-Schlüssel, falls der Server einen braucht, und optional Modell und
  Standardstimme. Eigene Server auf deinem Computer brauchen meist keinen
  Schlüssel.
- **ElevenLabs**: ein API-Schlüssel (einer nur für *Text to Speech* genügt) und
  optional Modell und Standard-Stimm-ID.

**Stimme** in den Spracheinstellungen ersetzt die Standardstimme des Kontos:
ein Stimmname wie `alloy` bei OpenAI-kompatiblen Servern, eine Stimm-ID bei
ElevenLabs.

## Effekte {#effects}

Jede Stimme kann Effekte bekommen, unter ihren übrigen Einstellungen. Sie
ändern den Klang, nicht die Worte; 0 oder Aus lässt einen Effekt weg.

- **Tonhöhe** – höher oder tiefer in Halbtönen, im selben Tempo.
- **Roboter** – ein Vocoder. *Feste Tonhöhe* ist der klassische monotone
  Roboter (die **Roboter-Tonhöhe** in Hz einstellen; 90–110 ist tief).
  *Melodie folgen* behält das Auf und Ab der Stimme; *Auf Töne runden* rundet
  es auf Noten, wie Autotune. **Roboter transponieren** verschiebt die
  Melodie-Varianten nach oben oder unten. **Roboter-Verständlichkeit**
  gleicht die Frequenzen aus, damit dunkle Stimmen verständlich bleiben (0,5
  ist ein guter Anfang).
- **Ringmodulation** – metallisch und summend; etwa 40 Hz, schön zusammen mit
  Roboter.
- **Kompressor** – gleicht laute und leise Stellen an: dichter, präsenter.
- **Tiefpass** – dumpf, wie durch eine Wand (niedriger = dumpfer).
- **Funk** – wie ein Funkgerät: dünn, leicht verzerrt, etwas Rauschen.
- **Hall** – ein Raum oder Saal um die Stimme.

Effekte brauchen unkomprimierten Ton: Ein OpenAI-kompatibler Server, der MP3
statt WAV schickt, spielt ohne sie (das Protokoll vermerkt es).

## Mehrere Stimmen in einem Text {#advanced}

Schalte **Erweitert (Stimmenliste und Tags)** ein. Statt der Einstellungen
für eine Stimme erscheint eine Liste von **Stimmen**: Gib jeder einen
**Namen** (ein Wort, etwa `erzaehler` oder `robot`), eine Stimme und ihre
Effekte. Die ▶-Schaltfläche jedes Eintrags probiert diese Stimme aus.

Im Text wechselt ein Tag in eckigen Klammern die Stimme oder ändert eine
Einstellung bis zum nächsten Tag. Der Text beginnt mit der ersten Stimme der
Liste.

```
[erzaehler] Willkommen zurück! [robot] Systeme online. [erzaehler speed=1.2] Los geht's!
```

| Tag | Wirkung |
| --- | --- |
| `[robot]` | wechselt zur Stimme namens robot, mit ihren eigenen Einstellungen |
| `[speed=1.3]` | Tempo, 0,25–3 |
| `[volume=0.5]` | Lautstärke, 0–1 |
| `[pitch=-3]` | Tonhöhe in Halbtönen, −12–12 |
| `[robot=follow]` | der Roboter-Effekt: `fixed`, `follow`, `snap`, `off` oder eine Tonhöhe in Hz wie `robot=95` |
| `[robotshift=-5]` | verschiebt die Melodie des Roboters (follow / snap) |
| `[robotbalance=0.5]` | Roboter-Verständlichkeit, 0–1 |
| `[ring]` / `[ring=60]` | Ringmodulation (40 Hz) / in Hz; `ring=off` |
| `[compress]` / `[compress=0.8]` | Kompressor (0,5) / Stärke 0–1 |
| `[lowpass]` / `[lowpass=800]` | Tiefpass (1500 Hz) / in Hz; `lowpass=off` |
| `[radio]` / `[radio=off]` | der Funk-Effekt an / aus |
| `[reverb]` / `[reverb=0.6]` | Hall (0,35) / Stärke 0–1; `reverb=off` |
| `[reset]` | zurück zu den eigenen Einstellungen der aktuellen Stimme |

Mehrere Einstellungen passen in ein Tag: `[robot speed=0.9 reverb]`. Ein
Stimmenname zählt vor einer Einstellung, nenne eine Stimme also nicht
`radio`. Unbekannte Namen und Einstellungen werden ignoriert, nie vorgelesen.
Für eine Klammer, die kein Tag ist, schreibe `\[`. Zahlen schreibst du in
Tags mit Punkt: `speed=1.3`.

**Zuschauer dürfen Tags verwenden**: Standardmäßig aus – dann zählen Tags nur
dort, wo du sie geschrieben hast; was Zuschauer schicken (`${message}`, ein
Name, …), wird samt Klammern als normaler Text gelesen. Schalte es ein, etwa
für eine Belohnung, bei der der Chat die Stimme wählt.

Jeder Wechsel erzeugt sein Stück einzeln, danach werden sie mit einer kurzen
Pause verbunden; die Grenze von 500 Zeichen zählt den gesprochenen Text,
nicht die Tags. Höchstens 20 Stücke pro Text. Alle Stimmen werden auf
dieselbe Lautstärke gebracht, sodass die **Lautstärke** jeder Stimme (und
`volume=`) den Unterschied macht.

## Warteschlange, Modi und Kanäle {#queue}

Die Sprachausgabe redet nie über sich selbst, außer du willst es. Jede
Nachricht hat einen **Modus** für den Fall, dass schon etwas spricht:

- **Warteschlange** – wartet auf die vorherigen (Standard für den Chat).
- **Überlappen** – spielt sofort, zusammen mit den anderen (Standard für
  Alerts).
- **Unterbrechen** – stoppt die aktuelle und spielt sofort; die wartenden
  bleiben.
- **Unterbrechen + leeren** – wie Unterbrechen, verwirft aber auch die
  wartenden.

Nachrichten wechseln sich pro **Kanal** ab; alles nutzt den Kanal `main`,
außer du nennst einen anderen. Zwei Kanäle (etwa `chat` und `alerts`) laufen
unabhängig. Nachrichten werden erzeugt, während frühere noch laufen, so
beginnt die nächste ohne Pause. Pro Kanal warten höchstens 20; Texte werden
nach 500 Zeichen abgeschnitten.

Der Modus ist auch ein Eingang des Logik-Knotens **Text to Speech: Speak**, so
kann ein Graph ihn pro Nachricht wählen (zum Beispiel Unterbrechen für den
Streamer).

## Alerts {#alerts}

Öffne die Einstellungen eines Alerts und schalte **Sprachausgabe** ein. Sein
**Text** ist `${message}` – die eigene Nachricht des Alerts – oder ein
beliebiger Text mit den Platzhaltern des Alerts (`${displayName}`,
`${amount}`, …). Der Alert wartet, bis seine Sprache erzeugt ist (höchstens
**Auf Erweiterungen warten**, standardmäßig 20 s), erscheint dann und spricht
gleichzeitig.

Ist die Sprache länger als der Alert, entscheidet **Wenn eine Erweiterung
länger dauert** des Alerts: nach dem Alert zu Ende laufen lassen, den Alert
stehen lassen, bis sie fertig ist, oder mit dem Alert beenden.

## Logik-Knoten {#nodes}

- **Text to Speech: Speak** – spricht `text` bei `speak`. Jede Einstellung ist
  ein Eingang. Ausgänge: `started` (mit der Länge in Sekunden), `finished` und
  `failed` (der Grund).
- **Text to Speech: Control** – `skip`, `clear` oder `stop` für einen Kanal
  (oder `fire`, um seinen Eingang `action` auszuführen).

## Wenn nichts zu hören ist {#troubleshooting}

- Der Viewer muss Audio abspielen dürfen: In OBS leitet *Audio über OBS
  steuern* der Browserquelle es in den Mixer.
- Das Server-Log zeigt Downloads lokaler Stimmen und Fehler („speech failed:
  …").
- Prüfe das Konto im Fenster Konten: Sein Status zeigt, ob der Server oder der
  Schlüssel abgelehnt wurde.

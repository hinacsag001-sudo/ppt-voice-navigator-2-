# PPT Voice Navigator

A non-AI, keyword-based voice controller for presentations. Upload a `.pptx`,
set a wake keyword, then control slides using your voice — no ML models,
no training, no speaker-verification AI. Just the browser's built-in
speech-to-text plus plain string matching.

## How it works

1. Upload a `.pptx` → backend converts it to one PNG per slide.
2. Pick a keyword (e.g. `"activate"`).
3. Click **Start Voice Control**. The app continuously listens (via the
   browser's Web Speech API) for your keyword.
4. Say the keyword → app enters an 8-second **command window**.
5. Say a command: `next slide`, `previous slide`, `go to slide 4`,
   `first slide`, `last slide`, `stop`.
6. Slide changes, then it goes back to listening for the keyword.

This keyword-gate is what "authenticates" a command — random background
speech is ignored unless it starts with your chosen keyword.

## Backend setup

```bash
cd backend
pip install -r requirements.txt
python app.py
```

Then open **http://localhost:5000** in **Google Chrome** (Web Speech API
support is best there; Firefox/Safari support is limited or absent).

### Slide conversion quality

- If **LibreOffice** is installed on your machine (`soffice`/`libreoffice`
  on PATH) and **poppler-utils** (`pdftoppm`) is available, the backend
  renders real, pixel-accurate slide images.
- If LibreOffice isn't installed, it automatically falls back to a pure
  Python renderer (via `python-pptx` + Pillow) that draws the slide's
  title/bullet text onto a plain image — so the app still works with
  zero system dependencies, just with simpler-looking slides.

To get the high-fidelity path on Ubuntu/Debian:
```bash
sudo apt install libreoffice poppler-utils
```

## Project structure

```
ppt-voice-navigator/
├── backend/
│   ├── app.py              # Flask API: upload, convert, keyword, navigate
│   ├── requirements.txt
│   ├── uploads/            # raw uploaded .pptx files (created at runtime)
│   └── static/slides/      # converted slide PNGs, per session (runtime)
├── frontend/
│   ├── index.html
│   ├── style.css
│   └── script.js           # Web Speech API + keyword/command logic
└── README.md
```

## API endpoints

| Method | Endpoint | Purpose |
|---|---|---|
| POST | `/api/upload` | Upload `.pptx`, returns `session_id` + slide image URLs |
| POST | `/api/keyword/<session_id>` | Set the wake keyword `{"keyword": "activate"}` |
| GET | `/api/session/<session_id>` | Get current session state |
| POST | `/api/navigate/<session_id>` | Sync current slide index: `{"action": "next"/"previous"/"goto"/"first"/"last", "index": N}` |

## Notes / things you can extend later

- Recognition language is set to `"en-US"` in `script.js` — change to
  `"ur-PK"` if you want Urdu commands instead.
- Sessions are stored in memory, so restarting the Flask server clears
  them. For a persistent app, swap `SESSIONS` dict for a real DB.
- If you ever *do* want real voice authentication (verifying it's
  specifically your voice, not just anyone who knows the keyword), that
  would require a speaker-embedding model (e.g. Resemblyzer or Picovoice
  Eagle) — but that's a separate, optional upgrade, not required for
  this keyword-based version.

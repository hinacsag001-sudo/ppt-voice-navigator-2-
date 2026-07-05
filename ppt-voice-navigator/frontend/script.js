/* =========================================================================
   PPT Voice Navigator - Frontend logic
   Non-AI, rule-based: uses the browser's built-in Web Speech API for
   speech-to-text (free, no server-side model), then does plain keyword /
   string matching to decide what to do. No ML models involved.
   ========================================================================= */

const API_BASE = ""; // same origin, Flask serves both API + frontend

// ---- App state ----------------------------------------------------------
let sessionId = null;
let slides = [];
let currentIndex = 0;
let keyword = null;

let recognition = null;
let manuallyStopped = true;
let mode = "listening"; // "listening" | "command"
let commandWindowTimer = null;
const COMMAND_WINDOW_MS = 8000; // time allowed to say a command after keyword

// ---- DOM references ------------------------------------------------------
const pptxInput = document.getElementById("pptx-input");
const uploadMsg = document.getElementById("upload-msg");

const keywordInput = document.getElementById("keyword-input");
const saveKeywordBtn = document.getElementById("save-keyword-btn");
const keywordMsg = document.getElementById("keyword-msg");

const startBtn = document.getElementById("start-btn");
const stopBtn = document.getElementById("stop-btn");
const presenterBtn = document.getElementById("presenter-btn");
const exitPresenterBtn = document.getElementById("exit-presenter-btn");
const presenterOverlayText = document.getElementById("presenter-overlay-text");
const presenterDot = document.getElementById("presenter-dot");

const viewerPanel = document.getElementById("viewer-panel");
const slideImage = document.getElementById("slide-image");
const slideCounter = document.getElementById("slide-counter");
const prevBtn = document.getElementById("prev-btn");
const nextBtn = document.getElementById("next-btn");

const statusPill = document.getElementById("status-pill");
const modeIndicator = document.getElementById("mode-indicator");
const transcriptLog = document.getElementById("transcript-log");

// ---- Helpers --------------------------------------------------------------
function logLine(text) {
  const div = document.createElement("div");
  div.textContent = text;
  transcriptLog.prepend(div);
}

function setMsg(el, text, type) {
  el.textContent = text;
  el.className = "msg" + (type ? " " + type : "");
}

function speak(text) {
  if (!("speechSynthesis" in window)) return;
  const utter = new SpeechSynthesisUtterance(text);
  utter.rate = 1.05;
  window.speechSynthesis.speak(utter);
}

function setStatusPill(state) {
  statusPill.className = "pill";
  if (state === "idle") {
    statusPill.classList.add("pill-idle");
    statusPill.textContent = "Idle";
  } else if (state === "listening") {
    statusPill.classList.add("pill-listening");
    statusPill.textContent = "Listening for keyword";
  } else if (state === "command") {
    statusPill.classList.add("pill-command");
    statusPill.textContent = "Command mode";
  }
}

function setModeIndicator(state) {
  if (state === "listening") {
    modeIndicator.className = "mode-indicator mode-listening";
    modeIndicator.textContent = `Listening for keyword ("${keyword}")…`;
    presenterDot.className = "presenter-dot";
    presenterOverlayText.textContent = `Listening for "${keyword}"…`;
  } else {
    modeIndicator.className = "mode-indicator mode-command";
    modeIndicator.textContent = "Keyword detected — say a command now…";
    presenterDot.className = "presenter-dot command";
    presenterOverlayText.textContent = "Command mode — say a command…";
  }
}

// ---- Step 1: Upload pptx ---------------------------------------------------
pptxInput.addEventListener("change", async () => {
  const file = pptxInput.files[0];
  if (!file) return;

  setMsg(uploadMsg, "Uploading and converting slides…");
  const formData = new FormData();
  formData.append("file", file);

  try {
    const res = await fetch(`${API_BASE}/api/upload`, { method: "POST", body: formData });
    const data = await res.json();

    if (!res.ok) {
      setMsg(uploadMsg, data.error || "Upload failed", "error");
      return;
    }

    sessionId = data.session_id;
    slides = data.slides;
    currentIndex = 0;

    setMsg(
      uploadMsg,
      `✔ ${data.slide_count} slide(s) ready (mode: ${data.conversion_mode})`,
      "success"
    );

    keywordInput.disabled = false;
    saveKeywordBtn.disabled = false;

    viewerPanel.classList.remove("hidden");
    showSlide(0);
  } catch (err) {
    setMsg(uploadMsg, "Could not reach backend. Is app.py running?", "error");
  }
});

// ---- Step 2: Save keyword ---------------------------------------------------
saveKeywordBtn.addEventListener("click", async () => {
  const value = keywordInput.value.trim().toLowerCase();
  if (!value) {
    setMsg(keywordMsg, "Please type a keyword first.", "error");
    return;
  }
  if (!sessionId) {
    setMsg(keywordMsg, "Upload a presentation first.", "error");
    return;
  }

  try {
    const res = await fetch(`${API_BASE}/api/keyword/${sessionId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ keyword: value }),
    });
    const data = await res.json();

    if (!res.ok) {
      setMsg(keywordMsg, data.error || "Could not save keyword", "error");
      return;
    }

    keyword = data.keyword;
    setMsg(keywordMsg, `✔ Keyword set to "${keyword}"`, "success");
    startBtn.disabled = false;
    presenterBtn.disabled = false;
  } catch (err) {
    setMsg(keywordMsg, "Could not reach backend.", "error");
  }
});

// ---- Step 3: Slide navigation ------------------------------------------------
function showSlide(index) {
  if (index < 0 || index >= slides.length) return;
  currentIndex = index;
  slideImage.src = slides[currentIndex];
  slideCounter.textContent = `Slide ${currentIndex + 1} / ${slides.length}`;
  syncBackend("goto", currentIndex);
}

function nextSlide() {
  if (currentIndex < slides.length - 1) showSlide(currentIndex + 1);
  else speak("This is the last slide.");
}

function prevSlide() {
  if (currentIndex > 0) showSlide(currentIndex - 1);
  else speak("This is the first slide.");
}

async function syncBackend(action, index) {
  if (!sessionId) return;
  try {
    await fetch(`${API_BASE}/api/navigate/${sessionId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, index }),
    });
  } catch (_) {
    /* non-critical, ignore network hiccups during navigation */
  }
}

prevBtn.addEventListener("click", prevSlide);
nextBtn.addEventListener("click", nextSlide);

// ---- Voice recognition (Web Speech API - built into Chrome, no AI model) ----
function initRecognition() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    setMsg(uploadMsg, "Your browser doesn't support the Web Speech API. Use Chrome.", "error");
    return null;
  }

  const rec = new SpeechRecognition();
  rec.continuous = true;
  rec.interimResults = false;
  rec.lang = "en-US"; // change to "ur-PK" if you prefer Urdu recognition

  rec.onresult = (event) => {
    const lastResult = event.results[event.results.length - 1];
    const transcript = lastResult[0].transcript.trim().toLowerCase();
    logLine(`"${transcript}"`);
    handleTranscript(transcript);
  };

  rec.onerror = (event) => {
    logLine(`(error: ${event.error})`);
  };

  rec.onend = () => {
    // Browsers auto-stop recognition periodically; restart unless user stopped it.
    if (!manuallyStopped) {
      rec.start();
    }
  };

  return rec;
}

function handleTranscript(transcript) {
  if (mode === "listening") {
    if (keyword && transcript.includes(keyword)) {
      enterCommandMode();
    }
    return;
  }

  // mode === "command"
  if (tryExecuteCommand(transcript)) {
    exitCommandMode();
  } else {
    // Unrecognized phrase - keep the command window open, don't reset the timer
    logLine("(not a recognized command, still listening…)");
  }
}

function enterCommandMode() {
  mode = "command";
  setStatusPill("command");
  setModeIndicator("command");
  speak("Yes?");

  clearTimeout(commandWindowTimer);
  commandWindowTimer = setTimeout(() => {
    exitCommandMode();
  }, COMMAND_WINDOW_MS);
}

function exitCommandMode() {
  mode = "listening";
  setStatusPill("listening");
  setModeIndicator("listening");
  clearTimeout(commandWindowTimer);
}

function tryExecuteCommand(text) {
  // "go to slide 4" / "go to slide number 4"
  const gotoMatch = text.match(/(?:go to|jump to|open)\s+slide\s+(?:number\s+)?(\d+)/);
  if (gotoMatch) {
    const num = parseInt(gotoMatch[1], 10) - 1;
    if (num >= 0 && num < slides.length) {
      showSlide(num);
      speak(`Slide ${num + 1}`);
    } else {
      speak("That slide number doesn't exist.");
    }
    return true;
  }

  if (/\b(next|forward)\b/.test(text)) {
    nextSlide();
    speak("Next slide");
    return true;
  }

  if (/\b(previous|back|prev)\b/.test(text)) {
    prevSlide();
    speak("Previous slide");
    return true;
  }

  if (/\bfirst slide\b/.test(text)) {
    showSlide(0);
    speak("First slide");
    return true;
  }

  if (/\blast slide\b/.test(text)) {
    showSlide(slides.length - 1);
    speak("Last slide");
    return true;
  }

  if (/\b(stop|end|quit|exit)\b/.test(text)) {
    speak("Ending presentation control.");
    stopListening();
    return true;
  }

  return false;
}

// ---- Start / stop controls ------------------------------------------------
function startVoiceControl() {
  if (recognition && !manuallyStopped) return true; // already running

  recognition = initRecognition();
  if (!recognition) return false;

  manuallyStopped = false;
  mode = "listening";
  setStatusPill("listening");
  setModeIndicator("listening");

  recognition.start();
  logLine("Voice control started.");

  startBtn.disabled = true;
  stopBtn.disabled = false;
  return true;
}

startBtn.addEventListener("click", () => {
  if (!keyword) {
    setMsg(keywordMsg, "Set a keyword before starting.", "error");
    return;
  }
  startVoiceControl();
});

function stopListening() {
  manuallyStopped = true;
  clearTimeout(commandWindowTimer);
  if (recognition) recognition.stop();

  setStatusPill("idle");
  modeIndicator.className = "mode-indicator mode-listening";
  modeIndicator.textContent = "Stopped.";

  startBtn.disabled = false;
  stopBtn.disabled = true;
}

stopBtn.addEventListener("click", stopListening);

// ---- Presenter Mode: fullscreen slide view, voice control keeps running ----
function enterPresenterMode() {
  document.body.classList.add("presenter-mode");

  const el = document.documentElement;
  const requestFs = el.requestFullscreen || el.webkitRequestFullscreen;
  if (requestFs) {
    requestFs.call(el).catch(() => {
      /* fullscreen denied/unsupported - still show the visual presenter mode */
    });
  }
}

function exitPresenterMode() {
  document.body.classList.remove("presenter-mode");

  if (document.fullscreenElement || document.webkitFullscreenElement) {
    const exitFs = document.exitFullscreen || document.webkitExitFullscreen;
    if (exitFs) exitFs.call(document);
  }
}

presenterBtn.addEventListener("click", () => {
  if (!keyword) {
    setMsg(keywordMsg, "Set a keyword before starting.", "error");
    return;
  }
  if (!startVoiceControl()) return;
  enterPresenterMode();
});

exitPresenterBtn.addEventListener("click", exitPresenterMode);

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.body.classList.contains("presenter-mode")) {
    exitPresenterMode();
  }
});

// If the browser exits fullscreen on its own (e.g. user pressed Esc, which
// the browser handles for fullscreen before our keydown listener fires),
// make sure the presenter-mode class comes off too.
document.addEventListener("fullscreenchange", () => {
  if (!document.fullscreenElement) {
    document.body.classList.remove("presenter-mode");
  }
});
document.addEventListener("webkitfullscreenchange", () => {
  if (!document.webkitFullscreenElement) {
    document.body.classList.remove("presenter-mode");
  }
});

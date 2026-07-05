"""
PPT Voice Navigator - Backend
------------------------------
Handles:
  1. Uploading a .pptx file
  2. Converting each slide into a PNG image (LibreOffice if available,
     else a pure-Python Pillow fallback so the app still works with
     zero system dependencies)
  3. Storing a per-session keyword (the wake word chosen by the user)
  4. Tracking current slide index per session (source of truth,
     useful if you ever want multi-device sync)

Run with:  python app.py
Then open: http://localhost:5000
"""

import os
import uuid
import shutil
import subprocess
from flask import Flask, request, jsonify, send_from_directory
from flask_cors import CORS
from pptx import Presentation
from PIL import Image, ImageDraw, ImageFont

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
UPLOAD_DIR = os.path.join(BASE_DIR, "uploads")
SLIDES_DIR = os.path.join(BASE_DIR, "static", "slides")
FRONTEND_DIR = os.path.join(BASE_DIR, "..", "frontend")

os.makedirs(UPLOAD_DIR, exist_ok=True)
os.makedirs(SLIDES_DIR, exist_ok=True)

app = Flask(__name__, static_folder=os.path.join(BASE_DIR, "static"))
CORS(app)

# In-memory session store (fine for a single-user local project).
# session_id -> {"keyword": str|None, "slide_count": int, "current": int}
SESSIONS = {}


# ----------------------------------------------------------------------
# Conversion helpers
# ----------------------------------------------------------------------

# Common install locations LibreOffice uses on Windows/macOS, in case it's
# installed but not added to PATH.
_SOFFICE_FALLBACK_PATHS = [
    r"C:\Program Files\LibreOffice\program\soffice.exe",
    r"C:\Program Files (x86)\LibreOffice\program\soffice.exe",
    "/Applications/LibreOffice.app/Contents/MacOS/soffice",
]


def find_soffice():
    for name in ("soffice", "libreoffice", "soffice.exe"):
        path = shutil.which(name)
        if path:
            return path
    for path in _SOFFICE_FALLBACK_PATHS:
        if os.path.exists(path):
            return path
    return None


def soffice_available():
    return find_soffice() is not None


def convert_with_libreoffice(pptx_path, out_dir):
    """
    High-fidelity path: pptx -> pdf (LibreOffice) -> PNG per page (PyMuPDF).
    PyMuPDF is a pip-only dependency (no external binary like poppler needed),
    so on Windows the only extra install required is LibreOffice itself.
    """
    import fitz  # PyMuPDF

    soffice_cmd = find_soffice()
    subprocess.run(
        [soffice_cmd, "--headless", "--convert-to", "pdf", "--outdir", out_dir, pptx_path],
        check=True,
        timeout=120,
    )

    pdf_name = os.path.splitext(os.path.basename(pptx_path))[0] + ".pdf"
    pdf_path = os.path.join(out_dir, pdf_name)

    image_paths = []
    doc = fitz.open(pdf_path)
    zoom = 2.0  # ~144 DPI, crisp enough for on-screen viewing
    matrix = fitz.Matrix(zoom, zoom)

    for i, page in enumerate(doc, start=1):
        pix = page.get_pixmap(matrix=matrix)
        img_path = os.path.join(out_dir, f"slide_{i}.png")
        pix.save(img_path)
        image_paths.append(img_path)

    doc.close()

    if os.path.exists(pdf_path):
        os.remove(pdf_path)

    return image_paths


def convert_with_pillow_fallback(pptx_path, out_dir):
    """
    Zero-dependency fallback if LibreOffice isn't installed on the machine.
    Renders each slide's title + bullet text onto a plain image so the
    app remains fully functional even without system packages.
    """
    prs = Presentation(pptx_path)
    width, height = 1280, 720
    image_paths = []

    try:
        title_font = ImageFont.truetype("DejaVuSans-Bold.ttf", 48)
        body_font = ImageFont.truetype("DejaVuSans.ttf", 32)
    except Exception:
        title_font = ImageFont.load_default()
        body_font = ImageFont.load_default()

    for i, slide in enumerate(prs.slides, start=1):
        img = Image.new("RGB", (width, height), color="white")
        draw = ImageDraw.Draw(img)
        y = 60
        first_text_on_slide = True

        for shape in slide.shapes:
            if not shape.has_text_frame:
                continue
            for para in shape.text_frame.paragraphs:
                text = "".join(run.text for run in para.runs).strip()
                if not text:
                    continue
                font = title_font if first_text_on_slide else body_font
                draw.text((80, y), text, fill="black", font=font)
                y += 60 if first_text_on_slide else 45
                first_text_on_slide = False

        img_path = os.path.join(out_dir, f"slide_{i}.png")
        img.save(img_path, "PNG")
        image_paths.append(img_path)

    return image_paths


# ----------------------------------------------------------------------
# API routes
# ----------------------------------------------------------------------
@app.route("/api/upload", methods=["POST"])
def upload_pptx():
    if "file" not in request.files:
        return jsonify({"error": "No file part named 'file'"}), 400

    file = request.files["file"]
    if file.filename == "":
        return jsonify({"error": "No file selected"}), 400

    if not file.filename.lower().endswith(".pptx"):
        return jsonify({"error": "Only .pptx files are supported"}), 400

    session_id = str(uuid.uuid4())
    session_slide_dir = os.path.join(SLIDES_DIR, session_id)
    os.makedirs(session_slide_dir, exist_ok=True)

    pptx_path = os.path.join(UPLOAD_DIR, f"{session_id}.pptx")
    file.save(pptx_path)

    try:
        if soffice_available():
            convert_with_libreoffice(pptx_path, session_slide_dir)
        else:
            convert_with_pillow_fallback(pptx_path, session_slide_dir)
    except Exception as e:
        return jsonify({"error": f"Conversion failed: {str(e)}"}), 500

    slide_files = sorted(
        [f for f in os.listdir(session_slide_dir) if f.endswith(".png")],
        key=lambda x: int(x.split("_")[1].split(".")[0]),
    )

    if not slide_files:
        return jsonify({"error": "No slides could be extracted"}), 500

    SESSIONS[session_id] = {
        "keyword": None,
        "slide_count": len(slide_files),
        "current": 0,
    }

    return jsonify(
        {
            "session_id": session_id,
            "slide_count": len(slide_files),
            "slides": [f"/static/slides/{session_id}/{f}" for f in slide_files],
            "conversion_mode": "libreoffice" if soffice_available() else "fallback",
        }
    )


@app.route("/api/keyword/<session_id>", methods=["POST"])
def set_keyword(session_id):
    if session_id not in SESSIONS:
        return jsonify({"error": "Invalid session"}), 404

    data = request.get_json(silent=True) or {}
    keyword = (data.get("keyword") or "").strip().lower()
    if not keyword:
        return jsonify({"error": "Keyword cannot be empty"}), 400

    SESSIONS[session_id]["keyword"] = keyword
    return jsonify({"status": "ok", "keyword": keyword})


@app.route("/api/session/<session_id>", methods=["GET"])
def get_session(session_id):
    if session_id not in SESSIONS:
        return jsonify({"error": "Invalid session"}), 404
    return jsonify(SESSIONS[session_id])


@app.route("/api/navigate/<session_id>", methods=["POST"])
def navigate(session_id):
    """Backend keeps the authoritative current-slide index (handy for
    multi-device / remote-control style sync in the future)."""
    if session_id not in SESSIONS:
        return jsonify({"error": "Invalid session"}), 404

    data = request.get_json(silent=True) or {}
    action = data.get("action")
    session = SESSIONS[session_id]
    count = session["slide_count"]

    if action == "next":
        session["current"] = min(session["current"] + 1, count - 1)
    elif action == "previous":
        session["current"] = max(session["current"] - 1, 0)
    elif action == "goto":
        idx = int(data.get("index", 0))
        session["current"] = max(0, min(idx, count - 1))
    elif action == "first":
        session["current"] = 0
    elif action == "last":
        session["current"] = count - 1
    else:
        return jsonify({"error": f"Unknown action '{action}'"}), 400

    return jsonify({"current": session["current"]})


# ----------------------------------------------------------------------
# Serve the frontend (single Flask server for both API + UI)
# ----------------------------------------------------------------------
@app.route("/", methods=["GET"])
def serve_index():
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.route("/<path:path>")
def serve_frontend_assets(path):
    full_path = os.path.join(FRONTEND_DIR, path)
    if os.path.exists(full_path):
        return send_from_directory(FRONTEND_DIR, path)
    return jsonify({"error": "Not found"}), 404


if __name__ == "__main__":
    print("LibreOffice available:", soffice_available())
    app.run(debug=True, port=5000)

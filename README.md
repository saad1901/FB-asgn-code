# Sentinel drone security prototype

Vite frontend deployed on Vercel, with a separate FastAPI vision service. The browser API URL is injected at build time. Operators can save an editable monitoring prompt; the vision model uses function tools to log events and raise prompt-matched alerts.

## Run locally

1. Install Python 3.10+, Node.js 20+, and uv.
2. In `fastapi/`, run `uv sync`.
3. Copy `fastapi/.env.example` to `fastapi/.env` and add `GROQ_API_KEY`.
4. From the project root, run `cd fastapi`, then `uv run uvicorn main:app --reload --host 0.0.0.0 --port 8000`.
5. Copy root `.env.example` to `.env.local`; its endpoint defaults to `http://localhost:8000/analyze`.
6. In another terminal run `npm install` and `npm run dev`; open the URL Vite prints (usually `http://localhost:5173`).

FastAPI provides `/detect` for frequent local object detection and `/analyze` for prompt-aware vision/tool calls. The Groq key stays in FastAPI’s environment.

## Deploy

Push the repository to GitHub and import it into Vercel. Vercel builds with `npm run build`. Deploy `fastapi/` to a Python host and configure `GROQ_API_KEY` there. In Vercel Project Settings → Environment Variables, set `VITE_VISION_API_URL` to the FastAPI `/analyze` URL and redeploy. The frontend derives `/detect` from that URL. Keep the provider key only on the FastAPI host.

## Detection and alert behavior

The joined CCTV video loads on the main page. YOLO26n checks COCO classes every two seconds and assigns track IDs. New tracks, person dwell (10 seconds), and tracks leaving view become compact events. Routine detections are indexed without LLM calls. The vision model only receives event frames and metadata and can call event/vehicle logging tools. FastAPI evaluates an explicit `if ... alert` clause from the saved prompt against the extracted facts and emits a deterministic alert action. Frame results are kept in browser localStorage, up to 500 records.

The detector downloads its model weights on first use and runs on CPU by default. Ultralytics YOLO26n is AGPL-3.0 licensed; review [Ultralytics’ licensing FAQ](https://docs.ultralytics.com/help/FAQ/) before using this deployed app beyond the assignment prototype. This app does not connect to a real drone or provide production security monitoring.

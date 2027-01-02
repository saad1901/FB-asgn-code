# Security Analyst — Drone Security Agent
**FlytBase Hiring Assignment Report · Agentic AI Engineer**

> **Live Prototype:** `<Add your deployed Vercel / Frontend URL>`  
> **Backend API:** `<Add your deployed FastAPI Cloud URL>`  
> **Video Walkthrough (5–8 min):** `<Add your Google Drive / Loom / YouTube link>`

---

## 1. Approach and Design

**Security Analyst** is an autonomous drone security monitoring prototype for a docked property-monitoring drone. It processes timestamped video frames alongside telemetry context, filters routine footage locally, escalates only relevant events to a Vision-Language Model (VLM), indexes frames for search, and raises structured security alerts via tool calling.

Instead of sending every frame to an expensive VLM, Security Analyst uses a **two-stage funnel**:
1. **Stage 1 — Fast local detection, tracking & tag filtering (`YOLO26n` + IoU Tracker + Watch Tags):** Runs on every sampled frame (CPU) to return bounding boxes, maintain persistent track IDs across frames, emit lifecycle events (`object_entered_view`, `person_dwell`, `object_left_view`), and filter against operator-configured watch tags.
2. **Stage 2 — Prompt-aware VLM investigation (`Groq` / `OpenRouter` + Tool Calling):** Invoked **only** when a matching event occurs. The VLM receives the frame, telemetry, event metadata, and operator prompt, then autonomously invokes `log_security_event`, `log_vehicle_entry`, and/or `raise_security_alert`.

### System Architecture Flowchart

```mermaid
flowchart LR
    U["Operator Browser (Vite Console)"] -->|"0. Page load /health wake-up ping"| H["GET /health (FastAPI Cloud)"]
    U -->|"1. Sampled frame + telemetry"| D["POST /detect (FastAPI)"]
    D --> Y["YOLO26n Object Detector"]
    Y --> T["Greedy Same-Class IoU Tracker"]
    T --> F["Watch-Tag Pre-Filter (with Aliases)"]
    F -->|"No match / routine"| IDX["Frame Index & Activity Logs"]
    F -->|"Matching event only"| A["POST /analyze (FastAPI)"]
    P["Shared prompts.json (GET/PUT /prompts)"] --> A
    A --> VLM["VLM (Groq / OpenRouter) + Tool Calling"]
    VLM -->|"log_security_event / log_vehicle_entry"| IDX
    VLM -->|"raise_security_alert"| AL["Alerts Queue"]
    IDX --> S["POST /summarize (AI Overview)"]
```

### Component Breakdown

| Layer | Technology | Responsibility |
|---|---|---|
| **Frontend Console** | Vanilla JS + Vite (`index.html`, `frames.html`, `app.js`, `surveillance.js`, `backend-health.js`, `style.css`) | Single-viewport monitor console (`100dvh`), inline video library with auto-start/auto-stop, watch-tag editor, tabbed Feed/Alerts/AI Summary panel, searchable frame history |
| **Wake-Up Health Monitor** | `backend-health.js` + `GET /health` | Pings `/health` on page load and every `30s`, showing a non-blocking spinner banner (*"Backend is waking up…"*) with automatic retry until FastAPI Cloud wakes from inactivity |
| **Backend API** | Python 3.12 + FastAPI (`fastapi/main.py`) | Stateless endpoints for detection, VLM investigation, footage summarization, health checks, and shared prompt/tag persistence |
| **Detection & Tracking** | Ultralytics `YOLO26n` (CPU) + IoU Tracker | Bounding boxes (`imgsz=640`), track IDs, `object_entered_view` / `person_dwell` (≥10s) / `object_left_view` events |
| **Watch-Tag Filter** | Tag normalization + `TAG_ALIASES` | Maps operator terms (`bike`, `vehicle`, `weapon`, `bag`) to COCO/YOLO classes so irrelevant events skip VLM calls |
| **Vision Reasoning** | Groq (`qwen/qwen3.8-27b`) or OpenRouter (`google/gemini-2.0-flash-001`) | Inspects event frame + metadata + prompt; invokes structured tools for logging and alerting |
| **Shared Config** | `fastapi/prompts.json` (atomic temp-file swap + thread lock) | Stores `default_prompt`, `default_tags`, and per-video `{ prompt, tags }` across users |
| **Client Storage** | Browser `localStorage` | Stores frame index (thumbnails + detections), activity logs, and offline fallback for prompts/tags |

### Backend API Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Returns `{ "ok": true, "providers": { "groq": bool, "openrouter": bool } }` |
| `GET` | `/prompts` | Reads shared `default_prompt`, `default_tags`, and per-video map from `fastapi/prompts.json` |
| `PUT` | `/prompts` | Atomically updates default or per-video prompt and watch tags |
| `POST` | `/detect` | Runs YOLO26n + IoU tracking + watch-tag matching on a base64 JPEG/PNG/WebP frame |
| `POST` | `/analyze` | Sends event frame + telemetry + prompt + event metadata to the VLM with tool calling |
| `POST` | `/summarize` | Summarizes up to 150 chronological logs into overview, highlights, and recommended actions |

### Key UX & Operational Decisions
- **Single-viewport console:** Video stage, controls, watch tags, and monitoring prompt sit on the left; live snapshot and a tabbed panel (**Activity feed**, **Alerts**, **AI summary**) sit on the right—no vertical scrolling needed on desktop.
- **Inline video library (auto-start, stop-on-end):** Selecting a video card (or uploading a clip) immediately loads its saved prompt/tags and starts playback; videos stop cleanly at the end (`ENDED`) instead of looping.
- **Cold-start awareness:** Because FastAPI Cloud sleeps on inactivity, `backend-health.js` pings `/health` on open with a `15s` timeout and `2.5s`–`5s` retries, delaying the wake-up banner by `350ms` so already-warm servers never flash unnecessarily.

---

## 2. Assumptions

- **Simulated drone dataset:** Three sample clips in `video/` (`15fps-surveillance-video.mp4`, `17189410_1080_1920_60fps.mp4`, `facility-surveillance-joined.mp4`) stand in for a live docked drone stream, paired with source and timestamp telemetry.
- **Detector vocabulary:** `YOLO26n` recognizes standard COCO classes. Unusual or domain-specific objects outside COCO require custom fine-tuning or leaving watch tags empty to forward detections directly to the VLM.
- **Evidence-only reporting:** System instructions explicitly forbid guessing unreadable license plates (must return `"unreadable"`) or unseen details.
- **Single-process tracking:** `track_sessions` lives in FastAPI memory per process; multi-worker deployments would require shared state (e.g., Redis).
- **Ephemeral cloud filesystem:** `fastapi/prompts.json` persists across users on a running instance or local disk, but stateless cloud hosts reset local files on redeploy unless backed by a database or persistent volume.
- **Licensing:** Ultralytics `YOLO26n` is AGPL-3.0 licensed; commercial production use requires reviewing Ultralytics' licensing terms.

---

## 3. Tool Choices

| Choice | Alternative Considered | Why I Picked It |
|---|---|---|
| **Two-stage `YOLO26n` + VLM** | Sending every frame directly to a VLM | Running lightweight YOLO locally cuts token cost, avoids `429` rate limits, and provides millisecond bounding boxes for tracking. The VLM only investigates meaningful events. |
| **IoU Multi-Frame Tracker** | Single-frame detection only | A single-frame model cannot tell if a person just arrived or has been loitering. Greedy same-class IoU tracking (`>= 0.12`) maintains track IDs and triggers `person_dwell` after `10s`. |
| **Watch-Tag Pre-Filter with Aliases** | Exact COCO class matching | Operators think in plain terms (`vehicle`, `bike`, `bag`, `weapon`). `TAG_ALIASES` bridges those terms to YOLO classes without retraining. Leaving tags empty forwards all events. |
| **VLM Tool Calling (`raise_security_alert`, etc.)** | Regex `if ... alert` clause parsing | Earlier regex parsing failed on nuanced natural-language rules involving colors, actions, or counts. Structured function calling supports arbitrary rules while requiring `reason`, `severity`, and `evidence`. |
| **Groq (`qwen/qwen3.8-27b`) / OpenRouter (`gemini-2.0-flash-001`)** | Single hardcoded model provider | FastAPI abstracts both behind a `PROVIDERS` map so providers/models can be swapped via environment variables while keeping API keys server-side. |
| **FastAPI + Vite (Vanilla JS)** | Monolithic framework or client-side API keys | Keeps ML dependencies (`torch`, `ultralytics`, `opencv`) and API secrets strictly on the backend, while letting the static frontend deploy cheaply on Vercel. |
| **Shared `fastapi/prompts.json` (atomic writes)** | Browser `localStorage` only | Prompts and watch tags previously applied only to one browser. An atomic temp-file swap with a thread lock gives zero-dependency multi-user sync with `localStorage` as an offline cache. |

---

## 4. Testing

Testing covered both **deterministic backend/UI behavior** and **dynamic scenario-driven inputs** (routine footage, changing prompts/tags, edge cases, and emergency alerts).

### Scenario & API Test Matrix

| Category | Scenario / Input | Expected Result |
|---|---|---|
| **Routine tracking** | `12:00`, Garage, blue truck enters frame | Frame index records timestamp, zone, truck object, and summary. Searching `truck` in `frames.html` returns it. |
| **Emergency / Alert** | `00:01`, Main gate, person lingering matching after-hours rule | `raise_security_alert` fires with `severity` and `evidence`; appears in **Alerts** tab and stays searchable. |
| **False-positive control** | `14:00`, Main gate, person visible (rule only applies at night) | Logged as routine observation; no false night-gate alert raised. |
| **Dynamic watch tags** | Set tags to `["car"]` while only a `person` appears | YOLO indexes frame and skips VLM (`forward_to_vision: false`). |
| **Alias expansion** | Set tag to `["bike"]`, YOLO detects `motorcycle` | Alias matches and escalates frame to the VLM. |
| **Dynamic prompt update** | Edit monitoring prompt/tags and click **Save** | `PUT /prompts` atomically writes `fastapi/prompts.json`; `GET /prompts` serves the updated config to all users. |
| **Invalid `/analyze` input** | Empty body (no image, no description) or unsupported image format | Returns `HTTP 400` with a clear validation message. |
| **Missing API key** | Valid request with `GROQ_API_KEY` unset | Returns `HTTP 503` without exposing secrets. |
| **Cold-start wake-up** | Open frontend while FastAPI Cloud is sleeping | Banner shows *"Backend is waking up…"* with spinner and elapsed timer, retries `/health` until `{ ok: true, providers: {...} }`, then flips to `SYSTEM READY`. |
| **Playback lifecycle** | Click any video card in the inline gallery | Video auto-starts with its saved prompt/tags and stops at EOF (`ENDED`, no loop). |

### Checks Run Locally
- **Frontend production build:** `npm run build` succeeds cleanly in `~330ms` (bundles `index.html`, `frames.html`, CSS, and shared `backend-health` chunk).
- **Backend lazy-import check:** Verified `main.app.title` loads without eagerly importing `cv2` or `YOLO`.
- **Health endpoint verification:** Confirmed `GET /health` returns `{ ok: bool, providers: { groq: bool, openrouter: bool } }`.

> **Note:** Because live VLM outputs are non-deterministic, automated tests should mock upstream provider HTTP responses and verify request routing, tool-action normalization, and UI filtering separately.

---

## 5. Results

*(Representative outputs matching Security Analyst's live JSON schemas and UI formatting.)*

### Example Frame Description (`POST /analyze`)
> **Summary:** One white sedan entering the north gate lane and moving slowly toward the parking area.  
> **Objects:** `1 × white car · north gate · plate unreadable`  
> **Activity:** Vehicle approached the gate barrier and slowed down.

### Example Vehicle Tool Call (`log_vehicle_entry`)
> `Blue pickup truck observed (camera view) · plate unreadable`  
> *Timestamp:* `12:00:14 · video 14.0s`

### Example Security Alert (`raise_security_alert`)
> **HIGH** · `Person lingering near the main gate entrance at 00:01.`  
> *Reason:* Matches operator rule for after-hours perimeter loitering.  
> *Evidence:* Single person visible near main gate across multiple tracked frames (`dwell: 12.4s`).

### Example Cross-Footage Summary & Agent Recommendations (`POST /summarize`)
> **Summary:** Observed 2 persons and 1 white sedan across 18 analyzed frames with 1 after-hours gate alert raised.  
> **Highlights:** `Person dwell detected at 12.4s` · `Vehicle entered frame at 00:22`  
> **Recommendations:** `Review flagged gate clip in Search frames` · `Verify gate lighting and access log for 00:01–00:03`

### Notable Debugging / Iteration Result
During deployment to FastAPI Cloud, the app crashed in `cv2/__init__.py:164` on Python `3.15.2` because `ultralytics` pulled GUI `opencv-python` (requiring `libGL.so.1`). Fixing it with `opencv-python-headless`, `[tool.uv] override-dependencies`, pinning Python `3.12` (`.python-version` + `requires-python = ">=3.10,<3.14"`), and lazy-importing `cv2`/`YOLO` inside `detect_objects()` resolved the crash and sped up cold starts.

---

## 6. AI Tool Usage

AI coding assistants were used as directed engineering partners throughout the build:

- **Architecture & initial scaffolding:** Used AI to draft the two-stage `YOLO26n` → VLM funnel, FastAPI endpoints, and frontend layout, then reviewed trade-offs around latency, token cost, and false-positive alerts.
- **Replacing regex rules with tool calling:** Directed AI to refactor brittle `if ... alert` string parsing into structured function calling (`log_security_event`, `log_vehicle_entry`, `raise_security_alert`) so arbitrary operator policies work cleanly.
- **Root-cause debugging on FastAPI Cloud:** Had AI inspect the partial `cv2` traceback, verify installed OpenCV packages in `.venv`, and apply the headless OpenCV override, Python 3.12 pin, and lazy imports.
- **UX redesign & polish:** After reviewing the running UI, directed AI to redesign the scrolling layout into a single-viewport console (`100dvh`), add the inline video gallery with auto-start/stop-on-end, fix per-video prompt precedence, move config to shared `fastapi/prompts.json`, and build the `/health` cold-start wake-up banner.
- **Verification:** Reviewed diffs and ran local builds/checks after each iteration rather than accepting changes blindly.

---

## 7. Next Steps

With more time, I would prioritize these improvements toward production readiness:

1. **Automated test suite (`pytest` + Playwright):** Mocked VLM tests for `/detect`, `/analyze`, `/summarize`, and `/prompts`, plus end-to-end UI tests for search, filters, and alerts.
2. **Persistent database & object storage:** Replace `localStorage` and `fastapi/prompts.json` with **PostgreSQL** (prompts, rules, telemetry, logs), **S3/GCS** (thumbnails & clips), and authentication/RBAC.
3. **Semantic frame search:** Generate visual embeddings (e.g., CLIP/SigLIP) with `pgvector` or OpenSearch so operators can run natural-language queries like *"red SUV near loading dock last Tuesday."*
4. **Distributed tracking & edge-cloud tiering:** Move tracker state to **Redis** keyed by `camera_id` / `drone_id` for horizontal scaling, and run object detection on the drone dock/edge box so only keyframes cross the network.
5. **Follow-up Q&A chat & alert integrations:** Add a conversational query panel over indexed logs plus per-track alert cooldowns and Slack/SMS/webhook delivery.

---

## 8. New Tools

Tools and concepts that were new (or deepened significantly) while building Security Analyst:

- **Vision-Language Model (VLM) Tool Calling:** Using Groq/OpenRouter multimodal models with structured OpenAI-style function calling (`log_security_event`, `log_vehicle_entry`, `raise_security_alert`) to turn visual scenes into typed actions with evidence rather than freeform text.
- **Ultralytics `YOLO26n` + Custom IoU Tracking:** Combining lightweight CPU object detection with stateful multi-frame tracking to compute object dwell times (`person_dwell`) and lifecycle events.
- **FastAPI Cloud & `uv` Dependency Overrides:** Diagnosing serverless cold-start behavior (leading to the `/health` wake-up monitor) and resolving transitive GUI OpenCV conflicts using `[tool.uv] override-dependencies` and Python version pinning.

*(Update this section with any other tools that were specifically new to you before sharing the final report.)*

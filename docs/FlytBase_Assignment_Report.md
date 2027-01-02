# Sentinel — Drone Security Analyst Agent
**FlytBase Hiring Assignment Report · Agentic AI Engineer**

> **Live Prototype:** `<Add your deployed Vercel / Frontend URL>`  
> **Backend API:** `<Add your deployed FastAPI URL>`  
> **Video Walkthrough (5–8 min):** `<Add your Google Drive / Loom / YouTube link>`

---

## 1. Executive Summary

**Sentinel** is a working prototype of an autonomous **Drone Security Analyst Agent** designed for a docked property-monitoring drone. It processes timestamped video frames alongside telemetry context, detects and tracks objects efficiently at the edge/CPU layer, escalates only relevant event frames to a Vision-Language Model (VLM), indexes frames for search, and raises operator-facing security alerts via structured tool calling.

Instead of sending every frame to an expensive LLM, Sentinel uses a **two-stage funnel**:
1. **Stage 1 — Fast local detection & tracking (`YOLO26n` + IoU Tracker + Watch-Tag Pre-Filter):** Runs on every sampled frame to detect objects, assign persistent track IDs, emit lifecycle events (`object_entered_view`, `person_dwell`, `object_left_view`), and filter against operator-configured watch tags.
2. **Stage 2 — Prompt-aware VLM investigation (`Groq` / `OpenRouter` + Tool Calling):** Invoked **only** when a matching event occurs. The VLM inspects the frame, telemetry, and operator prompt, then autonomously calls `log_security_event`, `log_vehicle_entry`, and/or `raise_security_alert`.

A single-viewport web console brings together the video library, live player, watch tags, editable monitoring prompt (shared across users via the backend), live snapshot, filterable activity feed, alerts, cross-footage AI summary, and a dedicated searchable frame history view.

---

## 2. Feature Spec

### Value to a Property Owner
A property owner or security operator cannot continuously watch hours of drone or CCTV footage. Sentinel converts raw video and telemetry into a **searchable, event-driven security log** that:
- Surfaces time-sensitive incidents immediately without manual scrubbing.
- Answers "what happened, when, and where?" through object/text search and AI summaries.
- Adapts to changing site rules via natural-language prompts and watch tags—no code changes required.
- Cuts inference cost and latency by filtering routine, uneventful frames before calling a VLM.

### Key Requirements
1. **Event-driven frame analysis with telemetry context:** Sample timestamped video frames, pair them with camera/position telemetry, detect and track objects, and produce concise structured descriptions (objects, colors, counts, locations, confidence, readable plates).
2. **Searchable frame-by-frame index & ongoing logs:** Persist analyzed frames and event logs so operators can filter by object/text, zone, and time, export JSON/CSV reports, and generate an AI summary across the full footage.
3. **Rule-aware security alerting:** Allow operators to define custom monitoring prompts and watch tags per video (shared across users), evaluate rules via VLM tool calling, and separate actionable alerts from routine observations.

---

## 3. System Architecture & Data Pipeline

### High-Level Flow

```mermaid
flowchart LR
    U["Operator Browser (Vite Dashboard)"] -->|"1. Sampled frame + telemetry"| D["POST /detect (FastAPI)"]
    D --> Y["YOLO26n Object Detector"]
    Y --> T["IoU Multi-Frame Tracker"]
    T --> F["Watch-Tag Pre-Filter (with Aliases)"]
    F -->|"Routine / non-matching"| IDX["Frame Index & Activity Logs"]
    F -->|"Matching event only"| A["POST /analyze (FastAPI)"]
    P["Shared prompts.json (GET/PUT /prompts)"] --> A
    A --> VLM["VLM (Groq / OpenRouter) + Tool Calling"]
    VLM -->|"log_security_event / log_vehicle_entry"| IDX
    VLM -->|"raise_security_alert"| AL["Alerts Queue"]
    IDX --> S["POST /summarize (Cross-Footage AI Summary)"]
```

### Component Breakdown

| Layer | Technology | Responsibility |
|---|---|---|
| **Frontend Console** | Vanilla JS + Vite (`index.html`, `frames.html`, `app.js`, `surveillance.js`, `style.css`) | Single-viewport monitor console, inline video gallery with auto-start/auto-stop, watch-tag editor, tabbed Feed/Alerts/AI Summary panel, searchable frame history page |
| **Backend API** | Python 3.12 + FastAPI (`fastapi/main.py`) | Stateless HTTP endpoints for detection, VLM investigation, footage summarization, health checks, and shared prompt persistence |
| **Detection & Tracking** | Ultralytics `YOLO26n` (CPU) + greedy same-class IoU tracker | Fast per-frame bounding boxes (`imgsz=640`), track IDs across frames, `object_entered_view` / `person_dwell` (≥10s) / `object_left_view` events |
| **Watch-Tag Filter** | Tag normalization + alias expansion (`TAG_ALIASES`) | Maps operator terms (e.g., `bike` → `bicycle`, `motorcycle`; `vehicle` → `car`, `truck`, `bus`, `motorcycle`, `bicycle`) to YOLO classes so irrelevant events skip VLM calls |
| **Vision Reasoning** | Groq (`qwen/qwen3.8-27b` default) or OpenRouter (`google/gemini-2.0-flash-001` default) | Inspects event frame + metadata + operator prompt; invokes function tools for structured logging and alert decisions |
| **Shared Config Storage** | `fastapi/prompts.json` (atomic temp-file swap + thread lock) | Stores `default_prompt` and per-video prompts (`videos` map) so updates apply to all users |
| **Local Client Storage** | Browser `localStorage` | Caches frame index, ongoing activity logs, watch tags, and offline prompt fallback |

### Backend API Endpoints

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/health` | Returns service health and whether provider API keys (`groq`, `openrouter`) are configured. |
| `GET` | `/prompts` | Reads shared `default_prompt` and per-video prompt map from `fastapi/prompts.json`. |
| `PUT` | `/prompts` | Atomically updates `default_prompt` or a specific video's `filename` → `prompt`. |
| `POST` | `/detect` | Runs YOLO26n + IoU tracking + watch-tag matching on a base64 JPEG/PNG/WebP frame. |
| `POST` | `/analyze` | Sends event frame + telemetry + prompt + event metadata to the VLM with tool calling. |
| `POST` | `/summarize` | Summarizes up to 150 chronological footage log entries into summary, highlights, and follow-up actions. |

---

## 4. Design Decisions & Tool Choices

### Why Two-Stage (`YOLO26n` + VLM) Instead of Pure VLM?
- **Cost & latency:** Calling a VLM every 2 seconds on empty or static scenes wastes tokens and hits rate limits (HTTP 429). Running lightweight YOLO locally filters out uneventful frames so the VLM only investigates meaningful state changes.
- **Event continuity:** A pure single-frame VLM call doesn't know whether a person just arrived or has been loitering for 10 seconds. The IoU tracker maintains per-session track IDs and emits `person_dwell` events automatically.

### Why Watch-Tag Pre-Filtering with Aliases?
- Operators think in plain terms (`vehicle`, `bike`, `weapon`, `bag`, `package`), while COCO/YOLO uses specific labels (`car`, `truck`, `motorcycle`, `knife`, `backpack`). `TAG_ALIASES` bridges that gap without retraining the detector.
- An empty watch-tag list forwards all YOLO events, keeping behavior flexible.

### Why VLM Tool Calling Instead of Regex Prompt Parsing?
- Earlier iterations parsed explicit `if ... alert` clauses in Python. While deterministic, it broke on natural-language instructions involving colors, actions, counts, or nuanced rules.
- Switching to structured function tools (`log_security_event`, `log_vehicle_entry`, `raise_security_alert`) lets **any** operator rule work—backed by required fields (`evidence`, `reason`, `severity`) to reduce hallucinated alerts.

### Why Shared `fastapi/prompts.json`?
- Initially, prompts lived only in browser `localStorage`, meaning edits only affected the current user's browser.
- Adding `GET /prompts` and `PUT /prompts` backed by an atomic JSON file gives a zero-dependency shared source of truth across users while keeping `localStorage` as an instant cache/offline fallback.

### Why Separate Frontend (Vite) and Backend (FastAPI)?
- Keeps API keys (`GROQ_API_KEY`, `OPENROUTER_API_KEY`) strictly server-side.
- Lets the lightweight static frontend deploy globally (e.g., Vercel) while the Python ML service runs on a dedicated host.
- Supports swapping between `groq` and `openrouter` via environment variables without frontend changes.

---

## 5. Assumptions & Constraints

- **Simulated drone feed:** Three sample video clips in `video/` stand in for a live drone camera feed, paired with source/timestamp telemetry.
- **Detector vocabulary:** YOLO26n detects standard COCO classes. Unusual domain-specific objects outside COCO require either custom fine-tuning or leaving watch tags empty / sampling directly to the VLM.
- **Plate & visual accuracy:** System instructions explicitly forbid guessing unreadable license plates (must return `"unreadable"`) or unseen details.
- **Single-process tracker:** `track_sessions` is held in memory inside the FastAPI process; multi-worker deployments require Redis or another shared store.
- **Ephemeral cloud filesystem:** `fastapi/prompts.json` persists across users on a running container or local disk, but stateless cloud hosts reset local files on redeploy unless backed by a persistent volume or database.
- **Licensing note:** Ultralytics YOLO26n is AGPL-3.0 licensed; production/commercial use requires reviewing Ultralytics' licensing terms.

---

## 6. Implementation Highlights & UX Redesign

To make the application clear, calm, and immediately usable without excessive scrolling:

1. **Single-Viewport Console (`100dvh`):**
   - Removed the oversized hero header and consolidated the clock, API connection indicator, and `Search frames` counter into a slim `54px` top bar.
   - Left column holds the full-height video stage + single-row control bar above a compact **Watch Tags + Monitoring Prompt** dock.
   - Right column pairs a concise **Live Snapshot** card with a **unified tabbed panel** switching between **Activity feed**, **Alerts** (with live badge count), and **AI summary**.
   - Gracefully stacks vertically on smaller screens (`<= 1080px`).

2. **Inline Video Library on Launch (Auto-Start / Auto-Stop):**
   - Opening the app no longer auto-plays a default video. Instead, the video stage displays all available videos as clean cards with thumbnail previews and their associated prompts (`PROMPT` vs `DEFAULT`).
   - Selecting any card (or uploading a clip) immediately loads its prompt, switches into the player, and auto-starts surveillance—no extra click required.
   - When the video ends, playback does **not** loop: surveillance automatically stops, updates the badge to `ENDED`, and preserves all captured logs/frames.

3. **Searchable Frame History (`frames.html`):**
   - Dedicated view displaying captured frame thumbnails, timestamps, bounding-box object pills, tool actions, and alert highlights with live search and filtering.

4. **Cross-Footage AI Summary & Exports:**
   - Live auto-rolling stats (`FRAMES`, `TRACKS`, `LOGS`, `ALERTS`) plus a one-click **✦ Summarize** call to `POST /summarize` producing an executive overview, factual highlights, and recommended operator actions.
   - Activity logs can be filtered (`All`, `VLM`, `Vehicles`, `Events`, `Alerts`), cleared, or exported as **JSON** or **CSV**.

---

## 7. Experimentation & Iteration Log

| Iteration | Problem Encountered | Change Made & Result |
|---|---|---|
| **1. Alert Rule Strategy** | Simple `if ... alert` string parser missed nuanced policies (colors, actions, counts). | Replaced with VLM tool calling (`raise_security_alert` with required `reason`, `severity`, `evidence`). Works across arbitrary scenes and rules. |
| **2. Inference Cost & Noise** | Sending every frame to the VLM hit rate limits and logged redundant observations. | Added YOLO26n + IoU tracker + watch-tag pre-filtering with alias expansion. Only new/dwell/exit events matching watch tags hit the VLM. |
| **3. FastAPI Cloud Deploy Crash** | Deployment failed inside `cv2/__init__.py:164` (`import_module("cv2")`) on `cpython-3.15.2` because `ultralytics` pulled GUI `opencv-python` (requiring `libGL.so.1`) and cloud defaulted to Python 3.15. | Added `opencv-python-headless` with `[tool.uv] override-dependencies`, pinned Python `3.12` via `.python-version` and `requires-python = ">=3.10,<3.14"`, and lazy-imported `cv2`/`YOLO` inside `detect_objects()`. |
| **4. Layout Clutter** | Stacked sections required scrolling to see video, feed, tags, and prompt together. | Redesigned into a full-width `100dvh` 2-column command console with bottom tags/prompt dock and tabbed right-hand panel. |
| **5. Video Entry & Prompt Sync** | Default video played immediately; associated per-video prompts were shadowed by `sentinel-operator-prompt` in `getOperatorPrompt()`, and prompts were browser-local only. | Added inline gallery on load with auto-start & stop-on-end; fixed prompt precedence (`video prompt → input → default`); moved prompt storage to shared `fastapi/prompts.json` (`GET/PUT /prompts`). |

---

## 8. Testing & Verification

### Functional & API Test Cases

| Case | Input / Scenario | Expected Result |
|---|---|---|
| **Truck logged** | `12:00`, Garage, blue truck enters frame | Frame index records timestamp, zone, truck object, and summary. Searching `truck` returns the frame. |
| **Midnight gate alert** | `00:01`, Main gate, person detected matching rule | `raise_security_alert` fires with `severity` and `evidence`; appears in Alerts queue and remains searchable. |
| **Daytime routine person** | `14:00`, Main gate, person visible (rule only for night) | Indexed cleanly as routine observation; no false night-gate alert raised. |
| **Empty `/analyze` request** | No image and no text description | Returns `HTTP 400` with clear validation error. |
| **Missing provider key** | Valid request, `GROQ_API_KEY` absent | Returns `HTTP 503` without leaking credentials. |
| **Invalid image format** | Non-JPEG/PNG/WebP data URL | Returns `HTTP 400` with supported-format message. |
| **Watch-tag filtering** | Watch tags = `["car"]`, frame contains only `person` | YOLO indexes frame, skips VLM call (`forward_to_vision: false`). |
| **Alias expansion** | Watch tag = `["bike"]`, YOLO detects `motorcycle` | Matches alias and forwards frame to VLM. |
| **Auto-start / no loop** | Click video card in inline gallery | Video starts immediately with saved prompt; stops at end with `ENDED` badge (no replay). |
| **Shared prompt persistence** | Edit prompt & click Save | `PUT /prompts` writes `fastapi/prompts.json`; `GET /prompts` serves updated prompt to all clients. |

### Verification Executed
- **Frontend production build:** `npm run build` succeeds cleanly (Vite bundles `index.html`, `frames.html`, CSS, and JS modules in `< 1s`).
- **Backend import & lazy-loading check:** `python -c "import main; print(main.app.title)"` loads `Sentinel Vision API` without eagerly loading `cv2`/`YOLO`.
- **Prompts endpoint smoke test:** `GET /prompts` returns `{ "default_prompt": ..., "videos": ... }`.

> **Testing note:** Because live LLM responses are non-deterministic, repeatable automated tests should mock the upstream provider HTTP call and assert request forwarding, tool-action normalization, and dashboard filtering separately.

---

## 9. Sample Outputs

*(Representative examples illustrating Sentinel's actual log, alert, and summary schemas.)*

- **Vehicle Log (`log_vehicle_entry`):**
  > `Blue pickup truck observed (camera view) · plate unreadable` — `12:00:14 · video 14.0s`
- **Security Alert (`raise_security_alert`):**
  > **HIGH** · `Person lingering near the main gate entrance at 00:01.`  
  > *Reason:* Matches operator rule for after-hours perimeter loitering.  
  > *Evidence:* Single person visible near main gate across multiple tracked frames (`dwell: 12.4s`).
- **AI Footage Summary (`POST /summarize`):**
  > **Summary:** Observed 2 persons and 1 white sedan across 18 analyzed frames with 1 after-hours gate alert raised.  
  > **Highlights:** `Person dwell detected at 12.4s` · `Vehicle entered frame at 00:22`  
  > **Next:** `Review flagged gate clip in Search Frames`

---

## 10. Reasoning & Scalability Path

To evolve Sentinel from a single-dock prototype into a production multi-drone platform:

1. **Persistent Multi-Tenant Storage:**
   - Replace `localStorage` and `fastapi/prompts.json` with **PostgreSQL** (prompts, rules, telemetry, event logs) + **S3/GCS** (frame thumbnails & video clips) + optional **pgvector / OpenSearch** for semantic frame search (e.g., *"red SUV near loading dock last Tuesday"*).
2. **Distributed Video Pipeline & Shared Tracking:**
   - Move frame ingestion to **RTSP/WebRTC workers** publishing to a message queue (Kafka/Redis Streams).
   - Store tracker state in **Redis** keyed by `drone_id` / `camera_id` so multiple FastAPI workers scale horizontally.
3. **Edge-to-Cloud Tiering:**
   - Run lightweight object detection (`YOLO`/TensorRT) directly on the drone dock or edge box so only event keyframes cross the network—dramatically cutting bandwidth.
4. **Reliability & Alert Governance:**
   - Add per-track alert cooldowns/deduplication, exponential backoff for provider `429` limits, dead-letter queues, and human-in-the-loop escalation (Slack/SMS/email/webhook).
5. **Security & Compliance:**
   - Add authentication/RBAC, per-tenant isolation, audit logs, configurable data retention, and review Ultralytics AGPL-3.0 vs commercial licensing.

---

## 11. AI Tool Usage & Process

AI coding assistants were used throughout the workflow as directed engineering partners rather than unreviewed generators:

- **Architecture & breakdown:** Used AI to draft the initial two-stage detection → VLM pipeline, FastAPI routes, and assignment documentation, then reviewed trade-offs around latency, cost, and hallucination risk.
- **Iterative debugging:** Directed AI to inspect partial FastAPI Cloud deployment logs (`cv2/__init__.py:164` on Python 3.15), verify the root cause directly against the local virtualenv, and apply targeted fixes (`opencv-python-headless`, Python 3.12 pin, lazy imports).
- **Prompt & UX refinement:** Reviewed the running interface and redirected the AI to solve real usability gaps—replacing a scrolling multi-row layout with a single-viewport console, swapping default auto-play for an inline video picker, enforcing stop-on-end, fixing per-video prompt precedence, and moving prompts to a shared backend JSON file.
- **Verification mindset:** Verified every backend and frontend change with local builds/imports and separated deterministic checks (schema, API errors, tag filtering) from variable LLM outputs.

---

## 12. Next Steps (With More Time)

1. **Automated test suite (`pytest` + Playwright):** Mocked VLM provider tests for `/detect`, `/analyze`, `/summarize`, and `/prompts`, plus E2E UI checks.
2. **Real database & auth:** Swap `localStorage` + `prompts.json` for Postgres/Supabase with multi-user sync across redeploys and login protection.
3. **Semantic / natural-language frame search:** Generate embeddings (e.g., CLIP/SigLIP) for indexed frames so operators can search concepts beyond exact labels.
4. **Follow-up Q&A chat panel:** Allow operators to ask contextual questions directly over the stored frame index and footage logs (e.g., *"How many cars entered before 5 PM?"*).
5. **Live telemetry overlay & drone map:** Render synchronized GPS/altitude/heading telemetry alongside bounding boxes on the live player.

---

## 13. Suggested Video Walkthrough Structure (5–8 min)

Per the assignment guidelines (**~80% demo / ~20% process**, with voiceover):

1. **Demo (~5–6 min):**
   - Open the deployed console showing the clean single-viewport layout and inline video gallery with associated prompts.
   - Click a video to demonstrate auto-start, YOLO watch-tag pre-filtering, live snapshot updates, and activity feed streaming.
   - Show an alert triggered via VLM tool calling with `severity` and `evidence`.
   - Edit a prompt, save it, and show it persisting via `GET/PUT /prompts`.
   - Click **✦ Summarize** for the cross-footage AI summary and export logs (JSON/CSV).
   - Open **Search frames** (`frames.html`) and filter by object/text.
   - Briefly highlight scalability (two-stage funnel, edge-cloud split, Redis/Postgres migration).
2. **Process (~1.5–2 min):**
   - Share your initial problem breakdown and first prompt.
   - Walk through one key technical iteration (e.g., switching from regex alerts to VLM tool calling, or diagnosing the FastAPI Cloud OpenCV/Python 3.15 crash).
   - Mention what you verified locally and what you would build next.

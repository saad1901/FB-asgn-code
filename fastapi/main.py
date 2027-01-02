import json
import os
import base64
import re
import threading
from pathlib import Path
from typing import Any

import httpx
import numpy as np
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / '.env', override=True)

app = FastAPI(title="Sentinel Vision API", version="1.0.0")
detector = None
detector_lock = threading.Lock()
predict_lock = threading.Lock()
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
    expose_headers=["Retry-After"],
)

PROMPTS_FILE = BASE_DIR / "prompts.json"
prompts_lock = threading.Lock()
DEFAULT_OPERATOR_PROMPT = (
    "Monitor this camera feed for anything relevant to the watch tags and these instructions. "
    "Describe what is clearly visible—objects, colors, counts, actions, and any readable text. "
    "Log notable events using the available tools. Raise a security alert only when a clear concern "
    "or rule in these instructions is visibly satisfied, including the frame time and visual evidence. "
    "Do not guess details that are not visible."
)


DEFAULT_WATCH_TAGS = ["car", "person"]


def read_prompts_file() -> dict[str, Any]:
    if not PROMPTS_FILE.exists():
        return {"default_prompt": DEFAULT_OPERATOR_PROMPT, "default_tags": list(DEFAULT_WATCH_TAGS), "videos": {}}
    try:
        data = json.loads(PROMPTS_FILE.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return {"default_prompt": DEFAULT_OPERATOR_PROMPT, "default_tags": list(DEFAULT_WATCH_TAGS), "videos": {}}
        default_prompt = str(data.get("default_prompt") or DEFAULT_OPERATOR_PROMPT).strip() or DEFAULT_OPERATOR_PROMPT
        raw_default_tags = data.get("default_tags")
        default_tags = normalize_tags(raw_default_tags) if isinstance(raw_default_tags, list) else list(DEFAULT_WATCH_TAGS)
        raw_videos = data.get("videos")
        videos: dict[str, dict[str, Any]] = {}
        if isinstance(raw_videos, dict):
            for k, v in raw_videos.items():
                fname = Path(str(k)).name.strip()
                if not fname:
                    continue
                if isinstance(v, dict):
                    prompt_val = str(v.get("prompt") or "").strip()
                    tags_val = normalize_tags(v.get("tags")) if isinstance(v.get("tags"), list) else list(default_tags)
                    videos[fname] = {"prompt": prompt_val, "tags": tags_val}
                elif isinstance(v, str):
                    videos[fname] = {"prompt": v.strip(), "tags": list(default_tags)}
        return {"default_prompt": default_prompt, "default_tags": default_tags, "videos": videos}
    except (OSError, ValueError):
        return {"default_prompt": DEFAULT_OPERATOR_PROMPT, "default_tags": list(DEFAULT_WATCH_TAGS), "videos": {}}


def write_prompts_file(data: dict[str, Any]) -> None:
    tmp_path = PROMPTS_FILE.with_suffix(".json.tmp")
    tmp_path.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp_path.replace(PROMPTS_FILE)


class PromptsUpdateRequest(BaseModel):
    default_prompt: str | None = Field(default=None, max_length=6000)
    default_tags: list[str] | None = Field(default=None, max_length=30)
    filename: str | None = Field(default=None, max_length=255)
    prompt: str | None = Field(default=None, max_length=6000)
    tags: list[str] | None = Field(default=None, max_length=30)

def resolve_model_path() -> str:
    configured = (os.getenv("YOLO_MODEL") or "yolo26n.pt").strip()
    candidate = Path(configured)
    if not candidate.is_absolute():
        local = BASE_DIR / candidate
        if local.exists():
            return str(local)
    return configured


def parse_model_json(raw: str) -> dict[str, Any]:
    """Strip reasoning blocks and markdown code fences before parsing JSON."""
    cleaned = re.sub(r"<think>.*?</think>", "", raw or "", flags=re.I | re.S).strip()
    if not cleaned:
        return {}
    fenced = re.search(r"```(?:json)?\s*(.*?)\s*```", cleaned, flags=re.I | re.S)
    candidate = fenced.group(1).strip() if fenced else cleaned
    for text in (candidate,):
        try:
            parsed = json.loads(text)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
    start, end = candidate.find("{"), candidate.rfind("}")
    if start != -1 and end > start:
        try:
            parsed = json.loads(candidate[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
    return {"summary": cleaned, "objects": [], "activity": cleaned}


TAG_ALIASES: dict[str, set[str]] = {
    "person": {"person"},
    "people": {"person"},
    "human": {"person"},
    "pedestrian": {"person"},
    "man": {"person"},
    "woman": {"person"},
    "car": {"car"},
    "sedan": {"car"},
    "suv": {"car"},
    "van": {"car", "truck"},
    "truck": {"truck"},
    "pickup": {"truck"},
    "lorry": {"truck"},
    "bus": {"bus"},
    "vehicle": {"car", "truck", "bus", "motorcycle", "bicycle"},
    "bike": {"bicycle", "motorcycle"},
    "bicycle": {"bicycle"},
    "cycle": {"bicycle"},
    "motorcycle": {"motorcycle"},
    "motorbike": {"motorcycle"},
    "scooter": {"motorcycle"},
    "weapon": {"knife", "scissors", "baseball bat"},
    "knife": {"knife"},
    "blade": {"knife", "scissors"},
    "bag": {"backpack", "handbag", "suitcase"},
    "backpack": {"backpack"},
    "handbag": {"handbag"},
    "suitcase": {"suitcase"},
    "luggage": {"suitcase", "backpack"},
    "package": {"backpack", "suitcase", "handbag"},
    "animal": {"dog", "cat", "bird", "horse", "sheep", "cow"},
}


def normalize_tags(tags: list[str] | None) -> list[str]:
    seen: set[str] = set()
    cleaned: list[str] = []
    for raw in tags or []:
        tag = re.sub(r"\s+", " ", str(raw or "").strip().lower())
        if not tag or tag in seen:
            continue
        seen.add(tag)
        cleaned.append(tag)
        if len(cleaned) >= 30:
            break
    return cleaned


def expand_tag_to_classes(tag: str) -> set[str]:
    low = tag.strip().lower()
    if not low:
        return set()
    if low in TAG_ALIASES:
        return TAG_ALIASES[low]
    if low.endswith("s") and low[:-1] in TAG_ALIASES:
        return TAG_ALIASES[low[:-1]]
    singular = low[:-1] if low.endswith("s") and len(low) > 3 else low
    return {low, singular}


def match_label_against_tags(label: str, tags: list[str]) -> list[str]:
    label_low = str(label or "").strip().lower()
    if not label_low or not tags:
        return []
    matched = []
    for tag in tags:
        targets = expand_tag_to_classes(tag)
        if label_low in targets or any(t and (t == label_low or label_low in t.split()) for t in targets):
            matched.append(tag)
    return matched

PROVIDERS = {
    "groq": {
        "url": "https://api.groq.com/openai/v1/chat/completions",
        "key_env": "GROQ_API_KEY",
        "model_env": "GROQ_VISION_MODEL",
        "default_model": "qwen/qwen3.8-27b",
    },
    "openrouter": {
        "url": "https://openrouter.ai/api/v1/chat/completions",
        "key_env": "OPENROUTER_API_KEY",
        "model_env": "OPENROUTER_VISION_MODEL",
        "default_model": "google/gemini-2.0-flash-001",
    },
}


class AnalyzeRequest(BaseModel):
    image: str | None = Field(default=None, max_length=3_800_000)
    description: str | None = Field(default=None, max_length=5000)
    provider: str | None = None
    timestamp: str | None = None
    prompt: str | None = Field(default=None, max_length=6000)
    watch_tags: list[str] = Field(default_factory=list, max_length=30)
    events: list[dict[str, Any]] = Field(default_factory=list, max_length=20)
    telemetry: dict[str, Any] = Field(default_factory=dict)


class DetectRequest(BaseModel):
    image: str = Field(max_length=3_800_000)
    confidence: float = Field(default=0.30, ge=0.05, le=0.95)
    session_id: str = Field(default="default", max_length=120)
    video_time: float = Field(default=0, ge=0)
    timestamp: str | None = None
    watch_tags: list[str] = Field(default_factory=list, max_length=30)


class SummarizeRequest(BaseModel):
    source: str | None = Field(default=None, max_length=200)
    prompt: str | None = Field(default=None, max_length=4000)
    logs: list[dict[str, Any]] = Field(default_factory=list, max_length=200)
    provider: str | None = None


def detect_objects(image_data: str, confidence: float) -> list[dict[str, Any]]:
    global detector
    import cv2

    if detector is None:
        with detector_lock:
            if detector is None:
                from ultralytics import YOLO

                detector = YOLO(resolve_model_path())
    try:
        encoded = image_data.split(",", 1)[1]
        image = cv2.imdecode(np.frombuffer(base64.b64decode(encoded), dtype=np.uint8), cv2.IMREAD_COLOR)
    except (ValueError, IndexError) as exc:
        raise HTTPException(400, "Invalid base64 image data.") from exc
    if image is None:
        raise HTTPException(400, "Could not decode the frame image.")
    with predict_lock:
        results = detector.predict(image, imgsz=640, conf=confidence, verbose=False)
    output = []
    boxes = results[0].boxes if results else None
    if boxes is not None:
        for box in boxes:
            class_id = int(box.cls[0].item())
            label = str(results[0].names[class_id])
            x1, y1, x2, y2 = [round(float(value), 1) for value in box.xyxy[0].tolist()]
            output.append({"label": label, "confidence": round(float(box.conf[0].item()), 3), "box": [x1, y1, x2, y2]})
    return output


@app.post("/detect")
async def detect(request: DetectRequest):
    if not request.image.startswith(("data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,")):
        raise HTTPException(400, "Image must be a JPEG, PNG, or WebP data URL.")
    try:
        detections = await run_in_threadpool(detect_objects, request.image, request.confidence)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(503, f"Object detector failed: {exc}") from exc
    events = update_tracks(request.session_id, detections, request.video_time, request.timestamp or "")
    tags = normalize_tags(request.watch_tags)
    matched_events: list[dict[str, Any]] = []
    matched_tags_set: set[str] = set()
    for event in events:
        if not tags:
            event["matched_tags"] = []
            matched_events.append(event)
        else:
            hits = match_label_against_tags(str(event.get("object") or ""), tags)
            event["matched_tags"] = hits
            if hits:
                matched_events.append(event)
                matched_tags_set.update(hits)
    return {
        "detections": detections,
        "events": events,
        "matched_events": matched_events,
        "matched_tags": sorted(matched_tags_set),
        "forward_to_vision": bool(matched_events),
        "count": len(detections),
        "model": os.getenv("YOLO_MODEL", "yolo26n.pt"),
    }


track_sessions: dict[str, dict[str, Any]] = {}
track_lock = threading.Lock()


def box_iou(a: list[float], b: list[float]) -> float:
    x1, y1 = max(a[0], b[0]), max(a[1], b[1])
    x2, y2 = min(a[2], b[2]), min(a[3], b[3])
    intersection = max(0, x2 - x1) * max(0, y2 - y1)
    area_a = max(0, a[2] - a[0]) * max(0, a[3] - a[1])
    area_b = max(0, b[2] - b[0]) * max(0, b[3] - b[1])
    return intersection / max(area_a + area_b - intersection, 1e-6)


def update_tracks(session_id: str, detections: list[dict[str, Any]], video_time: float, timestamp: str) -> list[dict[str, Any]]:
    """Greedy same-class IoU tracking; emits one object-entered-view event per new track."""
    with track_lock:
        state = track_sessions.setdefault(session_id, {"next_id": 1, "tracks": {}, "last_video_time": video_time})
        if video_time + 1 < state["last_video_time"]:
            state["tracks"].clear()  # looping footage starts a fresh track cycle
        state["last_video_time"] = video_time
        tracks = state["tracks"]
        used: set[int] = set()
        events: list[dict[str, Any]] = []
        for detection in detections:
            best_id, best_iou = None, 0.0
            for track_id, track in tracks.items():
                if track_id in used or track["label"] != detection["label"]:
                    continue
                overlap = box_iou(track["box"], detection["box"])
                if overlap > best_iou:
                    best_id, best_iou = track_id, overlap
            if best_id is not None and best_iou >= 0.12:
                track = tracks[best_id]
                track.update({"box": detection["box"], "last_time": video_time, "last_timestamp": timestamp, "misses": 0, "confidence": detection["confidence"]})
                track["samples"] = min(track["samples"] + 1, 10000)
                track["observed_timestamps"].append(timestamp)
                track["observed_timestamps"] = track["observed_timestamps"][-8:]
                detection.update({"track_id": best_id, "duration_seconds": round(video_time - track["first_time"], 1), "samples": track["samples"]})
                used.add(best_id)
                duration = video_time - track["first_time"]
                if track["label"] == "person" and duration >= 10 and not track["dwell_emitted"]:
                    track["dwell_emitted"] = True
                    events.append({"event_type": "person_dwell", "track_id": best_id, "object": "person", "video_time": round(video_time, 1), "timestamp": timestamp, "duration_seconds": round(duration, 1), "confidence": detection["confidence"], "observed_timestamps": track["observed_timestamps"]})
            else:
                track_id = state["next_id"]
                state["next_id"] += 1
                tracks[track_id] = {"label": detection["label"], "box": detection["box"], "first_time": video_time, "last_time": video_time, "first_timestamp": timestamp, "last_timestamp": timestamp, "samples": 1, "misses": 0, "confidence": detection["confidence"], "observed_timestamps": [timestamp], "dwell_emitted": False}
                detection.update({"track_id": track_id, "duration_seconds": 0, "samples": 1})
                used.add(track_id)
                events.append({"event_type": "object_entered_view", "track_id": track_id, "object": detection["label"], "video_time": round(video_time, 1), "timestamp": timestamp, "duration_seconds": 0, "confidence": detection["confidence"], "box": detection["box"]})
        for track_id in list(tracks):
            if track_id not in used:
                tracks[track_id]["misses"] += 1
                if tracks[track_id]["misses"] > 5:
                    track = tracks[track_id]
                    events.append({"event_type": "object_left_view", "track_id": track_id, "object": track["label"], "video_time": round(track["last_time"], 1), "timestamp": track["last_timestamp"], "duration_seconds": round(track["last_time"] - track["first_time"], 1), "confidence": track["confidence"], "observed_timestamps": track["observed_timestamps"]})
                    del tracks[track_id]
        return events


@app.get("/health")
async def health():
    return {
        "ok": True,
        "providers": {
            name: bool(os.getenv(config["key_env"]))
            for name, config in PROVIDERS.items()
        },
    }


@app.get("/prompts")
async def get_prompts():
    with prompts_lock:
        return read_prompts_file()


@app.put("/prompts")
async def update_prompts(request: PromptsUpdateRequest):
    with prompts_lock:
        data = read_prompts_file()
        if request.default_prompt is not None:
            cleaned_default = request.default_prompt.strip()
            if cleaned_default:
                data["default_prompt"] = cleaned_default
        if request.default_tags is not None:
            data["default_tags"] = normalize_tags(request.default_tags)
        if request.filename is not None:
            fname = Path(request.filename).name.strip()
            if not fname:
                raise HTTPException(400, "Invalid video filename.")
            existing = data["videos"].get(fname)
            if isinstance(existing, dict):
                entry = {"prompt": str(existing.get("prompt") or ""), "tags": list(existing.get("tags") or [])}
            elif isinstance(existing, str):
                entry = {"prompt": existing, "tags": list(data["default_tags"])}
            else:
                entry = {"prompt": "", "tags": list(data["default_tags"])}
            if request.prompt is not None:
                entry["prompt"] = request.prompt.strip()
            if request.tags is not None:
                entry["tags"] = normalize_tags(request.tags)
            data["videos"][fname] = entry
        write_prompts_file(data)
        return data


@app.post("/analyze")
async def analyze(request: AnalyzeRequest):
    provider = request.provider or os.getenv("VISION_PROVIDER", "groq")
    config = PROVIDERS.get(provider)
    if not config:
        raise HTTPException(400, "Provider must be groq or openrouter.")
    api_key = os.getenv(config["key_env"])
    if not api_key:
        raise HTTPException(503, f"Set {config['key_env']} in the FastAPI server environment.")
    if not request.image and not request.description:
        raise HTTPException(400, "Provide an image or a text frame description.")
    if request.image and not request.image.startswith(("data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,")):
        raise HTTPException(400, "Image must be a JPEG, PNG, or WebP data URL.")

    model = os.getenv(config["model_env"], config["default_model"])
    tags = normalize_tags(request.watch_tags)
    system_prompt = request.prompt or "Monitor the video feed. Describe visible objects and activity, and alert only when the operator's instructions are clearly matched."
    system_prompt += (
        "\n\nYou are an autonomous surveillance event investigator. Inspect all visible objects, colors, actions, and text carefully—never guess details that are not clearly visible. "
        "Use the provided tools to act on the operator's instructions:\n"
        "- Call log_security_event for observations or events matching the operator's instructions.\n"
        "- Call log_vehicle_entry only when a vehicle is clearly present and relevant (report a plate only if clearly readable; otherwise use \"unreadable\").\n"
        "- Call raise_security_alert ONLY when what is visibly shown in the frame (and/or the provided event metadata) clearly satisfies an alert rule in the operator's instructions. Works for any scene, object, color, action, count, or condition specified by the operator. Do NOT raise an alert when the rule is not satisfied or when evidence is unclear.\n"
        "After any tool calls (or instead of them), return a JSON object with keys: summary, objects (array of {label,color,count,location,confidence,plate}), and activity. Timestamp and telemetry are context, not visual evidence."
    )
    context = f"Frame timestamp: {request.timestamp or 'unknown'}; telemetry: {json.dumps(request.telemetry)}. "
    if tags:
        context += f"Operator watch tags that triggered this check: {json.dumps(tags)}. "
    if request.events:
        compact_events = [{k: event.get(k) for k in ("event_type", "track_id", "object", "video_time", "duration_seconds", "confidence", "matched_tags", "observed_timestamps")} for event in request.events]
        context += f"Generated event metadata: {json.dumps(compact_events, separators=(',', ':'))}. Investigate these event(s) and avoid re-reporting unchanged background objects. "
    context += f"Frame description: {request.description}" if request.description else "Analyze the attached video frame."
    content: list[dict[str, Any]] = [{"type": "text", "text": context}]
    if request.image:
        content.append({"type": "image_url", "image_url": {"url": request.image, "detail": "high"}})
    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    if provider == "openrouter":
        headers.update({"HTTP-Referer": os.getenv("APP_ORIGIN", "http://localhost:3000"), "X-Title": "Sentinel Drone Analyst"})
    try:
        async with httpx.AsyncClient(timeout=60) as client:
            response = await client.post(
                config["url"],
                headers=headers,
                json={
                    "model": model,
                    "temperature": 0.1,
                    "max_tokens": 1800,
                    "tools": [
                        {"type": "function", "function": {"name": "log_security_event", "description": "Record any visible security-relevant event that matches the operator's saved instructions, regardless of object category.", "parameters": {"type": "object", "properties": {"event_type": {"type": "string"}, "details": {"type": "string"}, "location": {"type": "string"}, "time": {"type": "string"}}, "required": ["event_type", "details", "location"]}}},
                        {"type": "function", "function": {"name": "log_vehicle_entry", "description": "Record a visible vehicle when relevant to the operator's instructions. Use unreadable rather than guessing a plate.", "parameters": {"type": "object", "properties": {"vehicle_type": {"type": "string"}, "vehicle_color": {"type": "string"}, "plate_number": {"type": "string"}, "location": {"type": "string"}, "confidence": {"type": "number"}}, "required": ["vehicle_type", "vehicle_color", "plate_number"]}}},
                        {"type": "function", "function": {"name": "raise_security_alert", "description": "Raise an operator alert when the attached frame and event metadata clearly satisfy an alert rule in the operator's instructions.", "parameters": {"type": "object", "properties": {"message": {"type": "string", "description": "Concise alert text including key visible facts and time."}, "reason": {"type": "string", "description": "Which operator rule or concern triggered this alert."}, "severity": {"type": "string", "enum": ["low", "medium", "high"]}, "evidence": {"type": "string", "description": "Exact visual details confirming the rule (object, color, action, or readable text)."}, "track_id": {"type": "integer"}}, "required": ["message", "reason", "severity", "evidence"]}}},
                    ],
                    "tool_choice": "auto",
                    "messages": [{"role": "system", "content": system_prompt}, {"role": "user", "content": content}],
                },
            )
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"Could not reach {provider}: {exc}") from exc
    if response.is_error:
        try:
            err_body = response.json().get("error")
            if isinstance(err_body, dict):
                message = err_body.get("message") or "Vision provider request failed."
            elif isinstance(err_body, str) and err_body.strip():
                message = err_body.strip()
            else:
                message = f"Vision provider returned HTTP {response.status_code}."
        except (ValueError, AttributeError):
            message = f"Vision provider returned HTTP {response.status_code}."
        code = 429 if response.status_code == 429 else 502
        retry_headers = {"Retry-After": response.headers.get("Retry-After", "30")} if code == 429 else None
        raise HTTPException(code, message, headers=retry_headers)
    try:
        message = response.json()["choices"][0]["message"]
        raw = message.get("content") or ""
        result = parse_model_json(raw) if raw else {}
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise HTTPException(502, "Vision model returned invalid JSON.") from exc
    if not isinstance(result.get("objects"), list):
        result["objects"] = []
    else:
        result["objects"] = [o for o in result["objects"] if isinstance(o, dict)]
    tool_actions = []
    for call in (message.get("tool_calls") or []):
        fn = call.get("function") or {} if isinstance(call, dict) else {}
        name = fn.get("name")
        raw_args = fn.get("arguments", "{}")
        if isinstance(raw_args, dict):
            arguments = dict(raw_args)
        else:
            try:
                arguments = json.loads(raw_args or "{}")
            except (ValueError, TypeError):
                continue
        if not isinstance(arguments, dict):
            continue
        if name == "log_vehicle_entry":
            plate = str(arguments.get("plate_number") or "").strip() or "unreadable"
            color = str(arguments.get("vehicle_color") or "").strip() or "Unknown color"
            vtype = str(arguments.get("vehicle_type") or "").strip() or "vehicle"
            loc = str(arguments.get("location") or request.telemetry.get("location") or request.telemetry.get("source") or "camera view").strip()
            arguments.update({"plate_number": plate, "vehicle_color": color, "vehicle_type": vtype, "location": loc})
            tool_actions.append({"name": name, **arguments, "message": f"{color} {vtype} observed ({loc}) · plate {plate}"})
        elif name == "log_security_event":
            details = str(arguments.get("details") or "").strip() or "Security event logged."
            tool_actions.append({"name": name, **arguments, "message": details})
        elif name == "raise_security_alert":
            severity = str(arguments.get("severity") or "medium").strip().lower()
            if severity not in ("low", "medium", "high"):
                severity = "medium"
            msg = str(arguments.get("message") or "").strip() or "Security alert raised by monitoring prompt."
            reason = str(arguments.get("reason") or "Matched operator monitoring instructions.").strip()
            evidence = str(arguments.get("evidence") or "").strip()
            tool_actions.append({
                "name": name,
                "message": msg,
                "reason": reason,
                "severity": severity,
                "evidence": evidence,
                "track_id": arguments.get("track_id"),
            })
    if not result.get("summary"):
        if tool_actions:
            result["summary"] = "; ".join(a.get("message", "") for a in tool_actions if a.get("message"))
        else:
            result["summary"] = "Frame analyzed."
    result.setdefault("activity", result["summary"])
    return {**result, "tool_actions": tool_actions, "watch_tags": tags, "provider": provider, "model": model, "timestamp": request.timestamp}


@app.post("/summarize")
async def summarize(request: SummarizeRequest):
    provider = request.provider or os.getenv("VISION_PROVIDER", "groq")
    config = PROVIDERS.get(provider)
    if not config:
        raise HTTPException(400, "Provider must be groq or openrouter.")
    api_key = os.getenv(config["key_env"])
    if not api_key:
        raise HTTPException(503, f"Set {config['key_env']} in the FastAPI server environment.")
    if not request.logs:
        raise HTTPException(400, "Provide at least one footage log entry to summarize.")

    model = os.getenv(config["model_env"], config["default_model"])
    compact_logs = []
    for entry in request.logs[:150]:
        if not isinstance(entry, dict):
            continue
        compact_logs.append({
            "time": entry.get("time"),
            "video_time": entry.get("videoTime"),
            "type": entry.get("type"),
            "message": entry.get("message"),
            "severity": entry.get("severity"),
        })

    system_prompt = (
        "You are a concise surveillance analyst summarizing ongoing footage logs. "
        "Only use facts present in the provided logs—never invent unseen objects, colors, or events. "
        "Return JSON with keys: "
        "summary (a clear 1–2 sentence overview of everything observed across the footage), "
        "highlights (array of up to 4 short factual bullet strings), "
        "and recommendations (array of up to 2 short operator follow-up actions, or empty array if routine)."
    )
    user_text = (
        f"Footage source: {request.source or 'Camera feed'}.\n"
        f"Operator monitoring focus: {request.prompt or 'General monitoring'}.\n"
        f"Chronological logs ({len(compact_logs)} entries): {json.dumps(compact_logs, separators=(',', ':'))}"
    )

    headers = {"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"}
    if provider == "openrouter":
        headers.update({"HTTP-Referer": os.getenv("APP_ORIGIN", "http://localhost:3000"), "X-Title": "Sentinel Drone Analyst"})
    try:
        async with httpx.AsyncClient(timeout=45) as client:
            response = await client.post(
                config["url"],
                headers=headers,
                json={
                    "model": model,
                    "temperature": 0.1,
                    "max_tokens": 900,
                    "messages": [
                        {"role": "system", "content": system_prompt},
                        {"role": "user", "content": user_text},
                    ],
                },
            )
    except httpx.HTTPError as exc:
        raise HTTPException(502, f"Could not reach {provider}: {exc}") from exc
    if response.is_error:
        try:
            err_body = response.json().get("error")
            message = err_body.get("message") if isinstance(err_body, dict) else (err_body if isinstance(err_body, str) else f"Provider returned HTTP {response.status_code}.")
        except (ValueError, AttributeError):
            message = f"Provider returned HTTP {response.status_code}."
        code = 429 if response.status_code == 429 else 502
        retry_headers = {"Retry-After": response.headers.get("Retry-After", "30")} if code == 429 else None
        raise HTTPException(code, message, headers=retry_headers)
    try:
        raw = response.json()["choices"][0]["message"].get("content") or ""
        parsed = parse_model_json(raw) if raw else {}
    except (ValueError, KeyError, IndexError, TypeError) as exc:
        raise HTTPException(502, "Summary model returned invalid JSON.") from exc

    summary_text = str(parsed.get("summary") or "").strip() or "Summary generated from recorded footage logs."
    highlights = [str(x).strip() for x in (parsed.get("highlights") or []) if str(x).strip()][:5] if isinstance(parsed.get("highlights"), list) else []
    recommendations = [str(x).strip() for x in (parsed.get("recommendations") or []) if str(x).strip()][:3] if isinstance(parsed.get("recommendations"), list) else []
    return {
        "summary": summary_text,
        "highlights": highlights,
        "recommendations": recommendations,
        "log_count": len(compact_logs),
        "provider": provider,
        "model": model,
    }

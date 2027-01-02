# Sentinel architecture

```text
Video frame every 2 seconds → YOLO detection → IoU tracker → frame index
                                      ↓ event only
                         VLM investigation + tool calls
                                      ↓
                      event log / prompt-matched alert
```

Vite injects `VITE_VISION_API_URL` at build time. FastAPI keeps the provider key server-side. The browser posts every sampled frame to `/detect`; YOLO26n returns supported object labels, boxes, and confidence scores. An IoU tracker maintains IDs within a browser session and emits events for new tracks, person dwell after 10 seconds, and tracks leaving view. Routine detections are indexed without an LLM request.

Only event frames plus compact metadata go to `/analyze`. The vision model receives the saved operator prompt and representative image, then can call tools to log a general security event or vehicle type/color/plate. FastAPI evaluates explicit `if ... alert` prompt clauses against those extracted facts and raises alerts deterministically. Event and frame summaries are retained in browser localStorage.

The tracker is in-memory per FastAPI process; multi-worker deployments need shared tracker state. YOLO only recognizes its trained classes, and plate text must not be guessed. The simple prompt-condition parser supports explicit `if/when … alert` clauses; complex natural-language policies need a reviewable structured rule builder. For production, add persistent storage, shared tracking state, authentication, retention controls, and reviewed notification delivery.

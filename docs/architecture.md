# Architecture

```text
Webcam / uploaded image / simulated frame description
          + timestamp, GPS, altitude, heading
                         |
                         v
             Browser camera capture UI
                         |
              POST /api/analyze (Vercel)
             key held in server environment
                         |
             Groq or OpenRouter vision model
                         |
  structured JSON: caption, objects, activity, risk, alert
                         |
       browser frame/event index + dashboard views
```

The browser captures a frame on demand. The Vercel function validates the request, appends telemetry and time as context, and calls an OpenAI-compatible vision chat completion API. The model is asked for JSON with per-object labels and confidence, a concise caption, and an alert decision. The browser keeps an indexed record with the returned objects and sends the event to an open dashboard tab via same-origin storage events. The dashboard filters records by object, location, description, and timestamp.

For a production deployment, replace browser-only storage with a durable event store (Postgres or a time-series/document store), use a queue for frame inference, deduplicate detections across adjacent frames with tracking IDs, store media in object storage, and deliver alerts through a server-side notification service. Add authentication, retention controls, rate limits, and human review for consequential alerts. This prototype performs on-demand frame analysis rather than continuous video inference.

## AI sanity check

The design keeps provider credentials server-side and sends only sampled frames, which reduces key exposure and inference volume. It does not claim identity recognition, and it carries frame time and telemetry separately from visual evidence. A single-frame model cannot establish that someone is loitering; a real loitering rule must correlate person detections at the same zone over a time window. The current demo alert prompt is therefore illustrative and should be treated as a review suggestion, not a verified alarm.

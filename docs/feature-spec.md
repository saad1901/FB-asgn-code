# Sentinel feature spec

## User value

Sentinel gives a property owner a searchable record of activity around a monitored site and surfaces time-sensitive events for review. A patrol can be checked by object, place, or time without watching the full recording.

## Key requirements

1. Analyze timestamped video frames with telemetry context and return a concise description plus structured objects, counts, colors, locations, and confidence.
2. Index each analyzed frame and its detections so an operator can search by time, object, and zone; keep a useful event history across refreshes.
3. Apply explicit security rules to detections and timestamps, then show actionable alerts separately from routine activity.

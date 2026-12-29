# Test cases

| Case | Input | Expected result |
|---|---|---|
| Truck logged | `12:00`, Garage, “blue truck entered” | Frame index contains timestamp, garage zone, truck object, and model summary. Search for “truck” returns it. |
| Midnight gate alert | `00:01`, Main gate, person detected | Model response is shown in priority queue when `alert: true`; frame remains searchable. |
| Daytime person | `14:00`, Main gate, person visible | Do not raise the night-gate alert from time alone. |
| Empty image request | No image and no description | API returns HTTP 400 with a helpful input error. |
| Missing provider key | Valid input, configured provider key absent | API returns HTTP 503 without exposing credentials. |
| Object filter | Indexed person and vehicle events | Selecting person shows person frames and excludes vehicle-only records. |

The live provider output can vary. For repeatable checks, mock the provider HTTP response and assert the API forwarding and dashboard rule behavior separately; do not treat an LLM response as a deterministic unit-test oracle.

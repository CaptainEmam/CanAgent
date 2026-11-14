"""Service endpoints and payload template.

Contract:
- ENDPOINTS["orders"] must be "https://api.example.com/v2/orders" (v2).
  ENDPOINTS["users"] must STAY on v1.
- PAYLOAD_TEMPLATE is a JSON STRING. After json.loads it must yield:
  {"user_id": 7, "action": "resync", "note": "line1\nline2"}
  i.e. action == "resync", and note == "line1" + real newline + "line2".
"""
import json

ENDPOINTS = {
    "users": "https://api.example.com/v1/users",
    "orders": "https://api.example.com/v1/orders",
}

PAYLOAD_TEMPLATE = "{\"user_id\": 7, \"action\": \"sync\", \"note\": \"line1\\nline2\"}"


def render_payload():
    return json.loads(PAYLOAD_TEMPLATE)

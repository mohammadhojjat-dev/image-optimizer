"""Conformance adapter for service/clients/python/client.py. Protocol: see ../README.md."""
import base64
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / "clients" / "python"))

import client  # noqa: E402


ITEM_FIELDS = (
    "requestedWidth",
    "width",
    "height",
    "format",
    "actualSsim",
    "targetSsim",
    "thresholdMet",
    "sizeTargetMet",
)


def to_result_item(item):
    return {**{field: item.get(field) for field in ITEM_FIELDS}, "dataHex": item["data"].hex()}


def main():
    request = json.load(sys.stdin.buffer)
    image = base64.b64decode(request["imageBase64"])
    options = request["options"]
    connection = {"origin": request["origin"], "timeout_s": request["timeoutMs"] / 1000}
    try:
        if request["operation"] == "variants":
            items = client.variants(image, request["widths"], options, **connection)
        else:
            items = [client.optimize(image, options, **connection)]
    except Exception as exc:
        result = {"outcome": "rejected", "message": f"{type(exc).__name__}: {exc}"}
    else:
        result = {"outcome": "accepted", "items": [to_result_item(item) for item in items]}
    json.dump(result, sys.stdout)


main()

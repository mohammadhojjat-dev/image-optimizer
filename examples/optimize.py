#!/usr/bin/env python3
import json
import os
import subprocess
import sys


def main() -> int:
    if len(sys.argv) != 3:
        sys.stderr.write(f"Usage: {sys.argv[0]} <input_path> <output_path>\n")
        return 2

    input_path = sys.argv[1]
    output_path = sys.argv[2]
    binary = os.environ.get("IMAGE_OPTIMIZER_CLI") or "image-optimizer-ssim"
    cmd = [binary, input_path, "--output", output_path, "--width", "800", "--json"]

    try:
        proc = subprocess.run(cmd, capture_output=True, text=True)
    except OSError as exc:
        sys.stderr.write(f"Failed to execute {binary}: {exc}\n")
        return 1

    if proc.stderr:
        sys.stderr.write(proc.stderr)
    if proc.stdout:
        sys.stdout.write(proc.stdout)

    if proc.returncode != 0:
        return proc.returncode

    try:
        data = json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        sys.stderr.write(f"Invalid JSON output from {binary}: {exc}\n")
        return 1

    if not isinstance(data, dict) or data.get("schemaVersion") != 1:
        sys.stderr.write("Unexpected or missing schemaVersion (expected 1)\n")
        return 1

    if data.get("ok") is not True:
        sys.stderr.write("Optimization failed (ok=false)\n")
        return 1

    if data.get("thresholdMet") is not True:
        sys.stderr.write("Best-effort miss: SSIM threshold was not met (thresholdMet=false)\n")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())

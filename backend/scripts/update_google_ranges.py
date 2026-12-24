"""Refresh the bundled Google public IP prefixes from Google's published JSON feed.

Run from ``backend`` with ``python -m scripts.update_google_ranges``. The checked-in file is
used at runtime, so this command is intended for maintenance/release work, not router polling.
"""
import ipaddress
import json
import os
import tempfile
from pathlib import Path
from urllib.request import Request, urlopen

SOURCE_URL = "https://www.gstatic.com/ipranges/goog.json"
DESTINATION = Path(__file__).resolve().parents[1] / "app/services/apps/data/google_ranges.json"


def fetch_google_ranges() -> dict:
    request = Request(SOURCE_URL, headers={"User-Agent": "ISPSetup range catalog updater"})
    with urlopen(request, timeout=20) as response:
        data = json.load(response)

    if not isinstance(data, dict) or not isinstance(data.get("prefixes"), list):
        raise ValueError("Google IP range feed has no prefixes list")

    prefixes = data["prefixes"]
    if len(prefixes) < 100:
        raise ValueError(f"Google IP range feed looks incomplete ({len(prefixes)} prefixes)")
    for entry in prefixes:
        if not isinstance(entry, dict):
            raise ValueError("Google IP range feed contains an invalid prefix entry")
        values = [entry[key] for key in ("ipv4Prefix", "ipv6Prefix") if key in entry]
        if not values:
            raise ValueError("Google IP range feed contains an entry without a prefix")
        for value in values:
            ipaddress.ip_network(value, strict=True)
    return data


def main() -> None:
    data = fetch_google_ranges()
    DESTINATION.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary_path = tempfile.mkstemp(dir=DESTINATION.parent, prefix="google_ranges.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as temporary_file:
            json.dump(data, temporary_file, indent=2)
            temporary_file.write("\n")
        os.replace(temporary_path, DESTINATION)
    finally:
        if os.path.exists(temporary_path):
            os.unlink(temporary_path)
    print(f"Updated {DESTINATION} with {len(data['prefixes'])} prefixes (syncToken {data.get('syncToken', 'n/a')}).")


if __name__ == "__main__":
    main()

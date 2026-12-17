#!/usr/bin/env python3
"""Offline checks for the v1.7.15 contracts, safety holds, and release hashes.

Run from either Skills repository: python3 tests/verify-v1.7.15.py
Add --spec-dir /path/to/openapi-spec to verify the pinned source YAML bytes.
These checks do not exercise an AI agent or a deployed API.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess


def verify(root, spec_dir=None):
    snapshot = json.loads((root / "tests/fixtures/contracts-v1.7.15.json").read_text())
    manifest_bytes = (root / "tests/fixtures/manifest-v1.7.15.json").read_bytes()
    manifest = json.loads(manifest_bytes)
    version = (root / "VERSION").read_text().strip()
    assert version == snapshot["version"] == manifest["version"] == "1.7.15"
    assert snapshot["target_environment_verified"] is False
    assert set(snapshot["blocked_writes"]) == {
        "/v5/crypto-loan-common/adjust-ltv",
        "/v5/crypto-loan-fixed/repay-collateral",
    }
    if (root / ".spec-commit").exists():
        assert (root / ".spec-commit").read_text().strip() == snapshot["spec_commit"]
    if (root / "bybit/manifest").exists():
        assert (root / "bybit/manifest").read_bytes() == manifest_bytes

    module = (root / "modules/advanced.md").read_text()
    skill = (root / "SKILL.md").read_text()
    rows = [line for line in module.splitlines() if line.startswith("|")]
    checks = 3
    for endpoint in snapshot["endpoints"]:
        matched = [line for line in rows if f'`{endpoint["path"]}`' in line]
        assert len(matched) == 1, endpoint["path"]
        cells = [cell.strip() for cell in matched[0].strip("|").split("|")]
        assert cells[2] == endpoint["method"]
        params = lambda text: set() if text == "—" else set(map(str.strip, text.split(",")))
        if endpoint["required_alternatives"]:
            assert cells[3] == "mode OR positionId (see notes)"
            assert cells[4] == "alias"
        else:
            assert params(cells[3]) == set(endpoint["required"]), endpoint["path"]
            assert params(cells[4]) == set(endpoint["optional"]), endpoint["path"]
        if spec_dir:
            raw = subprocess.check_output(
                ["git", "show", snapshot["spec_commit"] + ":" + endpoint["source"]],
                cwd=spec_dir,
            )
            assert hashlib.sha256(raw).hexdigest() == endpoint["source_sha256"]
        checks += 1
    assert len(snapshot["endpoints"]) == 22

    # These are intentionally incompatible profiles, not runtime selectors.
    profiles = snapshot["conflicting_profiles"]
    assert profiles["spec"]["direction"] == {"type": "integer", "add": 1, "remove": 2}
    assert profiles["public"]["direction"] == {"type": "string", "add": "0", "remove": "1"}
    assert profiles["spec"]["fixed_repay_amount_unit"] == "collateralCoin"
    assert profiles["public"]["fixed_repay_amount_unit"] == "loanCurrency"
    assert profiles["spec"]["flexible_status"] == {"field": "status", "success": 2, "processing": 1, "failed": 3}
    assert profiles["public"]["flexible_status"] == {"field": "repayStatus", "success": 1, "processing": 2, "failed": 3}
    checks += 6

    heading = "### Crypto Loan — Contract Compatibility Safety Hold"
    assert heading in module, "Missing safety hold for conflicting funds contracts"
    hold = module.split(heading, 1)[1].split("\n### ", 1)[0]
    for route in snapshot["blocked_writes"]:
        assert f'`POST {route}`' in hold, route
        assert route in skill, "Main entry must preserve the hold: " + route
        checks += 1
    assert "disabled in this Skill in every environment" in hold
    assert "even after human `CONFIRM`" in hold
    assert "Do not switch profiles based on a parameter error" in hold
    assert "A typed `CONFIRM` does not establish contract compatibility" in skill
    assert "Never infer completion from `status` or `repayStatus` alone" in hold
    assert "Do not automatically resend a repayment" in hold
    assert "Flexible repayment history retains its own `status` convention" not in module
    checks += 7

    cases = (root / "tests/security-contract-cases.md").read_text()
    for case in ["SEC-001", "SEC-002", "SEC-003", "SEC-004", "SEC-005", "SEC-006"]:
        assert case in cases
    checks += 6
    assert len(manifest["files"]) == 16
    assert set((root / "MANIFEST").read_text().splitlines()) == set(manifest["files"])
    for path, expected in manifest["files"].items():
        assert "sha256:" + hashlib.sha256((root / path).read_bytes()).hexdigest() == expected, path
        checks += 1
    pin = re.search(r"^oauth.js.sha256 = ([a-f0-9]{64})$", (root / "modules/oauth.md").read_text(), re.M)
    assert pin and pin.group(1) == hashlib.sha256((root / "modules/oauth.js").read_bytes()).hexdigest()
    checks += 1
    print(f"PASS: {checks} offline checks; 22 contract rows, 3 documented conflicts, safety holds, 16/16 hashes, OAuth pin")
    print("Target-environment compatibility and agent execution are NOT verified by this command.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--spec-dir", type=Path)
    options = parser.parse_args()
    verify(Path(__file__).resolve().parent.parent, options.spec_dir)

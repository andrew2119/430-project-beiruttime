"""Prepare a synthetic applicant via live Identity APIs; never grant authority.

Requires caller-chosen BT_DEMO_BUYER_EMAIL/PASSWORD. The resulting case still
requires an actual separately authorized L02 reviewer. No access token is printed.

With BT_DEMO_PEOPLE_PASSWORD set, the separate sample private seller and
applicant registered by the Identity demo fixture each get their own case the
same way; connected_demo.py approves only the private seller's.
"""

import json
import http.cookiejar
import os
import urllib.request
from urllib.parse import urlsplit
from uuid import uuid4

# The two sample people who apply; the Identity demo fixture registers them.
APPLICANTS = {
    "private_seller": "people-private-seller@example.test",
    "applicant": "people-applicant@example.test",
}


def main():
    email = os.environ["BT_DEMO_BUYER_EMAIL"]
    if not email.endswith(".test"):
        raise SystemExit("Use only a synthetic .test account")
    origin = os.getenv("BT_CONNECTED_ORIGIN", "http://localhost:3077")
    base = os.getenv("IDENTITY_URL", "http://127.0.0.1:8101")
    url = urlsplit(base)
    if (
        url.scheme != "http"
        or url.hostname not in ("127.0.0.1", "localhost")
        or url.username
        or url.password
        or url.path not in ("", "/")
        or url.query
        or url.fragment
    ):
        raise SystemExit("This check is restricted to the local demo")
    base = base.rstrip("/")

    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def call(method, path, body=None, token=None):
        request = urllib.request.Request(
            base + path,
            data=json.dumps(body).encode() if body is not None else None,
            method=method,
            headers={
                "Origin": origin,
                "Content-Type": "application/json",
                "Idempotency-Key": str(uuid4()),
                **({"Authorization": "Bearer " + token} if token else {}),
            },
        )
        with opener.open(request, timeout=10) as response:
            return json.load(response)

    def prepare(address, password, name, payout):
        session = call(
            "POST",
            "/v1/accounts/login",
            {
                "email": address,
                "password": password,
            },
        )
        token = session["access_token"]
        try:
            result = call("GET", "/v1/private-seller/applications/me", token=token)
            if result["application"] is None:
                result = call(
                    "POST",
                    "/v1/private-seller/applications",
                    {
                        "identity_name": name,
                        "contact": address,
                        "payout_reference": payout,
                        "identity_evidence": "DEMO: synthetic identity; no real personal document",
                        "possession_evidence": "DEMO: synthetic possession; no physical inspection claim",
                        "expected_revision": 0,
                    },
                    token,
                )
            case = result["application"]
            if case["subject_id"] != session["account"]["id"]:
                raise SystemExit("Sample case ownership mismatch")
            return {
                "sample": True,
                "subject_id": case["subject_id"],
                "case_id": case["id"],
                "revision": case["revision"],
                "status": case["status"],
            }
        finally:
            call("POST", "/v1/accounts/logout", {}, token)

    print(json.dumps(prepare(email, os.environ["BT_DEMO_BUYER_PASSWORD"], "DEMO synthetic watch seller", "DEMO-L03-SYNTHETIC")))
    password = os.environ.get("BT_DEMO_PEOPLE_PASSWORD")
    if password is not None:
        if email in APPLICANTS.values():
            raise SystemExit("The combined sample account must stay separate from the sample people")
        people = {
            kind: prepare(
                address, password, "DEMO synthetic " + kind.replace("_", " "), "DEMO-L03-" + kind.upper().replace("_", "-")
            )
            for kind, address in APPLICANTS.items()
        }
        print(json.dumps({"sample": True, "people": people}))


if __name__ == "__main__":
    main()

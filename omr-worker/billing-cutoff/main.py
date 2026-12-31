"""Billing cutoff for the OMR worker's Google Cloud project: the backstop
behind the backend's monthly page cap (`OMR_MONTHLY_PAGE_LIMIT`).

A Cloud Billing budget publishes its status to a Pub/Sub topic several
times a day; this Cloud Run function (gen2, Pub/Sub trigger) reads each
message and, once `costAmount` passes `budgetAmount`, unlinks the project
from its billing account (`projects.updateBillingInfo` with an empty
`billingAccountName`). That stops every paid service in the project,
the OMR worker included, until someone re-links billing by hand.

Follows Google's "Disable billing usage with notifications" sample, with
two changes: `DRY_RUN=1` logs what it would do instead of disabling (for
testing with a fake message), and a failed disable raises, so it shows up
as a function error rather than a quiet log line. Setup steps are in
`omr-worker/README.md`.
"""

from __future__ import annotations

import base64
import json
import os
import urllib.request

import functions_framework
from cloudevents.http.event import CloudEvent
from google.cloud import billing_v1

_METADATA_PROJECT_URL = "http://metadata.google.internal/computeMetadata/v1/project/project-id"

_client: billing_v1.CloudBillingClient | None = None


def _billing_client() -> billing_v1.CloudBillingClient:
    """Created on first use, so importing this module needs no credentials."""
    global _client
    if _client is None:
        _client = billing_v1.CloudBillingClient()
    return _client


def _log(severity: str, message: str) -> None:
    """One structured line; Cloud Logging reads `severity` from it."""
    print(json.dumps({"severity": severity, "message": message}), flush=True)


def _project_id() -> str:
    """`GOOGLE_CLOUD_PROJECT` if set, else the metadata server's answer."""
    project_id = os.getenv("GOOGLE_CLOUD_PROJECT")
    if project_id:
        return project_id
    req = urllib.request.Request(_METADATA_PROJECT_URL, headers={"Metadata-Flavor": "Google"})
    with urllib.request.urlopen(req, timeout=5) as resp:
        return resp.read().decode()


def _dry_run() -> bool:
    return os.getenv("DRY_RUN", "").strip().lower() not in ("", "0", "false", "no")


def _billing_enabled(client: billing_v1.CloudBillingClient, project_name: str) -> bool:
    """Assume enabled when it can't be read (like Google's sample): a
    needless disable call is harmless, a skipped one is not."""
    try:
        return client.get_project_billing_info(name=project_name).billing_enabled
    except Exception as exc:  # noqa: BLE001
        _log("WARNING", f"could not read billing info for {project_name} ({exc}); assuming enabled")
        return True


def handle_budget_message(
    message: dict,
    project_id: str,
    client: billing_v1.CloudBillingClient,
    dry_run: bool,
) -> str:
    """Act on one decoded budget notification. Returns what it did, one
    of `within budget`, `already disabled`, `dry run`, `disabled`."""
    cost = float(message.get("costAmount", 0))
    budget = float(message.get("budgetAmount", 0))
    _log("INFO", f"cost {cost} against budget {budget} ({message.get('currencyCode', '?')})")
    if budget <= 0 or cost <= budget:
        return "within budget"

    project_name = f"projects/{project_id}"
    if not _billing_enabled(client, project_name):
        _log("INFO", f"billing already disabled on {project_name}")
        return "already disabled"

    if dry_run:
        _log("CRITICAL", f"DRY_RUN: would disable billing on {project_name}")
        return "dry run"

    response = client.update_project_billing_info(
        name=project_name,
        project_billing_info=billing_v1.ProjectBillingInfo(billing_account_name=""),
    )
    _log("CRITICAL", f"billing disabled on {project_name}: {response}")
    return "disabled"


@functions_framework.cloud_event
def stop_billing(cloud_event: CloudEvent) -> None:
    """Entry point for the Pub/Sub trigger."""
    data = base64.b64decode(cloud_event.data["message"]["data"]).decode("utf-8")
    handle_budget_message(json.loads(data), _project_id(), _billing_client(), _dry_run())

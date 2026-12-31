"""The billing cutoff with the Cloud Billing API mocked: nothing here
talks to Google."""

from __future__ import annotations

import base64
import json
from unittest import mock

import pytest
from cloudevents.http import CloudEvent
from google.cloud import billing_v1

import main

PROJECT = "divisi-omr-test"


def _message(cost: float, budget: float = 5.0) -> dict:
    return {
        "budgetDisplayName": "omr-worker",
        "costAmount": cost,
        "costIntervalStart": "2026-12-01T08:00:00Z",
        "budgetAmount": budget,
        "budgetAmountType": "SPECIFIED_AMOUNT",
        "currencyCode": "USD",
    }


def _client(billing_enabled: bool = True) -> mock.Mock:
    client = mock.Mock(spec=billing_v1.CloudBillingClient)
    client.get_project_billing_info.return_value = billing_v1.ProjectBillingInfo(billing_enabled=billing_enabled)
    return client


def test_within_budget_leaves_billing_alone():
    client = _client()
    assert main.handle_budget_message(_message(4.99), PROJECT, client, dry_run=False) == "within budget"
    assert main.handle_budget_message(_message(5.0), PROJECT, client, dry_run=False) == "within budget"
    client.update_project_billing_info.assert_not_called()


def test_over_budget_unlinks_the_billing_account():
    client = _client()
    assert main.handle_budget_message(_message(5.01), PROJECT, client, dry_run=False) == "disabled"
    client.update_project_billing_info.assert_called_once_with(
        name=f"projects/{PROJECT}",
        project_billing_info=billing_v1.ProjectBillingInfo(billing_account_name=""),
    )


def test_dry_run_only_logs(capsys):
    client = _client()
    assert main.handle_budget_message(_message(9.0), PROJECT, client, dry_run=True) == "dry run"
    client.update_project_billing_info.assert_not_called()
    assert "DRY_RUN: would disable billing" in capsys.readouterr().out


def test_already_disabled_is_left_alone():
    client = _client(billing_enabled=False)
    assert main.handle_budget_message(_message(9.0), PROJECT, client, dry_run=False) == "already disabled"
    client.update_project_billing_info.assert_not_called()


def test_unreadable_billing_info_still_disables():
    client = _client()
    client.get_project_billing_info.side_effect = RuntimeError("permission denied")
    assert main.handle_budget_message(_message(9.0), PROJECT, client, dry_run=False) == "disabled"
    client.update_project_billing_info.assert_called_once()


def test_a_failed_disable_raises():
    client = _client()
    client.update_project_billing_info.side_effect = RuntimeError("PermissionDenied")
    with pytest.raises(RuntimeError):
        main.handle_budget_message(_message(9.0), PROJECT, client, dry_run=False)


@pytest.mark.parametrize(("value", "expected"), [("", False), ("0", False), ("false", False), ("1", True), ("yes", True)])
def test_dry_run_flag(monkeypatch, value, expected):
    monkeypatch.setenv("DRY_RUN", value)
    assert main._dry_run() is expected


def test_entry_point_decodes_the_pubsub_message(monkeypatch):
    client = _client()
    monkeypatch.setattr(main, "_billing_client", lambda: client)
    monkeypatch.setenv("GOOGLE_CLOUD_PROJECT", PROJECT)
    monkeypatch.delenv("DRY_RUN", raising=False)

    payload = base64.b64encode(json.dumps(_message(12.5)).encode()).decode()
    event = CloudEvent(
        {"type": "google.cloud.pubsub.topic.v1.messagePublished", "source": "//pubsub.googleapis.com/test"},
        {"message": {"data": payload}},
    )
    main.stop_billing(event)

    client.update_project_billing_info.assert_called_once()
    assert client.update_project_billing_info.call_args.kwargs["name"] == f"projects/{PROJECT}"

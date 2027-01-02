"""Shared helper for tests that need more than a new group's starter pages."""

from app.db.models import GroupPage


def enable_pages(client, admin_headers, group_id, pages=tuple(GroupPage)):
    """Turn `pages` on (every page by default), leaving audiences alone."""
    response = client.put(
        f"/groups/{group_id}/page-settings",
        json={"pages": [{"page": GroupPage(page).value, "enabled": True} for page in pages]},
        headers=admin_headers,
    )
    assert response.status_code == 200, response.text

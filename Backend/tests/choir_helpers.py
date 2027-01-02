"""A nicknamed group with custom pages, driven through the real routes."""

import io


def login(client, email, name="Name"):
    client.post("/auth/register", json={"email": email, "name": name, "password": "hunter22"})
    login = client.post("/auth/login", json={"email": email, "password": "hunter22"})
    return {"Authorization": f"Bearer {login.json()['access_token']}"}


class Choir:
    """A nicknamed group with an admin and a member, and shorthands for its
    custom page routes, as the admin unless told otherwise."""

    def __init__(self, client, name, password="s3cret"):
        self.client, self.name = client, name
        self.admin = login(client, f"{name}-admin@example.com")
        self.member = login(client, f"{name}-member@example.com")
        group = client.post("/groups", json={"name": name, "guest_password": password}, headers=self.admin).json()
        self.id, self.code = group["id"], group["join_code"]
        self.url = f"/groups/{self.id}/custom-pages"
        client.post(f"/groups/{self.id}/members", json={"email": f"{name}-member@example.com"}, headers=self.admin)
        client.put(f"/groups/{self.id}/nickname", json={"nickname": name}, headers=self.admin)

    def page(self, title="Picnic", **fields):
        res = self.client.post(self.url, json={"title": title}, headers=self.admin)
        assert res.status_code == 201, res.text
        if fields:
            res = self.client.patch(f"{self.url}/{res.json()['id']}", json=fields, headers=self.admin)
            assert res.status_code == 200, res.text
        return res.json()

    def pages(self, headers=None):
        res = self.client.get(self.url, headers=headers or self.admin)
        assert res.status_code == 200, res.text
        return res.json()

    def add(self, page, type_, config):
        return self.client.post(
            f"{self.url}/{page['id']}/blocks", json={"type": type_, "config": config}, headers=self.admin
        )

    def block(self, page, words="Hello"):
        res = self.add(page, "text", {"text": words})
        assert res.status_code == 201, res.text
        return res.json()

    def reorder(self, page, ids):
        return self.client.put(
            f"{self.url}/{page['id']}/blocks/order", json={"block_ids": ids}, headers=self.admin
        )

    def reorder_pages(self, ids):
        return self.client.put(f"{self.url}/order", json={"page_ids": ids}, headers=self.admin)

    def piece(self, title):
        res = self.client.post(
            "/library/pieces",
            data={"title": title, "owner_type": "group", "group_id": self.id},
            files={"pdf_file": ("piece.pdf", io.BytesIO(b"%PDF-1.4 fake"), "application/pdf")},
            headers=self.admin,
        )
        assert res.status_code == 201, res.text
        return res.json()["piece"]

    def update(self, page, block, config, **extra):
        return self.client.patch(
            f"{self.url}/{page['id']}/blocks/{block['id']}", json={"config": config, **extra}, headers=self.admin
        )

    def new_member(self, name):
        headers = login(self.client, f"{name}@example.com", name)
        self.client.post(f"/groups/{self.id}/members", json={"email": f"{name}@example.com"}, headers=self.admin)
        return headers

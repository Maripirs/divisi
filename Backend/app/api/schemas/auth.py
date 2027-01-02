"""Registration, login, password reset, and OAuth-status shapes."""

from pydantic import BaseModel, field_validator

from app.core.emails import NormalizedEmail

# Shared by registration and password reset — deliberately just a length
# floor, not a composition rule (no forced digit/symbol/etc.), matching
# current guidance that length matters far more than artificial complexity
# rules people just work around with predictable substitutions.
MIN_PASSWORD_LENGTH = 8


class UserCreate(BaseModel):
    email: NormalizedEmail
    name: str
    password: str

    @field_validator("password")
    @classmethod
    def _password_min_length(cls, value: str) -> str:
        if len(value) < MIN_PASSWORD_LENGTH:
            raise ValueError(f"Password must be at least {MIN_PASSWORD_LENGTH} characters")
        return value


class UserLogin(BaseModel):
    email: NormalizedEmail
    password: str


class ForgotPasswordRequest(BaseModel):
    email: NormalizedEmail
    # Optional Frontend path to return to once the reset is done (the page
    # whose login prompt started this), threaded into the emailed link.
    # Anything but a plain same-site path is dropped rather than rejected,
    # so a bad value can never turn the reset link into an open redirect
    # or fail the request.
    redirect_to: str | None = None

    @field_validator("redirect_to")
    @classmethod
    def _same_site_path_only(cls, value: str | None) -> str | None:
        if not value or len(value) > 1000:
            return None
        if not value.startswith("/") or value.startswith("//") or "\\" in value:
            return None
        if any(ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value):
            return None
        return value


class ResetPasswordRequest(BaseModel):
    token: str
    new_password: str

    @field_validator("new_password")
    @classmethod
    def _password_min_length(cls, value: str) -> str:
        if len(value) < MIN_PASSWORD_LENGTH:
            raise ValueError(f"Password must be at least {MIN_PASSWORD_LENGTH} characters")
        return value


class OAuthProviderStatusOut(BaseModel):
    """Which sign-in providers are actually usable right now — the
    Frontend only shows a "Continue with X" button when its entry here is
    `true`, so an unconfigured provider (no real credentials yet) simply
    doesn't appear rather than offering a button that would 501."""

    google: bool
    apple: bool


class UserOut(BaseModel):
    id: str
    # Plain `str`, not `EmailStr`: an anonymous participant (B19/B21) keeps
    # its synthetic `@participants.divisi.invalid` address, which is
    # intentionally non-routable and fails email validation.
    email: str
    name: str

    model_config = {"from_attributes": True}


class MeOut(UserOut):
    """`GET /auth/me` only: the one response that carries `is_superadmin`,
    and only about the caller, so the Frontend can show its Admin link. The
    Backend never trusts it back (see `app.api.deps.require_superadmin`)."""

    is_superadmin: bool


class UserUpdate(BaseModel):
    """Full replace of the editable profile fields — just `name` for now
    (email changes aren't supported yet: they'd need their own re-
    verification story, out of scope here)."""

    name: str


class ParticipantNameUpdate(BaseModel):
    """B22: best-effort background sync of a guest's local display name
    onto their server-side anonymous participant row, if one has been
    minted yet. See `PATCH /auth/participant/name` -- never touches a real
    (non-anonymous) account, which renames through `UserUpdate` instead."""

    name: str
    local_id: str | None = None


class ChangePasswordRequest(BaseModel):
    """Password change for an already-logged-in user — distinct from
    `ResetPasswordRequest`'s token-based flow (that one's for someone who
    can't log in at all). Requires the current password rather than just
    trusting the session token alone, so a hijacked-but-not-yet-logged-out
    session can't silently lock the real owner out by changing it."""

    current_password: str
    new_password: str

    @field_validator("new_password")
    @classmethod
    def _password_min_length(cls, value: str) -> str:
        if len(value) < MIN_PASSWORD_LENGTH:
            raise ValueError(f"Password must be at least {MIN_PASSWORD_LENGTH} characters")
        return value


class Token(BaseModel):
    access_token: str
    token_type: str = "bearer"


class ParticipantClaimOut(BaseModel):
    """`POST /auth/claim-participant`: whether this device's anonymous
    participant was folded into the signed-in account, and what came with
    it. `reason` explains a no-op (`no_participant`, `same_user`,
    `not_anonymous`) so the Frontend knows the cookie is spent either way."""

    merged: bool
    reason: str | None = None
    participant_id: str | None = None
    group_ids: list[str] = []
    responsibility_signups: int = 0
    team_signups: int = 0
    block_responses: int = 0
    carpool_posts: int = 0
    carpool_seat_claims: int = 0
    carpool_rider_interests: int = 0
    annotations: int = 0

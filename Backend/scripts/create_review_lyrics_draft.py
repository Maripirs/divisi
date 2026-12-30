"""Attach a checked group lyric candidate as a reviewable production draft.

Run from Backend after apply_reviewed_lyrics.py. Existing drafts are kept;
rerunning this command with the same candidate reports the existing draft.
It never publishes a score or changes a live version.
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

from app.core.config import get_settings
from app.db.models import DraftKind, GroupMembership, GroupRole, Piece, User, VersionSource, VersionStatus
from app.db.session import SessionLocal
from app.scoreimport.manifest import draft_file_name, load_report, sha256_hex as _digest, verify_candidate
from app.services.pieces import add_version, live_version, working_draft
from app.storage.files import delete_file, load_file, save_file


def create_draft(manifest_path: Path, candidate_path: Path, *, replace_draft: bool = False) -> str:
    if not get_settings().object_storage_enabled:
        raise ValueError("Production object storage must be configured before creating a draft")
    manifest = json.loads(manifest_path.read_text())
    candidate = candidate_path.read_bytes()
    suffix = manifest.get("draft_suffix", "lyrics")
    verify_candidate(candidate, load_report(candidate_path), {**manifest, "draft_kind": "lyrics_generation"})
    draft_file_name(manifest["piece"], suffix)  # fail on a bad suffix before touching storage

    with SessionLocal() as db:
        piece = db.get(Piece, manifest["piece_id"])
        if piece is None or piece.title != manifest["piece"]:
            raise ValueError("Piece identity changed")
        live = live_version(piece, db)
        if live is None or live.id != manifest["live_version_id"]:
            raise ValueError("Live version changed after lyric review")
        if live.file_path != manifest["source_musicxml_storage_key"]:
            raise ValueError("Live MusicXML source changed")
        if _digest(load_file(live.file_path)) != manifest["source_musicxml_sha256"]:
            raise ValueError("Live MusicXML bytes changed")
        if live.pdf_file_path != manifest["source_pdf_storage_key"]:
            raise ValueError("Live PDF source changed")
        if _digest(load_file(live.pdf_file_path)) != manifest["source_pdf_sha256"]:
            raise ValueError("Live PDF bytes changed")
        actor = db.get(User, manifest["created_by"])
        if actor is None:
            raise ValueError("Draft creator is missing")
        admin = (
            db.query(GroupMembership)
            .filter(
                GroupMembership.group_id == piece.owner_id,
                GroupMembership.user_id == actor.id,
                GroupMembership.role == GroupRole.admin,
            )
            .first()
        )
        if admin is None:
            raise ValueError("Draft creator is not an admin of the owning group")
        draft = working_draft(piece.id, db)
        if draft is not None:
            if draft.file_path and _digest(load_file(draft.file_path)) == _digest(candidate):
                if not draft.has_lyrics or draft.draft_kind != DraftKind.lyrics_generation:
                    draft.has_lyrics = True
                    draft.draft_kind = DraftKind.lyrics_generation
                    db.commit()
                return draft.id
            if not replace_draft:
                raise ValueError(f"Piece has a different working draft: {draft.id}")

        stored_path = save_file(candidate, suffix=".musicxml")
        try:
            if draft is not None:
                draft.status = VersionStatus.rejected
                draft.reviewed_by = actor.id
                draft.reviewed_at = datetime.now(timezone.utc)
                db.flush()
            draft = add_version(
                piece=piece,
                created_by=actor.id,
                file_path=stored_path,
                pdf_file_path=live.pdf_file_path,
                file_name=draft_file_name(live.file_name or piece.title, suffix),
                pdf_file_name=live.pdf_file_name,
                source=VersionSource.modification,
                db=db,
                has_lyrics=True,
                draft_kind=DraftKind.lyrics_generation,
            )
        except Exception:
            delete_file(stored_path)
            raise
        return draft.id


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--replace-draft", action="store_true", help="Reject an existing different draft before adding this one")
    args = parser.parse_args()
    print(create_draft(args.manifest, args.candidate, replace_draft=args.replace_draft))

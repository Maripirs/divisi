"""add groups.nickname and pieces.slug (clean URLs)

Revision ID: b8e4d2a6c1f3
Revises: a7d3c9e5b1f2
Create Date: 2026-12-18 18:00:00.000000

"""
import re
import unicodedata

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'b8e4d2a6c1f3'
down_revision = 'a7d3c9e5b1f2'
branch_labels = None
depends_on = None


# Frozen copy of `app.services.clean_urls` as of this migration, so editing
# that module later never changes what this backfill did.
# `tests/test_clean_urls.py` checks the two still agree.
RESERVED_PIECE_SLUGS = frozenset(
    {
        'homework',
        'tracks',
        'weekly-notes',
        'members',
        'responsibilities',
        'carpool',
        'teams',
        'about',
        'admin',
        'auth',
        'info',
        'join',
        'login',
        'logout',
        'new',
        'piece',
        'pieces',
        'settings',
        'unlock',
    }
)
PIECE_SLUG_MAX_LENGTH = 60


_TRANSLITERATIONS = str.maketrans(
    {'ß': 'ss', 'æ': 'ae', 'Æ': 'AE', 'œ': 'oe', 'Œ': 'OE', 'ø': 'o', 'Ø': 'O', 'ł': 'l', 'Ł': 'L', 'đ': 'd', 'Đ': 'D', 'ð': 'd', 'Ð': 'D', 'þ': 'th', 'Þ': 'TH'}
)


def slugify(title: str) -> str:
    folded = unicodedata.normalize('NFKD', re.sub(r"['\u2019]", '', title).translate(_TRANSLITERATIONS))
    ascii_only = folded.encode('ascii', 'ignore').decode('ascii').lower()
    slug = re.sub(r'[^a-z0-9]+', '-', ascii_only).strip('-')
    slug = slug[:PIECE_SLUG_MAX_LENGTH].rstrip('-')
    return slug or 'piece'


def pick_unique_slug(base: str, taken: set[str]) -> str:
    if base not in taken and base not in RESERVED_PIECE_SLUGS:
        return base
    n = 2
    while True:
        candidate = f'{base}-{n}'
        if candidate not in taken and candidate not in RESERVED_PIECE_SLUGS:
            return candidate
        n += 1


def backfill_piece_slugs(connection) -> None:
    """Give every group piece without a slug one, deterministically: per
    group, oldest piece first (`created_at`, then `id` as a tiebreak), so
    the earliest piece keeps the bare slug and later same-titled ones get
    `-2`, `-3`. Slugs a group already has are respected. Plain SQL only, no
    ORM models, so this keeps working whatever `app.db.models` becomes."""
    rows = connection.execute(
        sa.text(
            "SELECT id, owner_id, title, slug FROM pieces "
            "WHERE owner_type = 'group' ORDER BY owner_id, created_at, id"
        )
    ).fetchall()
    taken_by_group: dict[str, set[str]] = {}
    for _id, owner_id, _title, slug in rows:
        if slug is not None:
            taken_by_group.setdefault(owner_id, set()).add(slug)
    for piece_id, owner_id, title, slug in rows:
        if slug is not None:
            continue
        taken = taken_by_group.setdefault(owner_id, set())
        new_slug = pick_unique_slug(slugify(title or ''), taken)
        taken.add(new_slug)
        connection.execute(
            sa.text("UPDATE pieces SET slug = :slug WHERE id = :id"), {'slug': new_slug, 'id': piece_id}
        )


def upgrade() -> None:
    op.add_column('groups', sa.Column('nickname', sa.String(), nullable=True))
    op.create_index(op.f('ix_groups_nickname'), 'groups', ['nickname'], unique=True)

    op.add_column('pieces', sa.Column('slug', sa.String(), nullable=True))
    backfill_piece_slugs(op.get_bind())
    op.create_unique_constraint('uq_piece_owner_slug', 'pieces', ['owner_id', 'slug'])


def downgrade() -> None:
    op.drop_constraint('uq_piece_owner_slug', 'pieces', type_='unique')
    op.drop_column('pieces', 'slug')
    op.drop_index(op.f('ix_groups_nickname'), table_name='groups')
    op.drop_column('groups', 'nickname')

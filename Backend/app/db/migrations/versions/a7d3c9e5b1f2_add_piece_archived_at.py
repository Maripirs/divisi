"""add pieces.archived_at

Revision ID: a7d3c9e5b1f2
Revises: 6e66c39a92ac
Create Date: 2026-12-18 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision = 'a7d3c9e5b1f2'
down_revision = '6e66c39a92ac'
branch_labels = None
depends_on = None


def upgrade() -> None:
    # Admin-only piece archive (season reset). Nullable with no default:
    # every existing piece stays NULL, which means "active".
    op.add_column('pieces', sa.Column('archived_at', sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column('pieces', 'archived_at')

"""add superadmin, unclaimed accounts and group requests

Revision ID: e7b3d9f1a5c2
Revises: d4a8c2e6f1b3
Create Date: 2027-01-02 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision = 'e7b3d9f1a5c2'
down_revision = 'd4a8c2e6f1b3'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('users', sa.Column('is_superadmin', sa.Boolean(), server_default='false', nullable=False))
    # Every account that already exists belongs to whoever made it.
    op.add_column('users', sa.Column('unclaimed', sa.Boolean(), server_default='false', nullable=False))
    op.create_table(
        'group_requests',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('group_name', sa.String(), nullable=False),
        sa.Column('requester_name', sa.String(), nullable=False),
        sa.Column('email', sa.String(), nullable=False),
        sa.Column('note', sa.Text(), nullable=True),
        sa.Column(
            'status',
            sa.Enum('open', 'approved', 'dismissed', name='grouprequeststatus', native_enum=False),
            server_default='open',
            nullable=False,
        ),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('handled_at', sa.DateTime(timezone=True), nullable=True),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_group_requests_status', 'group_requests', ['status'])


def downgrade() -> None:
    op.drop_index('ix_group_requests_status', table_name='group_requests')
    op.drop_table('group_requests')
    op.drop_column('users', 'unclaimed')
    op.drop_column('users', 'is_superadmin')

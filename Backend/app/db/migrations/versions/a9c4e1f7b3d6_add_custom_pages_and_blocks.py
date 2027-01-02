"""add custom pages and their blocks

Revision ID: a9c4e1f7b3d6
Revises: e7b3d9f1a5c2
Create Date: 2027-01-02 18:00:00.000000

"""
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision = 'a9c4e1f7b3d6'
down_revision = 'e7b3d9f1a5c2'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'group_pages',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('group_id', sa.String(), nullable=False),
        sa.Column('title', sa.String(), nullable=False),
        sa.Column('slug', sa.String(), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column(
            'audience',
            sa.Enum('members', 'everyone', name='pageaudience', native_enum=False),
            server_default='members',
            nullable=False,
        ),
        sa.Column(
            'min_identity',
            sa.Enum('anyone', 'saved', name='pageminidentity', native_enum=False),
            server_default='anyone',
            nullable=False,
        ),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['group_id'], ['groups.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('group_id', 'slug', name='uq_group_page_slug'),
    )
    op.create_table(
        'page_blocks',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('page_id', sa.String(), nullable=False),
        # A plain string: block types live in `app/blocks/registry.py`.
        sa.Column('type', sa.String(), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.Column('config', sa.JSON(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['page_id'], ['group_pages.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_page_blocks_page_id', 'page_blocks', ['page_id'])


def downgrade() -> None:
    op.drop_index('ix_page_blocks_page_id', table_name='page_blocks')
    op.drop_table('page_blocks')
    op.drop_table('group_pages')

"""add block responses

Revision ID: c3f8a2d6e9b1
Revises: a9c4e1f7b3d6
Create Date: 2027-01-02 21:00:00.000000

"""
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision = 'c3f8a2d6e9b1'
down_revision = 'a9c4e1f7b3d6'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'block_responses',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('block_id', sa.String(), nullable=False),
        # An id inside the block's `config`, so there is nothing to reference.
        sa.Column('item_id', sa.String(), nullable=False),
        sa.Column('user_id', sa.String(), nullable=False),
        sa.Column('value', sa.JSON(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['block_id'], ['page_blocks.id']),
        sa.ForeignKeyConstraint(['user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('block_id', 'item_id', 'user_id', name='uq_block_response'),
    )
    op.create_index('ix_block_responses_user_id', 'block_responses', ['user_id'])


def downgrade() -> None:
    op.drop_index('ix_block_responses_user_id', table_name='block_responses')
    op.drop_table('block_responses')

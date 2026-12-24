"""add set lists and score-anchored markup

Revision ID: b2e7d4f9a1c6
Revises: b8e4d2a6c1f3
Create Date: 2026-12-23 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision = 'b2e7d4f9a1c6'
down_revision = 'b8e4d2a6c1f3'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'set_lists',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('group_id', sa.String(), nullable=False),
        sa.Column('name', sa.String(), nullable=False),
        sa.Column('created_by', sa.String(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(['group_id'], ['groups.id']),
        sa.ForeignKeyConstraint(['created_by'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_set_lists_group_id', 'set_lists', ['group_id'])
    op.create_index('ix_set_lists_created_by', 'set_lists', ['created_by'])
    op.create_table(
        'set_list_items',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('set_list_id', sa.String(), nullable=False),
        sa.Column('piece_id', sa.String(), nullable=False),
        sa.Column('position', sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(['set_list_id'], ['set_lists.id']),
        sa.ForeignKeyConstraint(['piece_id'], ['pieces.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_set_list_items_set_list_id', 'set_list_items', ['set_list_id'])
    op.create_index('ix_set_list_items_piece_id', 'set_list_items', ['piece_id'])
    op.add_column('piece_markup_marks', sa.Column('anchor', sa.JSON(), nullable=True))


def downgrade() -> None:
    # An older app would draw score marks onto PDF page `page_number`.
    op.execute("DELETE FROM piece_markup_marks WHERE anchor IS NOT NULL")
    op.drop_column('piece_markup_marks', 'anchor')
    op.drop_index('ix_set_list_items_piece_id', table_name='set_list_items')
    op.drop_index('ix_set_list_items_set_list_id', table_name='set_list_items')
    op.drop_table('set_list_items')
    op.drop_index('ix_set_lists_created_by', table_name='set_lists')
    op.drop_index('ix_set_lists_group_id', table_name='set_lists')
    op.drop_table('set_lists')

"""add the carpool_events.group_id foreign key and one unique join_code index

Both were in the models but not in the database: `a5f3d8c1e6b4` added
`group_id` as a plain column, and `b3c8f4e1d6a7` gave `join_code` a unique
constraint plus a separate index where the model wants a single unique one.

Revision ID: f2b6d8a4c1e9
Revises: c3f8a2d6e9b1
Create Date: 2027-01-02 22:00:00.000000

"""
from alembic import op

# revision identifiers, used by Alembic.
revision = 'f2b6d8a4c1e9'
down_revision = 'c3f8a2d6e9b1'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_foreign_key('carpool_events_group_id_fkey', 'carpool_events', 'groups', ['group_id'], ['id'])
    op.drop_index('ix_groups_join_code', table_name='groups')
    op.create_index('ix_groups_join_code', 'groups', ['join_code'], unique=True)
    op.drop_constraint('uq_groups_join_code', 'groups', type_='unique')


def downgrade() -> None:
    op.create_unique_constraint('uq_groups_join_code', 'groups', ['join_code'])
    op.drop_index('ix_groups_join_code', table_name='groups')
    op.create_index('ix_groups_join_code', 'groups', ['join_code'])
    op.drop_constraint('carpool_events_group_id_fkey', 'carpool_events', type_='foreignkey')

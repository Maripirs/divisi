"""add the omr worker usage ledger

Revision ID: d4a8c2e6f1b3
Revises: b2e7d4f9a1c6
Create Date: 2026-12-31 12:00:00.000000

"""
from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision = 'd4a8c2e6f1b3'
down_revision = 'b2e7d4f9a1c6'
branch_labels = None
depends_on = None


def upgrade() -> None:
    # No FK on job_id: a row must outlive its job (and the job's piece).
    op.create_table(
        'omr_worker_usage',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('sent_at', sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
        sa.Column('job_id', sa.String(), nullable=True),
        sa.Column('kind', sa.String(), nullable=False),
        sa.Column('pages', sa.Integer(), nullable=False),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_omr_worker_usage_sent_at', 'omr_worker_usage', ['sent_at'])
    op.create_index('ix_omr_worker_usage_job_id', 'omr_worker_usage', ['job_id'])


def downgrade() -> None:
    op.drop_index('ix_omr_worker_usage_job_id', table_name='omr_worker_usage')
    op.drop_index('ix_omr_worker_usage_sent_at', table_name='omr_worker_usage')
    op.drop_table('omr_worker_usage')

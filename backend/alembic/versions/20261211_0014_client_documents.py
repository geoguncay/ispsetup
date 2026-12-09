"""client_documents: documentos del cliente (contratos, cédula, croquis...)

Revision ID: 0014_client_documents
Revises: 0013_router_resources
Create Date: 2026-12-11

Tabla nueva. Idempotente: en una base nueva el baseline ya la crea (create_all).
"""
import sqlalchemy as sa
from alembic import op

revision = "0014_client_documents"
down_revision = "0013_router_resources"
branch_labels = None
depends_on = None


def upgrade() -> None:
    if "client_documents" in sa.inspect(op.get_bind()).get_table_names():
        return
    op.create_table(
        "client_documents",
        sa.Column("id", sa.Uuid(native_uuid=False), primary_key=True),
        sa.Column("client_id", sa.Uuid(native_uuid=False), sa.ForeignKey("clients.id", ondelete="CASCADE"), nullable=False),
        sa.Column("filename", sa.String(255), nullable=False),
        sa.Column("stored_path", sa.String(300), nullable=False),
        sa.Column("content_type", sa.String(100), nullable=False),
        sa.Column("size_bytes", sa.BigInteger(), nullable=False),
        sa.Column("uploaded_by", sa.Uuid(native_uuid=False), sa.ForeignKey("users.id", ondelete="SET NULL"), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False),
    )
    op.create_index("ix_client_documents_client_id", "client_documents", ["client_id"])


def downgrade() -> None:
    if "client_documents" in sa.inspect(op.get_bind()).get_table_names():
        op.drop_table("client_documents")

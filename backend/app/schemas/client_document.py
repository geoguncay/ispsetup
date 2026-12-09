import uuid
from datetime import datetime

from pydantic import BaseModel


class ClientDocumentResponse(BaseModel):
    model_config = {"from_attributes": True}

    id: uuid.UUID
    client_id: uuid.UUID
    filename: str
    content_type: str
    size_bytes: int
    uploaded_by_name: str | None = None
    created_at: datetime

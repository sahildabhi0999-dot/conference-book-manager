from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime


@dataclass(frozen=True)
class SourceConference:
    external_id: str
    title: str
    year: int
    payload: dict
    synced_at: datetime


class ConferenceSourceAdapter(ABC):
    """Adapter contract for retrieving conferences from an institution-owned source."""
    source_system: str

    @abstractmethod
    def list_conferences(self, university_external_key: str) -> list[SourceConference]:
        raise NotImplementedError

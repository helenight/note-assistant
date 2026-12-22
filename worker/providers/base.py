"""Provider-independent capability definitions; desktop/cloud.cjs adapts Bailian in v0.2."""
from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True)
class Evidence:
    segment_id: str
    version: int
    text: str
    location: str


@dataclass(frozen=True)
class SpeechSpan:
    text: str
    start_seconds: float | None
    end_seconds: float | None


class SpeechProvider(Protocol):
    def transcribe(self, audio_path: str) -> list[SpeechSpan]: ...


class VisionProvider(Protocol):
    def recognize(self, image_path: str) -> dict: ...


class NoteProvider(Protocol):
    def generate(self, confirmed_evidence: list[Evidence], outline: list[str]) -> dict: ...


class GradingProvider(Protocol):
    def grade(self, rubric: dict, response: str, evidence: list[Evidence]) -> dict: ...

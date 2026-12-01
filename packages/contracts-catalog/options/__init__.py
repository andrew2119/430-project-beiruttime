"""Catalog brand-options V1. Saved intent is never a feasibility approval."""

import re
import unicodedata
from typing import Literal
from uuid import UUID
from pydantic import Field, StrictInt, StringConstraints
from typing_extensions import Annotated
from bt_contracts_core.models import Contract

Identifier = Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")]
Text = Annotated[str, StringConstraints(min_length=1, max_length=300)]
Kind = Literal["color", "material", "dial", "sophistication", "engraving"]
Component = Literal["case", "bezel", "crystal", "dial", "hands", "markers", "crown", "strap", "bracelet", "package"]
# US dollar cents the brand adds to the base watch for this choice. Absent means the brand has listed no price.
PriceChange = Annotated[StrictInt, Field(ge=0, le=999999999999)]
# How a material looks on the preview when no colour choice covers the same part.
Surface = Literal["metal", "brushed", "matte", "gloss"]
# How a finishing package leaves the case on the preview.
CaseFinish = Literal["polished", "brushed", "black"]


class Localized(Contract):
    en: Text
    ar: Text


class OptionWrite(Contract):
    expected_revision: StrictInt = Field(ge=0, le=2147483646)
    component: Component
    label: Localized
    base_models: list[Identifier] = Field(min_length=1, max_length=20)
    calibers: list[Identifier] = Field(min_length=1, max_length=20)
    available: bool = True
    details: dict = Field(max_length=16)


class SelectionWrite(Contract):
    brand_id: UUID
    base_model: Identifier
    caliber: Identifier
    option_id: UUID
    option_revision: StrictInt = Field(ge=1, le=2147483647)
    expected_revision: StrictInt = Field(ge=0, le=2147483646)
    component: Component
    reference_ids: list[UUID] = Field(default_factory=list, max_length=3)
    # The buyer's own words for an engraving choice; every other kind leaves it out.
    engraving_text: Annotated[str, StringConstraints(min_length=1, max_length=200)] | None = None


class ColorDetails(Contract):
    color: Localized
    finish: Localized
    coating: Localized | None = None
    swatch: Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")]
    price_change_usd_minor: PriceChange | None = None


class MaterialDetails(Contract):
    material: Localized
    grade: Text
    construction: Literal["solid", "plating", "coating"]
    substrate: Localized | None = None
    thickness_micrometers: int | None = Field(default=None, ge=1, le=1000)
    price_change_usd_minor: PriceChange | None = None
    swatch: Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")] | None = None
    surface: Surface | None = None


class DialDetails(Contract):
    dial: Localized
    hands: Localized
    markers: Localized
    provenance: Literal["original", "aftermarket"]
    source_reference: Text
    price_change_usd_minor: PriceChange | None = None
    # The dial face colour the preview shows for this design. Absent leaves the model's own dial.
    swatch: Annotated[str, StringConstraints(pattern=r"^#[0-9a-fA-F]{6}$")] | None = None


class SophisticationDetails(Contract):
    interventions: list[Localized] = Field(min_length=1, max_length=12)
    exclusions: list[Localized] = Field(min_length=1, max_length=12)
    required_tests: list[Localized] = Field(min_length=1, max_length=12)
    price_reference: Identifier
    price_minor: StrictInt = Field(ge=0, le=999999999999)
    currency: Literal["USD", "LBP"]
    conversion: Literal["none"] = "none"
    case_finish: CaseFinish | None = None


class EngravingDetails(Contract):
    """Buyer-typed text on the case back. A brand may list its price; with none listed, it is priced in the quote."""
    position: Literal["case_back"] = "case_back"
    max_lines: StrictInt = Field(default=3, ge=1, le=3)
    max_line_length: StrictInt = Field(default=24, ge=1, le=40)
    price_change_usd_minor: PriceChange | None = None


# Control characters and direction marks, overrides and isolates could hide or reorder what the brand engraves.
_UNSAFE = re.compile("[\x00-\x09\x0b-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]")


def engraving_text(value: str, max_lines: int, max_line_length: int) -> str:
    """The text as it will be engraved: one to max_lines trimmed lines, each at most max_line_length characters."""
    text = unicodedata.normalize("NFC", value.replace("\r\n", "\n"))
    if _UNSAFE.search(text):
        raise ValueError("Engraving text may hold letters, numbers, spaces and punctuation only")
    lines = [line.strip() for line in text.split("\n")]
    while lines and not lines[-1]:
        lines.pop()
    while lines and not lines[0]:
        lines.pop(0)
    if not lines:
        raise ValueError("Enter the engraving text")
    if len(lines) > max_lines or any(not line for line in lines):
        raise ValueError(f"Engraving text takes at most {max_lines} lines, with no empty line between them")
    if any(len(line) > max_line_length for line in lines):
        raise ValueError(f"Each engraving line takes at most {max_line_length} characters")
    return "\n".join(lines)

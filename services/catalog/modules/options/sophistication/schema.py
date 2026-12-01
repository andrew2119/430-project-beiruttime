import re
from typing import Literal
from bt_contracts.catalog.options import SophisticationDetails


class FinishingPackage(SophisticationDetails):
    currency: Literal["USD"]


def validate(details, component):
    if component != "package":
        raise ValueError("Sophistication is a named package, not a component score")
    package = FinishingPackage.model_validate(details)
    # V1 packages may finish existing work, never advertise complication conversions.
    forbidden = re.compile(r"tourbillon|chronograph|conversion|توربيون|كرونوغراف|تحويل", re.IGNORECASE)
    if any(forbidden.search(text) for entry in package.interventions for text in (entry.en, entry.ar)):
        raise ValueError("Complication conversion is outside defined finishing packages")
    value = package.model_dump(mode="json")
    # An unset case finish is left out, so packages published without one keep their stored shape.
    return {key: entry for key, entry in value.items() if key != "case_finish" or entry is not None}

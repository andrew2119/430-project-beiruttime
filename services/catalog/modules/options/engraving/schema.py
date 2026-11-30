from bt_contracts.catalog.options import EngravingDetails


def validate(details, component):
    if component != "case":
        raise ValueError("Engraving is offered on the case back")
    return EngravingDetails.model_validate(details).model_dump(mode="json")

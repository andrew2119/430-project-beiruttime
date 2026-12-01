from bt_contracts.catalog.options import EngravingDetails


def validate(details, component):
    if component != "case":
        raise ValueError("Engraving is offered on the case back")
    value = EngravingDetails.model_validate(details).model_dump(mode="json")
    # An engraving without a listed price keeps the shape it was stored with.
    return {key: entry for key, entry in value.items() if key != "price_change_usd_minor" or entry is not None}

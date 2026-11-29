from bt_contracts.catalog.options import ColorDetails


def validate(details, component):
    if component not in {"case", "bezel", "crystal", "dial", "hands", "markers", "crown", "strap", "bracelet"}:
        raise ValueError("Color requires a physical component")
    value = ColorDetails.model_validate(details).model_dump(mode="json")
    # An unset optional price is left out, so definitions published without one keep their stored shape.
    return {key: entry for key, entry in value.items() if key != "price_change_usd_minor" or entry is not None}

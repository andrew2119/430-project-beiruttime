from bt_contracts.catalog.options import DialDetails


def validate(details, component):
    if component != "dial":
        raise ValueError("Dial design requires the dial component")
    value = DialDetails.model_validate(details).model_dump(mode="json")
    # Unset optional price and appearance are left out, so definitions published without them keep their stored shape.
    optional = {"price_change_usd_minor", "swatch"}
    return {key: entry for key, entry in value.items() if key not in optional or entry is not None}

from bt_contracts.catalog.options import DialDetails


def validate(details, component):
    if component != "dial":
        raise ValueError("Dial design requires the dial component")
    value = DialDetails.model_validate(details).model_dump(mode="json")
    # An unset optional swatch is left out, so definitions published without one keep their stored shape.
    return {key: entry for key, entry in value.items() if key != "swatch" or entry is not None}

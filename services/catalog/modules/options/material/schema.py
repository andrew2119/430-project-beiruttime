from bt_contracts.catalog.options import MaterialDetails


def validate(details, component):
    if component not in {"case", "bezel", "crystal", "dial", "hands", "markers", "crown", "strap", "bracelet"}:
        raise ValueError("Material requires a physical component")
    value = MaterialDetails.model_validate(details)
    if value.construction != "solid" and (not value.substrate or not value.thickness_micrometers):
        raise ValueError("Plating and coating require the substrate and thickness")
    if value.construction == "solid" and (value.substrate or value.thickness_micrometers):
        raise ValueError("Solid material cannot claim a coating thickness")
    # Unset optional price and appearance are left out, so definitions published without them keep their stored shape.
    optional = {"price_change_usd_minor", "swatch", "surface"}
    return {key: entry for key, entry in value.model_dump(mode="json").items() if key not in optional or entry is not None}

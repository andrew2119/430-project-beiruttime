"""Checks an uploaded photo or PDF is whole and removes photo metadata (place, device, time) before it is stored."""
import hashlib
import re
import struct

SIGNATURES = {'image/jpeg': b'\xff\xd8\xff', 'image/png': b'\x89PNG\r\n\x1a\n', 'application/pdf': b'%PDF-'}
MAX_BYTES = 5_000_000
# JPEG application segments 1-15 carry EXIF, XMP, IPTC, maker notes and extra pictures; comments are free text.
_JPEG_DROP = set(range(0xE1, 0xF0)) | {0xFE}
# Colour data the picture needs to look right: an ICC profile and the Adobe colour transform.
_JPEG_COLOUR = ((0xE2, b'ICC_PROFILE\x00'), (0xEE, b'Adobe'))
_JPEG_FRAMES = set(range(0xC0, 0xD0)) - {0xC4, 0xC8, 0xCC}
# Inside picture data, FF 00 and the restart markers are data; any other marker ends the scan.
_NEXT_MARKER = re.compile(rb'\xff[^\x00\xd0-\xd7\xff]')
_PNG_DROP = {b'tEXt', b'iTXt', b'zTXt', b'eXIf', b'tIME'}


def _orientation(tiff):
    """The EXIF orientation (2 to 8) of a turned or mirrored photo, otherwise None."""
    order = {b'II': '<', b'MM': '>'}.get(tiff[:2])
    if order is None:
        return None
    try:
        magic, offset = struct.unpack_from(order + 'HI', tiff, 2)
        if magic != 42:
            return None
        for entry in range(struct.unpack_from(order + 'H', tiff, offset)[0]):
            tag, kind, count, value = struct.unpack_from(order + 'HHIH', tiff, offset + 2 + 12 * entry)
            if (tag, kind, count) == (0x0112, 3, 1):
                return value if 2 <= value <= 8 else None
    except struct.error:
        return None
    return None


def _turned(orientation):
    """An EXIF segment that says how to turn the picture and nothing else."""
    payload = b'Exif\x00\x00MM\x00\x2a' + struct.pack('>IHHHIHHI', 8, 1, 0x0112, 3, 1, orientation, 0, 0)
    return b'\xff\xe1' + struct.pack('>H', len(payload) + 2) + payload


def _jpeg(raw):
    out, index, head = bytearray(b'\xff\xd8'), 2, 2
    orientation, framed, scanned = None, False, False
    while index + 2 <= len(raw):
        marker = raw[index + 1]
        if raw[index] != 0xFF or marker in (0x00, 0xD8):
            return None
        if marker == 0xFF:  # Fill byte.
            index += 1
            continue
        if marker == 0xD9:  # End of image: anything appended after it is dropped.
            if not scanned:
                return None
            out += b'\xff\xd9'
            if orientation:
                out[head:head] = _turned(orientation)
            return bytes(out)
        if marker == 0x01 or 0xD0 <= marker <= 0xD7:
            out += raw[index:index + 2]
            index += 2
            continue
        if index + 4 > len(raw):
            return None
        length = struct.unpack_from('>H', raw, index + 2)[0]
        end = index + 2 + length
        if length < 2 or end > len(raw):
            return None
        data = raw[index + 4:end]
        if marker == 0xE1 and data.startswith(b'Exif\x00\x00'):
            orientation = orientation or _orientation(data[6:])
        if marker == 0xE0:
            keep = not data.startswith(b'JFXX\x00')  # A JFIF extension holds a second picture.
        else:
            keep = marker not in _JPEG_DROP or any(
                marker == kept and data.startswith(name) for kept, name in _JPEG_COLOUR)
        if keep:
            leading = marker == 0xE0 and len(out) == head
            out += raw[index:end]
            if leading:
                head = len(out)
        framed = framed or marker in _JPEG_FRAMES
        index = end
        if marker == 0xDA:  # Start of scan: copy the picture data up to the next marker.
            following = _NEXT_MARKER.search(raw, index)
            if not framed or following is None:
                return None
            out += raw[index:following.start()]
            index, scanned = following.start(), True
    return None


def _png(raw):
    out, index, pictured = bytearray(raw[:8]), 8, False
    while index + 12 <= len(raw):
        length = struct.unpack_from('>I', raw, index)[0]
        kind = raw[index + 4:index + 8]
        end = index + 12 + length
        if end > len(raw) or (index == 8 and kind != b'IHDR'):
            return None
        if kind not in _PNG_DROP:
            out += raw[index:end]
        index = end
        pictured = pictured or kind == b'IDAT'
        if kind == b'IEND':
            return bytes(out) if pictured else None
    return None


def accepted_bytes(raw, media, checksum):
    """Return the bytes to store, or None when the file is not a whole file of the type it claims to be."""
    if media not in SIGNATURES or not 1 <= len(raw) <= MAX_BYTES or not raw.startswith(SIGNATURES[media]):
        return None
    if hashlib.sha256(raw).hexdigest() != checksum:
        return None
    if media == 'image/jpeg':
        return _jpeg(raw)
    if media == 'image/png':
        return _png(raw)
    return bytes(raw) if b'%%EOF' in raw[-1024:] else None

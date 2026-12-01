"""The buyer's engraving text is refused on the server for the same marks the page refuses.

On 2026-12-01 the page's engraving check came to refuse every direction control, including the Arabic letter
mark U+061C, while the server rule still accepted that one mark, so an engraving the page turned away would have
been taken by the server. The mark is invisible and reorders the text around it, as the right-to-left mark does,
so the server refuses it too; plain Arabic words and Arabic digits are still engraved as typed.
"""
import pytest
from bt_contracts.catalog.options import engraving_text


@pytest.mark.parametrize('text', ['\u061c', 'ريم\u061c', '\u061c١٢٣', 'For\u061c Rami', 'mark\u200f'])
def test_arabic_letter_mark_is_refused_like_the_right_to_left_mark(text):
    with pytest.raises(ValueError, match='letters, numbers, spaces and punctuation only'):
        engraving_text(text, 3, 24)


@pytest.mark.parametrize('text', ['إلى ريم', '٢٠٢٦', 'ريم ١٢٫٠٥', 'إلى ريم\n٢٠٢٦/١٢/٠١', 'For Rami 2026'])
def test_plain_arabic_letters_and_arabic_digits_are_still_engraved(text):
    assert engraving_text(text, 3, 24) == text

-- Buyer-typed case-back text: one more option kind on the existing tables, and the text on the buyer's own choice.
-- Additive and safe to run again: every step replaces itself or is skipped when already there.
ALTER TABLE l10_options DROP CONSTRAINT IF EXISTS l10_options_kind_check;
ALTER TABLE l10_options ADD CONSTRAINT l10_options_kind_check
 CHECK (kind IN ('color','material','dial','sophistication','engraving'));
ALTER TABLE l10_selections DROP CONSTRAINT IF EXISTS l10_selections_kind_check;
ALTER TABLE l10_selections ADD CONSTRAINT l10_selections_kind_check
 CHECK (kind IN ('color','material','dial','sophistication','engraving'));
ALTER TABLE l10_selections ADD COLUMN IF NOT EXISTS engraving_text text;
ALTER TABLE l10_selections DROP CONSTRAINT IF EXISTS l10_selections_engraving_text_check;
ALTER TABLE l10_selections ADD CONSTRAINT l10_selections_engraving_text_check
 CHECK ((kind = 'engraving') = (engraving_text IS NOT NULL) AND char_length(engraving_text) BETWEEN 1 AND 200);

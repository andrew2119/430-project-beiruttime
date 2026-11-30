-- Finds the same stored picture on other listings without reading every picture.
CREATE INDEX catalog_media_variants_picture ON catalog_media_variants (sha256(content)) WHERE variant='detail';

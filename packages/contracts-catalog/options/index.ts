export type Kind = 'color' | 'material' | 'dial' | 'sophistication' | 'engraving';
export type Localized = { en: string; ar: string };
export type Component = 'case' | 'bezel' | 'crystal' | 'dial' | 'hands' | 'markers' | 'crown' | 'strap' | 'bracelet' | 'package';
export type ColorDetails = { color: Localized; finish: Localized; coating: Localized | null; swatch: string; price_change_usd_minor?: number | null };
export type MaterialDetails = { material: Localized; grade: string; construction: 'solid' | 'plating' | 'coating'; substrate: Localized | null; thickness_micrometers: number | null; price_change_usd_minor?: number | null; swatch?: string | null; surface?: 'metal' | 'brushed' | 'matte' | 'gloss' | null };
export type DialDetails = { dial: Localized; hands: Localized; markers: Localized; provenance: 'original' | 'aftermarket'; source_reference: string; price_change_usd_minor?: number | null; swatch?: string | null };
export type SophisticationDetails = { interventions: Localized[]; exclusions: Localized[]; required_tests: Localized[]; price_reference: string; price_minor: number; currency: 'USD' | 'LBP'; conversion: 'none'; case_finish?: 'polished' | 'brushed' | 'black' | null };
export type EngravingDetails = { position: 'case_back'; max_lines: number; max_line_length: number; price_change_usd_minor?: number | null };
export type Option = { id: string; revision: number; component: Component; label: Localized; base_models: string[]; calibers: string[]; available: boolean } & (
  {kind: 'color'; details: ColorDetails} | {kind: 'material'; details: MaterialDetails} |
  {kind: 'dial'; details: DialDetails} | {kind: 'sophistication'; details: SophisticationDetails} |
  {kind: 'engraving'; details: EngravingDetails});
export type Brand = { organization_id: string; name: Localized; kind: string; status: string; offerings: string[]; sample: boolean; option_kinds?: Kind[] };
export type Catalog = { brand: Brand; items: Option[] };
export type Configuration = { id: string; brand_id: string; base_model: string; caliber: string; revision: number; state: 'saved_not_submitted'; feasibility: 'not_assessed'; reference_ids: string[]; updated_at: string; selections: { kind: Kind; component: Component; option_id: string; option_revision: number; reference_ids: string[]; definition: Omit<Option, 'kind' | 'id' | 'revision'>; current: boolean; engraving_text?: string | null }[] };
export type SelectionWrite = { brand_id: string; base_model: string; caliber: string; option_id: string; option_revision: number; expected_revision: number; component: Component; reference_ids: string[]; engraving_text?: string | null };

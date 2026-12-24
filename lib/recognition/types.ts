// Shapes the recognition engine (Igor's partner API, docs/PARTNER_RECOGNITION_API.md) returns. We
// type only the fields the web consumes; everything is optional/defensive because this is an external
// service we don't control and the contract is still evolving (1 Oct 2026: nutrition + product_summary
// were just added). The adapter (./adapt) turns these into our own lib/schema shapes.

// Legacy single field (one exclusive badge). Superseded by the two independent axes below (engine
// change, Igor, 16 Oct 2026) but kept so we can still fall back for records explained before the swap.
export type EngineProcessingTag = "natural" | "processed" | "artificial";
export type EngineOriginClass = "natural" | "artificial" | "unknown";
export type EngineProcessedClass = "yes" | "no" | "unknown";

export type EngineIngredient = {
  id?: string;
  profile_item_id?: string;
  canonical_name: string; // catalog identity, in the first-stored language (source language)
  localized_name?: string | null; // display name for the requested locale; null → use canonical_name
  rank?: number;
  percent?: number | null;
  percent_type?: "stated" | "estimated" | null;
  percent_basis?: "product" | "parent" | null; // null when the source doesn't establish the basis
  percent_of_product?: number | null; // calculated share of the whole product, never a printed figure
  percent_note?: string | null; // e.g. the >100% QUID caption
  // Two independent axes: origin (natural ↔ artificial) and processed (yes/no). Null on records not
  // yet re-explained since the engine change — the adapter falls back to `processing_tag` then.
  origin_class?: EngineOriginClass | string | null;
  processed_class?: EngineProcessedClass | string | null;
  processing_tag?: EngineProcessingTag | string; // legacy single field; fallback only

  general_explanation?: string | null; // → our what_it_is (product-independent)
  product_context?: string | null; // → our why_its_here (product-specific)
  significance_note?: string | null; // → our percentage_note
  role_tags?: string[];
  original_name?: string; // exact pack wording
  attributes?: string[]; // closed qualifiers: organic, extra_virgin, …
  origin?: string | null; // geographic origin (e.g. "Italy"), kept out of the name
  component_of_item_id?: string | null;
};

export type EngineNutrient = {
  id: string;
  amount: number | null;
  unit: string;
  reference?: number;
  percent?: number;
  kind?: string;
};

export type EngineDailyReference = {
  standard?: string;
  name?: string;
  basis?: string;
  basis_label?: string;
  context?: string;
  nutrients?: EngineNutrient[];
};

// Field names are the ones the live engine sends (checked 23 Dec 2026): `saturated_fat_g`, `carbs_g`, `fiber_g`.
// The nutrition panel is a FLAT object (one field per nutrient) plus the derived reference-intake block.
export type EngineNutrition = {
  amount_basis?: "100g" | "100ml" | "serving";
  preparation?: "prepared" | string | null; // "prepared" = figures for the product made up, not as sold
  energy_kcal?: number | null;
  fat_g?: number | null;
  saturated_fat_g?: number | null;
  carbs_g?: number | null;
  sugars_g?: number | null;
  fiber_g?: number | null;
  protein_g?: number | null;
  salt_g?: number | null;
  daily_reference?: EngineDailyReference | null;
  context_interpretation?: string | null;
};

export type ExplainResponse = {
  variant_id?: string;
  display_name?: string;
  brand?: string;
  category?: string;
  profile_id?: string;
  source_id?: string; // whose list is shown: off, llm, go_upc, partner…
  pending_explanations?: boolean; // true while some line still has no text; calling again fills it
  product_summary?: string | null;
  nutrition?: EngineNutrition | null;
  ingredients?: EngineIngredient[];
};

export type FindCandidate = {
  variant_id: string;
  display_name?: string;
  brand?: string;
  confidence?: number;
  size_value?: number;
  size_unit?: string;
  has_ingredients?: boolean;
};

export type FindResponse =
  | { status: "found"; variant_id: string; display_name?: string; brand?: string; category?: string; size_value?: number; size_unit?: string }
  | { status: "disambiguation"; display_name?: string; brand?: string; candidates?: FindCandidate[] }
  | { status: "not_found"; fallback?: string; message?: string; brand?: string; display_name?: string };

// ── catalog-changes ─────────────────────────────────────────────────────────────────────────────
export type EngineCatalogProduct = {
  variant_id: string;
  barcodes?: string[];
  display_name?: string | null;
  brand?: string | null;
  has_ingredients?: boolean;
  has_nutrition?: boolean;
  ingredient_source?: string | null;
  first_imported_via?: "app" | "web" | "bulk" | null;
  changed_at: string;
};

export type EngineRemoval = {
  variant_id: string;
  reason: "merged" | "deleted";
  merged_into?: string | null;
  changed_at: string;
};

export type CatalogChangesResponse = {
  products: EngineCatalogProduct[];
  removed: EngineRemoval[];
  has_more: boolean;
  next_cursor: string | null;
};

// ── submit-products ─────────────────────────────────────────────────────────────────────────────
export type EngineSubmission = {
  barcode: string;
  brand: string;
  name: string;
  ingredients_text: string; // as printed on the pack, any language
  category?: string;
  size_value?: number;
  size_unit?: string;
  nutrition?: { per: "100g" | "100ml" | "serving"; prepared?: boolean } & Record<string, number | string | boolean | undefined>;
};

export type EngineSubmitResult = {
  barcode: string;
  status: "created" | "updated" | "unchanged" | "invalid" | "failed";
  variant_id?: string;
  ingredients_shown?: boolean;
  error?: string;
};

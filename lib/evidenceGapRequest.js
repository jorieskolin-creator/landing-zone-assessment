// Catalog-only pre-audit gap retrieval request builder and punctuation-safe
// query term validator. Zero customer text may ever enter these payloads.

export const EVIDENCE_GAP_INPUT_SCHEMA = 'assessment_evidence_gap_input_v1';
export const MAX_GAP_QUERY_TERM_LENGTH = 80;

// Permits technical punctuation commonly found in cloud/Landing Zone terms
// (e.g. "CI/CD", "IAM/PIM", "L4/L7", "key:vault", "hub&spoke", "99.9%", "v1.0",
// "zero_trust", "org's") while rejecting markup, quotes, and control chars.
const SAFE_GAP_QUERY_TERM_RX = /^[A-Za-z0-9À-ÖØ-öø-ÿ][A-Za-z0-9À-ÖØ-öø-ÿ .,:&'_%+/()-]{0,78}[A-Za-z0-9À-ÖØ-öø-ÿ)%+]$/;

export function isValidGapQueryTerm(value) {
  if (typeof value !== 'string') return false;
  if (value !== value.trim()) return false;
  if (value.length < 2 || value.length > MAX_GAP_QUERY_TERM_LENGTH) return false;
  if (/[\u0000-\u001f<>`"]/.test(value)) return false;
  return SAFE_GAP_QUERY_TERM_RX.test(value);
}

const sanitizeCatalogLabel = value => String(value || '')
  .replace(/[<>`"]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim()
  .slice(0, 180);

export function buildCatalogGapRequest({
  domainId,
  criteria = [],
  pass = 1,
  previouslyUsedTerms = [],
}) {
  const normalizedDomain = String(domainId || '').trim().toUpperCase();
  const normalizedCriteria = (criteria || []).map(item => ({
    criterion_id: String(item.criterion_id || '').trim(),
    concept_id: item.concept_id ? String(item.concept_id).trim() : undefined,
    title: sanitizeCatalogLabel(item.title),
    catalog_seed_terms: Array.from(new Set(
      (item.catalog_seed_terms || [])
        .map(term => sanitizeCatalogLabel(term))
        .filter(isValidGapQueryTerm)
    )).slice(0, 16),
  })).filter(item => item.criterion_id.length > 0);

  const usedTerms = Array.from(new Set(
    (previouslyUsedTerms || [])
      .map(term => sanitizeCatalogLabel(term))
      .filter(isValidGapQueryTerm)
  )).sort().slice(0, 48);

  return {
    schema_version: EVIDENCE_GAP_INPUT_SCHEMA,
    domain_id: normalizedDomain,
    pass,
    catalog_only: true,
    criteria: normalizedCriteria,
    previously_used_terms: usedTerms,
  };
}

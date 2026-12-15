import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packDir = join(dirname(fileURLToPath(import.meta.url)), '../src/domain-packs/landing-zone');
const packTaxonomy = JSON.parse(readFileSync(join(packDir, 'taxonomy.json'), 'utf8'));
const packCriteria = JSON.parse(readFileSync(join(packDir, 'criteria.json'), 'utf8'));
const packAntipatterns = JSON.parse(readFileSync(join(packDir, 'antipatterns.json'), 'utf8'));

const DOMAIN_NAMES = Object.fromEntries(
  (packTaxonomy.design_areas || []).map(area => [area.id, area.name])
);

const packKnowledge = JSON.parse(readFileSync(join(packDir, 'knowledge-base-manifest.json'), 'utf8'));

export const REJECTED_FINOPS_KNOWLEDGE_MARKERS = [
  'Cost Visibility & Allocation',
  'Rate & Usage Optimization',
  'Architecture & Engineering',
  'Culture & Organization',
  'GenAI & AI Cost Management',
  'GenAI / Token Cost Management',
  'Comprehensive Cost Allocation',
  'Tag Sprawl & Missing Tags',
  'Playground-to-Production Cost Drift',
  'Lift-and-Shift Without Optimization',
  'finops_criteria.json',
  'finops_antipatterns.json',
  'finops_tactics_database.json',
];

export const LZ_KNOWLEDGE_BLOB_PREFIX = 'Landing Zone Knowledge Base/';

export function landingZoneKbPackMetadata() {
  return {
    kb_pack_version: packKnowledge.version,
    kb_schema_version: packKnowledge.schemaVersion,
    kb_content_status: packKnowledge.status,
  };
}

export function textLooksLikeFinopsKnowledge(...values) {
  const haystack = values.filter(Boolean).join(' ');
  return REJECTED_FINOPS_KNOWLEDGE_MARKERS.some(marker => haystack.includes(marker));
}

const PACK_CRITERIA_BY_ID = new Map([
  ...(packCriteria.criteria || []),
  ...(packAntipatterns.criteria || []),
].map(item => [item.id, item]));

const PACK_CRITERION_IDS = new Set(PACK_CRITERIA_BY_ID.keys());
const PACK_DOMAIN_IDS = new Set(Object.keys(DOMAIN_NAMES));

const EXPECTED_KNOWLEDGE_DOCUMENT_KEYS = new Set([
  ...(packCriteria.criteria || []).map(item => `maturity:${item.id}`),
  ...(packAntipatterns.criteria || []).map(item => `antipattern:${item.id}`),
]);

const REQUIRED_FORBIDDEN_USES = ['customer_current_state_claim', 'source_evidence_quote'];
const STREAMS = new Set(['maturity', 'antipattern']);

const KB_SECTION_HEADINGS = [
  ['engine_usage_note', ['Engine Usage Note']],
  ['purpose', ['Purpose']],
  ['applies_to', ['Applies To']],
  ['canonical_definition', ['Canonical Definition']],
  ['primary_assessment_questions', ['Primary Assessment Questions']],
  ['state_interpretation', ['Anti-Pattern State Interpretation', 'Maturity State Interpretation', 'State Interpretation']],
  ['detailed_interpretation', ['Detailed Anti-Pattern Interpretation', 'Detailed Maturity Interpretation']],
  ['migration_economics_interpretation', ['Migration Economics Interpretation']],
  ['optimization_interpretation', ['Cloud-Native Optimization Interpretation']],
  ['evidence_requirements', ['Evidence Requirements']],
  ['strong_evidence_examples', ['Strong Evidence Examples', 'Strong Evidence']],
  ['moderate_evidence_examples', ['Moderate Evidence Examples', 'Moderate Evidence']],
  ['weak_evidence_examples', ['Weak Evidence Examples', 'Weak Evidence']],
  ['contradictory_evidence_examples', ['Contradictory Evidence Examples', 'Contradictory Evidence']],
  ['accepted_evidence_types', ['Accepted Evidence Types']],
  ['provider_mapping', ['Provider Mapping']],
  ['focus_normalized_interpretation', ['FOCUS-Normalized Interpretation']],
  ['related_capabilities', ['Relationship to Maturity Capabilities', 'Related Capabilities']],
  ['false_positive_guards', ['False Positive Guards']],
  ['validation_questions', ['Validation Questions']],
  ['detection_heuristics', ['Detection Heuristics']],
  ['operational_indicators', ['Operational Indicators of Severe Anti-Pattern Presence', 'Operational Indicators']],
  ['risk_notes', ['Risk Notes']],
  ['remediation_tactic_notes', ['Remediation / Tactic Notes', 'Remediation and Tactic Notes']],
  ['prohibited_inference_rules', ['Prohibited Inference Rules']],
  ['scoring_guidance', ['Scoring Guidance Notes', 'Scoring Guidance']],
  ['canonical_source_foundations', ['Canonical Source Foundations']],
];

const normalizeHeading = text => String(text || '')
  .replace(/[‐‑‒–—―−]/g, '-')
  .replace(/\s*-\s*/g, '-')
  .replace(/\s+/g, ' ')
  .replace(/^\d+(?:\.\d+)*\.?\s+/, '')
  .replace(/\s*[:.]$/, '')
  .trim();

function parseKbSections(text) {
  const lines = String(removeFrontMatter(text) || '')
    .split(/\r?\n/)
    .map(line => line.replace(/\[\/?KB_PDF_PAGE[^\]]*\]/g, '').trim())
    .filter(Boolean);
  const aliases = new Map();
  for (const [key, values] of KB_SECTION_HEADINGS) {
    for (const value of values) aliases.set(normalizeHeading(value).toLowerCase(), key);
  }
  const matches = [];
  const duplicateHeadings = [];
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const key = aliases.get(normalizeHeading(lines[lineIndex]).toLowerCase());
    if (!key) continue;
    if (matches.some(match => match.key === key)) {
      duplicateHeadings.push(key);
      continue;
    }
    matches.push({ key, lineIndex });
  }
  const sections = {};
  matches.forEach((match, index) => {
    const end = matches[index + 1]?.lineIndex ?? lines.length;
    sections[match.key] = lines.slice(match.lineIndex + 1, end).join('\n').trim();
  });
  const headingOrder = new Map(KB_SECTION_HEADINGS.map(([key], index) => [key, index]));
  const outOfOrder = matches.some((match, index) => index > 0
    && headingOrder.get(match.key) < headingOrder.get(matches[index - 1].key));
  return { sections, duplicateHeadings, outOfOrder };
}

export function extractKbSections(text) {
  return parseKbSections(text).sections;
}

export function normalizeDomainName(domainId, value) {
  const expected = DOMAIN_NAMES[domainId];
  const raw = String(value || '').trim();
  if (raw === expected) return expected;
  return raw;
}

export function normalizeCriterionId(value) {
  const raw = String(value || '').trim().toUpperCase();
  const compact = raw
    .replace(/[‐‑‒–—―−]/g, '-')
    .replace(/\s*-\s*/g, '-')
    .replace(/\s+/g, '');
  if (PACK_CRITERION_IDS.has(compact)) return compact;
  const anti = compact.match(/^AP-?(.+)$/);
  if (anti) {
    const antipatternId = `AP-${anti[1]}`;
    if (PACK_CRITERION_IDS.has(antipatternId)) return antipatternId;
  }
  if (PACK_CRITERION_IDS.has(compact.replace(/^AP-/, ''))) return compact.replace(/^AP-/, '');
  return compact;
}

export function normalizeCapabilityId(value) {
  return normalizeCriterionId(value).replace(/^AP-/, '');
}

export function extractJsonFrontMatter(text) {
  const start = text.indexOf('{');
  if (start < 0) {
    throw new Error('front matter JSON opening brace not found');
  }

  let inString = false;
  let escaped = false;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const raw = text.slice(start, i + 1);
        return JSON.parse(raw);
      }
    }
  }

  throw new Error('front matter JSON closing brace not found');
}

export function expectedIdsFromPathname(pathname) {
  if (textLooksLikeFinopsKnowledge(pathname)) return null;
  const filename = String(pathname || '').split('/').pop() || '';
  const match = filename.match(/^([A-Za-z0-9]+) - (.+) - ((?:AP-)?[A-Za-z]+[0-9]+(?:-AP)?)\b/);
  if (!match) return null;
  const domainId = match[1];
  const domainName = String(match[2] || '').trim();
  const rawCriterion = match[3].endsWith('-AP') ? `AP-${match[3].replace(/-AP$/, '')}` : match[3];
  const criterionId = normalizeCriterionId(rawCriterion);
  if (!PACK_DOMAIN_IDS.has(domainId) || PACK_CRITERIA_BY_ID.get(criterionId)?.design_area_id !== domainId) return null;
  if (domainName !== DOMAIN_NAMES[domainId]) return null;
  const capabilityId = criterionId.replace(/^AP-/, '');
  return {
    domainId,
    domainName: DOMAIN_NAMES[domainId],
    criterionId,
    capabilityId,
    stream: criterionId.startsWith('AP-') ? 'antipattern' : 'maturity',
  };
}

export function validateKbMetadata(meta, pathname) {
  const problems = [];
  if (textLooksLikeFinopsKnowledge(pathname, meta?.domain_name, meta?.capability_name, meta?.antipattern_name, meta?.title)) {
    problems.push('FinOps Knowledge Base content is rejected; Landing Zone Assessment must not substitute FinOps documents');
  }
  const expected = expectedIdsFromPathname(pathname);
  if (!expected) {
    problems.push('filename does not match canonical Landing Zone KB pattern');
    return problems;
  }

  if (!meta || typeof meta !== 'object') {
    problems.push('front matter is not an object');
    return problems;
  }
  if (meta.domain_id !== expected.domainId) problems.push(`domain_id=${meta.domain_id} expected=${expected.domainId}`);
  if (normalizeDomainName(expected.domainId, meta.domain_name) !== expected.domainName) problems.push(`domain_name=${meta.domain_name} expected=${expected.domainName}`);
  if (meta.stream !== expected.stream || !STREAMS.has(meta.stream)) problems.push(`stream=${meta.stream} expected=${expected.stream}`);
  if (normalizeCriterionId(meta.criterion_id) !== expected.criterionId) problems.push(`criterion_id=${meta.criterion_id} expected=${expected.criterionId}`);
  if (normalizeCapabilityId(meta.capability_id) !== expected.capabilityId) problems.push(`capability_id=${meta.capability_id} expected=${expected.capabilityId}`);
  if ('streams' in meta) problems.push('legacy streams field is still primary');
  if ('antipattern_id' in meta) problems.push('legacy antipattern_id field is still primary');

  const forbidden = Array.isArray(meta.forbidden_uses) ? meta.forbidden_uses : [];
  for (const use of REQUIRED_FORBIDDEN_USES) {
    if (!forbidden.includes(use)) problems.push(`missing forbidden_uses ${use}`);
  }
  return problems;
}

export function removeFrontMatter(text) {
  const start = text.indexOf('{');
  if (start < 0) return text;
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(i + 1);
    }
  }
  return text;
}

export function firstContentLine(text) {
  return String(text || '')
    .split(/\r?\n/)
    .map(line => line.trim())
    .find(Boolean) || '';
}

export function compactText(text, maxChars = 5000) {
  const compacted = String(text || '')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return compacted.length > maxChars
    ? `${compacted.slice(0, maxChars).trim()}\n[truncated]`
    : compacted;
}

export const STAGE_KB_SECTION_KEYS = Object.freeze({
  forensic_audit: Object.freeze([
    'purpose', 'canonical_definition', 'primary_assessment_questions', 'state_interpretation',
    'detailed_interpretation', 'evidence_requirements', 'strong_evidence_examples',
    'moderate_evidence_examples', 'weak_evidence_examples', 'contradictory_evidence_examples',
    'accepted_evidence_types', 'provider_mapping', 'focus_normalized_interpretation',
    'false_positive_guards', 'validation_questions', 'detection_heuristics',
    'operational_indicators', 'prohibited_inference_rules', 'scoring_guidance',
  ]),
  targeted_rescan: Object.freeze([
    'purpose', 'canonical_definition', 'primary_assessment_questions', 'state_interpretation',
    'detailed_interpretation', 'evidence_requirements', 'strong_evidence_examples',
    'moderate_evidence_examples', 'weak_evidence_examples', 'contradictory_evidence_examples',
    'accepted_evidence_types', 'provider_mapping', 'false_positive_guards',
    'validation_questions', 'detection_heuristics', 'operational_indicators',
    'prohibited_inference_rules', 'scoring_guidance',
  ]),
  evidence_check: Object.freeze([
    'canonical_definition', 'primary_assessment_questions', 'state_interpretation',
    'evidence_requirements', 'accepted_evidence_types', 'strong_evidence_examples',
    'moderate_evidence_examples', 'weak_evidence_examples', 'contradictory_evidence_examples',
    'false_positive_guards', 'validation_questions', 'prohibited_inference_rules',
    'scoring_guidance',
  ]),
  synthesis: Object.freeze([
    'canonical_definition', 'related_capabilities', 'remediation_tactic_notes',
    'risk_notes', 'false_positive_guards', 'prohibited_inference_rules',
  ]),
  roadmap_synthesis: Object.freeze([
    'canonical_definition', 'related_capabilities', 'remediation_tactic_notes',
    'risk_notes', 'false_positive_guards', 'prohibited_inference_rules',
  ]),
  fact_check: Object.freeze([
    'canonical_definition', 'related_capabilities', 'remediation_tactic_notes',
    'risk_notes', 'false_positive_guards', 'prohibited_inference_rules',
  ]),
});

// Deterministically neutralize illustrative examples inside KB rubrics (e.g.,
// sample discount rates, sample account/invoice IDs, or sample credentials)
// so full stage-scoped KB prompts never trigger false packet-egress blocks.
export function sanitizeKbRubricText(value) {
  return String(value || '')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----/gi, '[EXAMPLE_PRIVATE_KEY]')
    .replace(/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '[EXAMPLE_ACCESS_KEY]')
    .replace(/\bgh[pousr]_[A-Z0-9]{20,}\b/gi, '[EXAMPLE_TOKEN]')
    .replace(/\bsk-[A-Z0-9_-]{16,}\b/gi, '[EXAMPLE_TOKEN]')
    .replace(/\bBearer\s+[A-Z0-9._~+\/-]{8,}/gi, '[EXAMPLE_BEARER_TOKEN]')
    .replace(/\b(?:password|passwd|secret|api[_ -]?key|access[_ -]?token|auth[_ -]?token)\s*[:=]\s*\S+/gi, '[EXAMPLE_CREDENTIAL]')
    .replace(/\b(?:negotiated\s+(?:discount\s+)?rates?|discount\s+rate|contract\s+value|edp\s+pricing)\b[^\n]{0,48}(?:[$€£]\s?\d[\d,.]*|\d+(?:\.\d+)?\s*%)/gi, '[EXAMPLE_COMMERCIAL_TERM]')
    .replace(/\b(?:billing\s+account|invoice(?:\s+(?:number|no\.?|id))?)\b\s*(?:number|no\.?|id)?\s*[:#=-]\s*(?!src-\d{3}(?:\b|-))(?=[A-Z0-9_-]*\d)[A-Z0-9][A-Z0-9_-]{4,}/gi, '[EXAMPLE_ACCOUNT_REF]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[EXAMPLE_SSN]')
    .replace(/\bpassport(?:\s+(?:number|no\.?|id))?\s*[:#=-]\s*[A-Z0-9][A-Z0-9_-]{5,}/gi, '[EXAMPLE_ID]')
    .replace(/\b(?:bank|credit\s+card|routing)\s+(?:account\s+)?(?:number|no\.?|id)\s*[:#=-]\s*[A-Z0-9][A-Z0-9 _-]{5,}/gi, '[EXAMPLE_ID]')
    .replace(/\b(?:home|residential)\s+address\s*[:#=-]\s*[^\n]{5,160}/gi, '[EXAMPLE_ADDRESS]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[EXAMPLE_EMAIL]')
    .replace(/(?<![\w.-])(?:\+\d{1,3}[ .-]?)?(?:\(\d{2,4}\)[ .-]?|\d{2,4}[ .-])\d{3}[ .-]\d{4}(?![\w.-])/g, '[EXAMPLE_PHONE]')
    .replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g, '[EXAMPLE_IP]');
}

export function assembleStageKbPackage(documents = [], { stage = 'forensic_audit', batchId, criterionIds } = {}) {
  const sectionKeys = STAGE_KB_SECTION_KEYS[stage] || STAGE_KB_SECTION_KEYS.forensic_audit;
  const criterionFilter = Array.isArray(criterionIds) && criterionIds.length > 0
    ? new Set(criterionIds.map(id => normalizeCriterionId(id)))
    : null;
  const filtered = (documents || [])
    .filter(doc => (!batchId || doc.domain_id === batchId)
      && (!criterionFilter || criterionFilter.has(normalizeCriterionId(doc.criterion_id))))
    .sort((a, b) => `${a.stream}.${a.criterion_id}`.localeCompare(`${b.stream}.${b.criterion_id}`));

  const formattedDocs = filtered.map(doc => {
    const allowed = doc.allowed_uses?.length ? doc.allowed_uses.join(', ') : 'rubric_context';
    const forbidden = doc.forbidden_uses?.length ? doc.forbidden_uses.join(', ') : 'customer_current_state_claim, source_evidence_quote';
    const categories = doc.evidence_categories?.length ? doc.evidence_categories.join(', ') : '(not declared)';
    const docSections = doc.sections || {};
    const blocks = [];
    for (const key of sectionKeys) {
      const value = sanitizeKbRubricText(docSections[key] || '').trim();
      if (!value) continue;
      blocks.push(`[KB_SECTION name="${key}"]\n${value}\n[/KB_SECTION]`);
    }
    const content = blocks.length > 0
      ? blocks.join('\n\n')
      : sanitizeKbRubricText(compactText(doc.body_excerpt || '', Number.POSITIVE_INFINITY));
    return [
      `[${String(doc.stream || 'maturity').toUpperCase()} ${doc.criterion_id}] ${sanitizeKbRubricText(doc.title || doc.criterion_id)}`,
      `Domain: ${doc.domain_id} ${doc.domain_name}`,
      `Capability: ${doc.capability_id}`,
      `Evidence categories: ${categories}`,
      `Allowed uses: ${allowed}`,
      `Forbidden uses: ${forbidden}`,
      `Stage sections (${stage}):`,
      content,
    ].join('\n');
  });

  return {
    stage,
    documentCount: filtered.length,
    text: formattedDocs.join('\n\n---\n\n'),
  };
}

export function sanitizeKbDocument({
  pathname,
  url,
  downloadUrl,
  size,
  uploadedAt,
  text,
  sectionText,
  pdfSha256,
  extractedTextSha256,
  extraction = {},
}) {
  const meta = extractJsonFrontMatter(text);
  const problems = validateKbMetadata(meta, pathname);
  if (problems.length > 0) {
    throw new Error(problems.join('; '));
  }
  const body = sanitizeKbRubricText(compactText(removeFrontMatter(text), Number.POSITIVE_INFINITY));
  const sectionResult = parseKbSections(sectionText || text);
  const sections = Object.fromEntries(
    Object.entries(sectionResult.sections).map(([key, val]) => [key, sanitizeKbRubricText(val)])
  );
  const expected = expectedIdsFromPathname(pathname);
  return {
    pathname,
    url,
    downloadUrl,
    size,
    uploadedAt,
    pdf_sha256: pdfSha256,
    extracted_text_sha256: extractedTextSha256,
    kb_id: meta.kb_id,
    version: meta.version,
    domain_id: meta.domain_id,
    domain_name: expected?.domainName || normalizeDomainName(meta.domain_id, meta.domain_name),
    stream: meta.stream,
    criterion_id: expected?.criterionId || normalizeCriterionId(meta.criterion_id),
    capability_id: expected?.capabilityId || normalizeCapabilityId(meta.capability_id),
    title: meta.capability_name || meta.antipattern_name || firstContentLine(body) || expected?.criterionId || pathname,
    evidence_categories: Array.isArray(meta.evidence_categories) ? meta.evidence_categories : [],
    allowed_uses: Array.isArray(meta.allowed_uses) ? meta.allowed_uses : [],
    forbidden_uses: Array.isArray(meta.forbidden_uses) ? meta.forbidden_uses : [],
    legacy_ids: Array.isArray(meta.legacy_ids) ? meta.legacy_ids : [],
    extraction: {
      total_pages: extraction.totalPages,
      processed_pages: extraction.processedPages,
      sparse_pages: Array.isArray(extraction.sparsePages) ? extraction.sparsePages : [],
      page_limit_reached: Boolean(extraction.pageLimitReached),
      section_count: Object.keys(sections).length,
      duplicate_section_headings: sectionResult.duplicateHeadings,
      section_order_valid: !sectionResult.outOfOrder,
    },
    sections,
    body_excerpt: body,
  };
}

export function buildKbStatus(documents, failures, source, prefix) {
  const domains = {};
  for (const doc of documents) {
    const key = doc.domain_id || '?';
    domains[key] = (domains[key] || 0) + 1;
  }
  const pageLimitCount = documents.filter(doc => doc.extraction?.page_limit_reached).length;
  const sparsePageCount = documents.reduce((sum, doc) => sum + (doc.extraction?.sparse_pages?.length || 0), 0);
  const sectionedDocumentCount = documents.filter(doc => (doc.extraction?.section_count || 0) > 0).length;
  const duplicateSectionHeadingCount = documents.reduce(
    (sum, doc) => sum + (doc.extraction?.duplicate_section_headings?.length || 0), 0
  );
  const invalidSectionOrderDocumentCount = documents.filter(
    doc => doc.extraction?.section_order_valid === false
  ).length;
  const expectedDocumentKeys = EXPECTED_KNOWLEDGE_DOCUMENT_KEYS;
  const actualDocumentKeys = documents.map(doc => `${doc.stream}:${doc.criterion_id}`);
  const uniqueDocumentKeys = new Set(actualDocumentKeys);
  const missingExpectedDocumentCount = [...expectedDocumentKeys]
    .filter(key => !uniqueDocumentKeys.has(key)).length;
  const unexpectedDocumentCount = [...uniqueDocumentKeys]
    .filter(key => !expectedDocumentKeys.has(key)).length;
  const duplicateDocumentCount = actualDocumentKeys.length - uniqueDocumentKeys.size;
  return {
    source,
    prefix,
    ...landingZoneKbPackMetadata(),
    document_count: documents.length,
    failure_count: failures.length,
    domains,
    delivery: {
      sectioned_document_count: sectionedDocumentCount,
      page_limit_document_count: pageLimitCount,
      sparse_page_count: sparsePageCount,
      duplicate_section_heading_count: duplicateSectionHeadingCount,
      invalid_section_order_document_count: invalidSectionOrderDocumentCount,
      missing_expected_document_count: missingExpectedDocumentCount,
      unexpected_document_count: unexpectedDocumentCount,
      duplicate_document_count: duplicateDocumentCount,
      shadow_ready: documents.length > 0
        && failures.length === 0
        && pageLimitCount === 0
        && sectionedDocumentCount === documents.length
        && duplicateSectionHeadingCount === 0
        && invalidSectionOrderDocumentCount === 0
        && missingExpectedDocumentCount === 0
        && unexpectedDocumentCount === 0
        && duplicateDocumentCount === 0,
    },
    loaded_at: new Date().toISOString(),
  };
}

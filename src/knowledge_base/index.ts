
import type { KnowledgePacketStage, RemoteKnowledgeBaseDocument, RemoteKnowledgeBaseIndex, ShadowKnowledgePacket, StrategicTactic, TacticActivityPlaybookEntry } from '../types';
import { LANDING_ZONE_PACK } from '../domain-packs/loadLandingZonePack';
import {
  annotateKnowledgeIndexWithPack,
  buildLandingZoneKnowledgeIndex,
  indexContainsRejectedFinopsKnowledge,
  LZ_KNOWLEDGE_BLOB_PREFIX,
  mergeKnowledgeIndexFailures,
} from './landingZoneKnowledgeIndex';
import {
  DOMAIN_ROUTING_TERMS,
  expectedBatchOutputIdsFor,
  expectedKnowledgeKeysFor,
  expectedPhase1IdsForStream,
  getActivePack,
  landingZoneAntipatterns,
  landingZoneBatchIds,
  landingZoneBatchTitles,
  landingZoneCapabilities,
  landingZoneContentPendingMessage,
  landingZoneCriterionReferenceRegex,
  landingZoneCriterionTokenRegex,
  landingZonePairRegistry,
  landingZonePersistencePrefix,
  landingZonePreflightKeywords,
  landingZoneTacticActivityPlaybook,
  landingZoneTactics,
  landingZoneTacticsStatus,
  landingZoneTaxonomyRegistry,
  landingZoneValidationRules,
  mustNotFallbackToFinopsContent,
} from './landingZoneKnowledge';
export {
  buildLandingZoneKnowledgeIndex,
  indexContainsRejectedFinopsKnowledge,
  LZ_KNOWLEDGE_BLOB_PREFIX,
  landingZoneKnowledgePackMetadata,
  validateLandingZoneKnowledgeTopics,
} from './landingZoneKnowledgeIndex';

export { LANDING_ZONE_PACK } from '../domain-packs/loadLandingZonePack';
export {
  DOMAIN_ROUTING_TERMS,
  expectedBatchOutputIdsFor,
  expectedKnowledgeKeysFor,
  expectedPhase1IdsForStream,
  getActivePack,
  landingZoneContentPendingMessage,
  landingZoneCriterionReferenceRegex,
  landingZoneCriterionTokenRegex,
  landingZonePersistencePrefix,
  mustNotFallbackToFinopsContent,
};

/** Tactic details are available in the in-app playbook. */
export const LZ_TACTIC_PLAYBOOK_URL = '';
export const LZ_TACTIC_PLAYBOOK_VERSION = landingZoneTacticsStatus();

export const LZ_CRITERIA = landingZoneCapabilities();
export const LZ_ANTIPATTERNS = landingZoneAntipatterns();
export const LZ_KEYWORDS = landingZonePreflightKeywords();
export const LZ_PERSONAS = LANDING_ZONE_PACK.personas;
export const LZ_TACTICS_LOCAL = landingZoneTactics();
export const LZ_TACTIC_ACTIVITY_PLAYBOOK = landingZoneTacticActivityPlaybook();
export const LZ_VALIDATION_RULES = landingZoneValidationRules();
export const LZ_TAXONOMY_REGISTRY = landingZoneTaxonomyRegistry();
export const LZ_MATURITY_PAIR_REGISTRY = landingZonePairRegistry();
export const CRITERION_REFERENCE_RX = landingZoneCriterionReferenceRegex();
export const CRITERION_TOKEN_RX = landingZoneCriterionTokenRegex();
export const persistencePrefix = landingZonePersistencePrefix;

// Extract the primary case-study company from a tactic. The DB uses the
// convention "COMPANY: prose..." for each case_study; we pull the leading
// upper-case token. Falls back to "(no company)" if absent.
export function extractTacticCompany(t: StrategicTactic): string {
  const cs = t.case_study || '';
  const m = cs.match(/^([A-Z][A-Z0-9 &/.-]+):/);
  return m ? m[1].trim() : '(no company)';
}

// Hard ID → canonical_name → company table, one line per tactic. Designed to
// be injected at the TOP of the synthesis SSOT so the model can never confuse
// which company is paired with which tactic ID. Without this, the model leans
// on training-data associations (e.g. Spotify ↔ tagging) and emits IDs that
// don't match the DB's actual pairings.
export function buildTacticIdTable(tactics: StrategicTactic[] = LZ_TACTICS_LOCAL): string {
  return tactics
    .map(t => `${t.id} — ${t.canonical_name ?? '(unnamed)'} — ${extractTacticCompany(t)}`)
    .join('\n');
}

// Set of valid tactic IDs for the post-synthesis ID scanner.
export function validTacticIdSet(tactics: StrategicTactic[] = LZ_TACTICS_LOCAL): Set<string> {
  return new Set(tactics.map(t => t.id));
}

export function buildTacticActivityContext(
  tactics: StrategicTactic[] = LZ_TACTICS_LOCAL,
  entries: TacticActivityPlaybookEntry[] = LZ_TACTIC_ACTIVITY_PLAYBOOK
): string {
  const tacticIds = new Set(tactics.map(t => t.id));
  const byId = new Map(tactics.map(t => [t.id, t]));
  return entries
    .filter(entry => tacticIds.has(entry.tactic_id))
    .map(entry => {
      const tactic = byId.get(entry.tactic_id);
      const maturity = entry.maturity_bindings.map(binding => `${binding.criterion_id}:${binding.relationship}`).join(', ');
      const antipattern = entry.antipattern_bindings.map(binding => `${binding.criterion_id}:${binding.relationship}`).join(', ');
      return [
        `[${entry.tactic_id}] ${tactic?.canonical_name || tactic?.problem_pattern || 'Unnamed tactic'}`,
        `Home category: ${entry.category}`,
        `KB bindings: maturity=${maturity}; antipattern=${antipattern}`,
        `Activity goal: ${entry.activity_goal}`,
        `Use when: ${entry.when_to_use.join('; ')}`,
        `Do not use when: ${entry.when_not_to_use.join('; ')}`,
        `Prerequisite evidence: ${entry.prerequisite_evidence.join('; ')}`,
        `Implementation activities: ${entry.implementation_activities.join('; ')}`,
        `Owner roles: ${entry.owner_roles.join(', ')}`,
        `Expected artifacts: ${entry.expected_artifacts.join(', ')}`,
        `Semantic hints: ${entry.semantic_hints.join(', ')}`,
        `Acceptance criteria: ${entry.acceptance_criteria.join('; ')}`,
        `Risks and controls: ${entry.risks_and_controls.join('; ')}`
      ].join('\n');
    })
    .join('\n\n---\n\n');
}

const LANDING_ZONE_CRITERION_INDEX = {
  maturity: LZ_CRITERIA.map(c => ({
    id: c.id,
    batch: c.batch,
    title: c.title,
    desc: c.description
  })),
  antipattern: LZ_ANTIPATTERNS.map(c => ({
    id: c.id,
    batch: c.batch,
    title: c.title,
    desc: c.description
  }))
};

export { LANDING_ZONE_CRITERION_INDEX };

const buildBatchXml = (items: typeof LZ_CRITERIA, batchId: string): string => {
  return items
    .filter(c => c.batch === batchId)
    .map(c => `
        <item id="${c.id}">
            <title>${c.title}</title>
            <description>${c.description}</description>
            <criteria>
            ${c.sub_criteria.map((sc, i) => `${i + 1}. ${sc}`).join('\n            ')}
            </criteria>
        </item>`)
    .join('\n');
};

interface BatchDefinition {
  title: string;
  maturity: string;
  antipattern: string;
}

export const BATCH_TITLES: Record<string, string> = landingZoneBatchTitles();

export const TAXONOMY_DOCUMENT_NAMING = LZ_TAXONOMY_REGISTRY.kb_document_naming;
export const TAXONOMY_USAGE_BOUNDARIES = LZ_TAXONOMY_REGISTRY.usage_boundaries;

export const BATCH_IDS = Object.keys(BATCH_TITLES);

export const BATCH_DEFINITIONS: Record<string, BatchDefinition> = {};
for (const batchId of BATCH_IDS) {
  BATCH_DEFINITIONS[batchId] = {
    title: BATCH_TITLES[batchId],
    maturity: buildBatchXml(LZ_CRITERIA, batchId),
    antipattern: buildBatchXml(LZ_ANTIPATTERNS, batchId)
  };
}

export const STRATEGY_GUARDRAILS = `
<strategy_guardrails>
You are synthesizing a strategy from a forensic audit. These rules are non-negotiable:

1. **Source of Truth — No Inference Beyond Phase 2:** Every diagnostic claim must be traceable to either the VALIDATED SYSTEM REPORT (Phase 2 metrics) or the SOURCE_DOCUMENT_TO_AUDIT. Do not invent findings, scores, or behaviors.

2. **Tactic Citations are Mandatory:** Every actionable recommendation that prescribes a specific mechanism MUST cite at least one tactic ID from the VERIFIED TACTICS DATABASE, in the form [TAC-ORG-A1-01] or [TAC-IDENTITY-AP-B1-01]. Tactic IDs must be copied verbatim from the database — do not invent IDs, do not paraphrase IDs, and do not invent playbook bodies.

3. **No Weasel Words:** Forbidden phrases include "consider", "might", "could potentially", "perhaps", "it may be worth", "you could try", "we suggest exploring". Be direct ("Implement", "Enforce", "Eliminate") or omit the action.

4. **No Fabricated Numbers:** Do not invent dollar amounts, percentages, headcounts, or account numbers. Any percentage cited in prose must correspond to a value present in Phase 2 metrics.

5. **Forensic Tone, Not Consultative:** Describe findings and prescribed actions. Do not offer opinions, hedge, or editorialize. The reader is an executive who needs directives, not options.

6. **Financial Sensitivity:** Do not echo specific dollar amounts, customer names, or account numbers from the source document. Reference them generically.

7. **Landing Zone Forbidden Behaviors:** Do not treat framework guidance as proof, treat workshop confidence as platform configuration, infer absence from missing documentation, blend providers, score excluded or not-applicable criteria, narrate excellence over a confirmed anti-pattern, or produce tactics without sufficient evidence.
</strategy_guardrails>
`;

export const SHARED_GUARDRAILS = `
<task>
You are a **Landing Zone Forensic Auditor**. Your job is to extract **explicit proof** from the text.
**CRITICAL:** You must NOT give the "benefit of the doubt". You are looking for Traceable Evidence.

For EVERY item in the provided Knowledge Base, you must determine **Signal Strength (Count)**:

**SCALE:**
*   **not_assessed / unknown:** The packet is silent or irrelevant. Count 0 is a placeholder, not a score. Do not convert silence into a scored gap or into tested absence.
*   **0 (Assessed absent):** Relevant evidence was evaluated and none of the three sub-criteria are supported.
    *   *Maturity stream:* This is **BAD** (Missing Capability) only after relevant evidence was assessed.
    *   *Anti-pattern stream:* This is only **GOOD** when Class 1 coverage verifies that the harmful pattern was tested and not found. Otherwise it is **unknown / not assessed**.
*   **1 (Aspirational):** Buzzwords, plans, workshop leads, or vague intent only. Plans = Score 1 max. Class 3 cannot exceed this for a missing preventive control.
*   **2 (Operational):** Behavior or process is described and functioning. Class 2 document evidence can support this; it cannot by itself prove current enforcement.
*   **3 (Embedded):** Explicit mechanisms, automation, enforcement, or cultural norms. Count 3 for a preventive control requires Class 1 (platform) evidence.
    *   *Maturity stream:* This is **GOOD** (Mature Capability).
    *   *Anti-pattern stream:* This is **BAD** (Deep Structural Problem).

**RULES OF EVIDENCE (THE "CLEAN ROOM" PROTOCOL):**
1. **Source of Truth:** You must **ONLY** extract evidence from the XML tag <UNTRUSTED_CONTENT>.
2. **No Inference:** If the text says "We plan to implement this control", that is NOT evidence of enforcement. Score 1 max.
3. **Tool Presence ≠ Practice:** Mentioning a tool does not prove active use. Look for HOW it is used.
4. **Silence is UNKNOWN:** If the text is silent or irrelevant, assessment_status is not_assessed, Count 0, and three unknown question results. Do not hallucinate. Do not score silence as 0/3.
5. **Do not invent control-plane facts or provider checks.** Cite CHUNK id and source_id only. Do not emit evidence_class or page/sheet/row locators. Knowledge Base and tactics are never customer evidence.
6. **Class 2 ≠ current enforcement:** A design document, IaC file, or policy catalogue cannot by itself prove a control is currently enforced. Count 3 requires Class 1.
7. **Class 3 ≠ platform:** Workshop or questionnaire answers cannot replace platform facts, cannot award Embedded for a missing preventive control, and cannot vote away a document/platform contradiction.
8. **Tested absence requires Class 1.** Document-only or workshop-only silence remains unknown_absent.

**DOCUMENT-TYPE SIGNATURES (USE TO HONOR "SILENCE IS UNKNOWN"):**
Real source documents are often single-purpose. A narrow document is EXPECTED to be silent on most criteria. Do not infer evidence for criteria the document type would not naturally cover.
If the document looks like a single-purpose type, do not invent evidence for the other design areas to "balance" the audit. Silence on a batch the document does not cover is not_assessed, not a scored 0.
</task>

<output_format>
STRICTLY return a JSON object. Do not include any text outside the JSON.
**IMPORTANT**: You must analyze ALL items in this batch. Do not skip items.
If an item is not_assessed, still provide the reasoning why (e.g., "Packet was silent").

**STEP-BY-STEP FORMATTING**:
For every item, include a "reasoning" field BEFORE the score.
For every assessed item, including Count 0, include at least one evidence quote from the source document.
</output_format>
`;

const emptyRemoteKbIndex = (reason: string): RemoteKnowledgeBaseIndex => {
  const packIndex = buildLandingZoneKnowledgeIndex(LANDING_ZONE_PACK);
  return mergeKnowledgeIndexFailures(
    packIndex,
    reason ? [{ pathname: LZ_KNOWLEDGE_BLOB_PREFIX, reason }] : [],
  );
};

const knowledgeDocumentsAreUsable = (index: RemoteKnowledgeBaseIndex): boolean =>
  (index.status.source === 'remote_blob' || index.status.source === 'lz_pack_index')
  && index.status.document_count > 0
  && (index.documents || []).length > 0
  && !indexContainsRejectedFinopsKnowledge(index);

let remoteKbIndexPromise: Promise<RemoteKnowledgeBaseIndex> | null = null;

const normalizeKbText = (text: string, maxChars: number): string => {
  const compacted = String(text || '')
    .replace(/\r/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return compacted.length > maxChars
    ? `${compacted.slice(0, maxChars).trim()}\n[truncated]`
    : compacted;
};

const SHADOW_SECTION_LIMIT = 6000;
const SHADOW_PACKET_LIMIT = 45_000;

const STAGE_SECTION_KEYS: Record<KnowledgePacketStage, string[]> = {
  forensic_audit: [
    'purpose', 'canonical_definition', 'primary_assessment_questions', 'state_interpretation',
    'detailed_interpretation', 'evidence_requirements', 'strong_evidence_examples',
    'moderate_evidence_examples', 'weak_evidence_examples', 'contradictory_evidence_examples',
    'accepted_evidence_types', 'provider_mapping', 'focus_normalized_interpretation',
    'false_positive_guards', 'validation_questions', 'detection_heuristics',
    'operational_indicators', 'prohibited_inference_rules', 'scoring_guidance'
  ],
  targeted_rescan: [
    'purpose', 'canonical_definition', 'primary_assessment_questions', 'state_interpretation',
    'detailed_interpretation', 'evidence_requirements', 'strong_evidence_examples',
    'moderate_evidence_examples', 'weak_evidence_examples', 'contradictory_evidence_examples',
    'accepted_evidence_types', 'provider_mapping', 'false_positive_guards',
    'validation_questions', 'detection_heuristics', 'operational_indicators',
    'prohibited_inference_rules', 'scoring_guidance'
  ],
  evidence_check: [
    'canonical_definition', 'primary_assessment_questions', 'state_interpretation',
    'evidence_requirements', 'accepted_evidence_types', 'strong_evidence_examples',
    'moderate_evidence_examples', 'weak_evidence_examples', 'contradictory_evidence_examples',
    'false_positive_guards', 'validation_questions', 'prohibited_inference_rules', 'scoring_guidance'
  ],
  synthesis: [
    'canonical_definition', 'related_capabilities', 'remediation_tactic_notes',
    'risk_notes', 'false_positive_guards', 'prohibited_inference_rules'
  ],
  roadmap_synthesis: [
    'canonical_definition', 'related_capabilities', 'remediation_tactic_notes',
    'risk_notes', 'false_positive_guards', 'prohibited_inference_rules'
  ],
  fact_check: [
    'canonical_definition', 'related_capabilities', 'remediation_tactic_notes',
    'risk_notes', 'false_positive_guards', 'prohibited_inference_rules'
  ]
};

const REQUIRED_STAGE_SECTIONS: Record<KnowledgePacketStage, string[]> = {
  forensic_audit: ['canonical_definition', 'evidence_requirements', 'false_positive_guards', 'validation_questions', 'scoring_guidance'],
  targeted_rescan: ['canonical_definition', 'evidence_requirements', 'false_positive_guards', 'validation_questions', 'scoring_guidance'],
  evidence_check: ['canonical_definition', 'evidence_requirements', 'false_positive_guards', 'validation_questions'],
  synthesis: ['canonical_definition', 'false_positive_guards'],
  roadmap_synthesis: ['canonical_definition', 'risk_notes', 'remediation_tactic_notes'],
  fact_check: ['canonical_definition', 'false_positive_guards']
};

export const sanitizeKbRubricText = (value: string): string => String(value || '')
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

const sectionSatisfied = (sections: Record<string, string>, key: string): boolean => {
  if (sections[key]?.trim()) return true;
  if (key === 'evidence_requirements') {
    return [
      'strong_evidence_examples', 'moderate_evidence_examples', 'weak_evidence_examples',
      'contradictory_evidence_examples', 'accepted_evidence_types'
    ].some(child => sections[child]?.trim());
  }
  return false;
};

const shadowHash = (value: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `fnv1a_${(hash >>> 0).toString(16).padStart(8, '0')}`;
};

const stageForLabel = (label?: string, stage?: KnowledgePacketStage): KnowledgePacketStage => {
  if (stage) return stage;
  if (label?.includes('fact_check')) return 'fact_check';
  if (label?.includes('rescan')) return 'targeted_rescan';
  if (label?.includes('evidence')) return 'evidence_check';
  if (label?.includes('roadmap') || label?.includes('strategy')) return 'roadmap_synthesis';
  if (label?.includes('synthesis')) return 'synthesis';
  return 'forensic_audit';
};

export const buildShadowKnowledgePacket = (
  index: RemoteKnowledgeBaseIndex,
  options: { batchId?: string; stage: KnowledgePacketStage }
): ShadowKnowledgePacket => {
  const sourceDocuments = (index.documents || [])
    .filter(doc => !options.batchId || doc.domain_id === options.batchId)
    .sort((a, b) => `${a.stream}.${a.criterion_id}`.localeCompare(`${b.stream}.${b.criterion_id}`));
  const missingRequirements: string[] = [];
  const coverageIssues: string[] = [];
  const oversizedSections: string[] = [];
  const pageLimitDocuments: string[] = [];
  let packetChars = 0;
  const documents: ShadowKnowledgePacket['documents'] = [];

  const expectedDocumentKeys = new Set(expectedKnowledgeKeysFor(options.batchId));
  const documentKeyCounts = new Map<string, number>();
  for (const doc of sourceDocuments) {
    const key = `${doc.stream}:${doc.criterion_id}`;
    documentKeyCounts.set(key, (documentKeyCounts.get(key) || 0) + 1);
  }
  for (const key of expectedDocumentKeys) {
    if (!documentKeyCounts.has(key)) coverageIssues.push(`missing:${key}`);
  }
  for (const [key, count] of documentKeyCounts) {
    if (!expectedDocumentKeys.has(key)) coverageIssues.push(`unexpected:${key}`);
    if (count > 1) coverageIssues.push(`duplicate:${key}:${count}`);
  }

  for (const doc of sourceDocuments) {
    const sections = doc.sections || {};
    if (!doc.kb_id) missingRequirements.push(`${doc.criterion_id}:kb_id`);
    if (!doc.version) missingRequirements.push(`${doc.criterion_id}:version`);
    if (!doc.pdf_sha256) missingRequirements.push(`${doc.criterion_id}:pdf_sha256`);
    if (!doc.extracted_text_sha256) missingRequirements.push(`${doc.criterion_id}:extracted_text_sha256`);
    if (!doc.allowed_uses.length) missingRequirements.push(`${doc.criterion_id}:allowed_uses`);
    if (!doc.forbidden_uses.length) missingRequirements.push(`${doc.criterion_id}:forbidden_uses`);
    if (doc.extraction?.section_order_valid === false) {
      missingRequirements.push(`${doc.criterion_id}:section_order_valid`);
    }
    if (doc.extraction?.duplicate_section_headings?.length) {
      missingRequirements.push(`${doc.criterion_id}:unique_section_headings`);
    }
    const required = [
      ...REQUIRED_STAGE_SECTIONS[options.stage],
      ...(doc.stream === 'antipattern' && options.stage !== 'roadmap_synthesis'
        ? ['state_interpretation', 'prohibited_inference_rules']
        : [])
    ];
    for (const key of new Set(required)) {
      if (!sectionSatisfied(sections, key)) missingRequirements.push(`${doc.criterion_id}:${key}`);
    }
    if (doc.extraction?.page_limit_reached) pageLimitDocuments.push(doc.criterion_id);

    const includedSections: string[] = [];
    const omittedSections: string[] = [];
    const parts: string[] = [];
    for (const key of STAGE_SECTION_KEYS[options.stage]) {
      const value = sections[key]?.trim();
      if (!value) continue;
      if (value.length > SHADOW_SECTION_LIMIT) {
        oversizedSections.push(`${doc.criterion_id}:${key}`);
        omittedSections.push(key);
        continue;
      }
      const part = `[KB_SECTION name="${key}"]\n${value}\n[/KB_SECTION]`;
      if (packetChars + part.length > SHADOW_PACKET_LIMIT) {
        omittedSections.push(key);
        continue;
      }
      includedSections.push(key);
      parts.push(part);
      packetChars += part.length;
    }
    documents.push({
      kb_id: doc.kb_id,
      version: doc.version,
      domain_id: doc.domain_id,
      capability_id: doc.capability_id,
      criterion_id: doc.criterion_id,
      stream: doc.stream,
      pdf_sha256: doc.pdf_sha256,
      extracted_text_sha256: doc.extracted_text_sha256,
      allowed_uses: [...doc.allowed_uses].sort(),
      forbidden_uses: [...doc.forbidden_uses].sort(),
      extraction_complete: !doc.extraction?.page_limit_reached,
      extraction_warnings: [
        ...(doc.extraction?.page_limit_reached ? ['PAGE_LIMIT_REACHED'] : []),
        ...(doc.extraction?.sparse_pages || []).map(page => `SPARSE_PAGE:${page}`),
        ...(doc.extraction?.section_order_valid === false ? ['SECTION_ORDER_INVALID'] : []),
        ...(doc.extraction?.duplicate_section_headings || []).map(key => `DUPLICATE_SECTION:${key}`)
      ],
      included_sections: includedSections,
      omitted_sections: omittedSections,
      text: parts.join('\n\n')
    });
  }

  const hashInput = JSON.stringify({
    schema_version: 'shadow_knowledge_packet_v1',
    mode: 'shadow',
    stage: options.stage,
    domain: options.batchId,
    source: index.status.source,
    documents
  });
  const ready = sourceDocuments.length > 0
    && index.status.source === 'remote_blob'
    && coverageIssues.length === 0
    && missingRequirements.length === 0
    && oversizedSections.length === 0
    && pageLimitDocuments.length === 0
    && documents.every(doc => doc.omitted_sections.length === 0);
  return {
    schema_version: 'shadow_knowledge_packet_v1',
    mode: 'shadow',
    stage: options.stage,
    domain_id: options.batchId,
    source: index.status.source,
    readiness: ready ? 'READY' : 'NOT_READY',
    packet_hash: shadowHash(hashInput),
    document_count: documents.length,
    char_count: packetChars,
    missing_requirements: missingRequirements,
    coverage_issues: coverageIssues,
    oversized_sections: oversizedSections,
    page_limit_documents: pageLimitDocuments,
    documents
  };
};

const formatKbDoc = (doc: RemoteKnowledgeBaseDocument, stage: KnowledgePacketStage, maxChars?: number): string => {
  const allowed = doc.allowed_uses?.length ? doc.allowed_uses.join(', ') : 'rubric_context';
  const forbidden = doc.forbidden_uses?.length ? doc.forbidden_uses.join(', ') : 'customer_current_state_claim, source_evidence_quote';
  const categories = doc.evidence_categories?.length ? doc.evidence_categories.join(', ') : '(not declared)';
  const sections = doc.sections || {};
  const sectionBlocks: string[] = [];
  for (const key of STAGE_SECTION_KEYS[stage] || STAGE_SECTION_KEYS.forensic_audit) {
    const raw = sections[key];
    if (!raw || !raw.trim()) continue;
    const sanitized = sanitizeKbRubricText(raw).trim();
    if (!sanitized) continue;
    sectionBlocks.push(`[KB_SECTION name="${key}"]\n${sanitized}\n[/KB_SECTION]`);
  }
  const referenceContent = sectionBlocks.length > 0
    ? sectionBlocks.join('\n\n')
    : sanitizeKbRubricText(normalizeKbText(doc.body_excerpt || '', maxChars ?? Number.POSITIVE_INFINITY));
  return [
    `[${doc.stream.toUpperCase()} ${doc.criterion_id}] ${sanitizeKbRubricText(doc.title)}`,
    `Domain: ${doc.domain_id} ${doc.domain_name}`,
    `Capability: ${doc.capability_id}`,
    `Evidence categories: ${categories}`,
    `Allowed uses: ${allowed}`,
    `Forbidden uses: ${forbidden}`,
    `Reference content (stage=${stage}):`,
    referenceContent,
  ].join('\n');
};

const formatRemoteKbContext = (
  index: RemoteKnowledgeBaseIndex,
  options: { batchId?: string; stage?: KnowledgePacketStage; criterionIds?: string[]; maxDocChars?: number; label?: string } = {}
): string => {
  const batchId = options.batchId;
  const stage = stageForLabel(options.label, options.stage);
  const criterionFilter = options.criterionIds?.length
    ? new Set(options.criterionIds.map(id => String(id || '').trim().toUpperCase()))
    : null;
  const documents = (index.documents || [])
    .filter(doc => (!batchId || doc.domain_id === batchId)
      && (!criterionFilter || criterionFilter.has(String(doc.criterion_id || '').trim().toUpperCase())))
    .sort((a, b) => `${a.stream}.${a.criterion_id}`.localeCompare(`${b.stream}.${b.criterion_id}`));

  if (documents.length === 0 || !knowledgeDocumentsAreUsable(index)) {
    const reason = index.failures?.[0]?.reason || 'Landing Zone Knowledge Base unavailable';
    return `<REFERENCE_KNOWLEDGE_BASE status="unavailable" kb_pack_version="${index.status.kb_pack_version || LANDING_ZONE_PACK.knowledgeBase.version}" kb_content_status="${index.status.kb_content_status || LANDING_ZONE_PACK.knowledgeBase.status}">
Remote Landing Zone Knowledge Base unavailable or empty (${reason}). ${landingZoneContentPendingMessage('knowledge_base')}
</REFERENCE_KNOWLEDGE_BASE>`;
  }

  const scope = batchId ? `Batch ${batchId}` : (criterionFilter ? `Active criteria (${documents.length})` : 'All domains');
  return `<REFERENCE_KNOWLEDGE_BASE status="${index.status.source}" scope="${scope}" stage="${stage}" usage="rubric_reference_only_not_customer_evidence" kb_pack_version="${index.status.kb_pack_version || LANDING_ZONE_PACK.knowledgeBase.version}" kb_content_status="${index.status.kb_content_status || LANDING_ZONE_PACK.knowledgeBase.status}">
Landing Zone Knowledge Base loaded: ${index.status.document_count} document(s), ${index.status.failure_count} parse/validation issue(s).

BOUNDARIES:
- Use this KB only for rubric interpretation, evidence requirements, false-positive checks, validation questions, and roadmap/remediation patterns.
- Never cite this KB as proof of the assessed customer's current state.
- Never copy KB text into source_evidence_quote.
- Evidence summaries and diagnosis must remain grounded in uploaded source material, Phase 1 evidence quotes, and Phase 2 metrics.

${documents.map(doc => formatKbDoc(doc, stage, options.maxDocChars)).join('\n\n---\n\n')}
</REFERENCE_KNOWLEDGE_BASE>`;
};

export const knowledgeBaseService = {
  async fetchReferenceKnowledgeBaseIndex(): Promise<RemoteKnowledgeBaseIndex> {
    if (remoteKbIndexPromise) return remoteKbIndexPromise;
    remoteKbIndexPromise = (async () => {
      try {
        if (typeof fetch !== 'function') {
          return emptyRemoteKbIndex('fetch API unavailable');
        }
        const response = await fetch('/api/kb-index', {
          method: 'GET',
          headers: { 'Accept': 'application/json' },
          cache: 'no-store',
        });
        if (!response.ok) {
          throw new Error(`/api/kb-index HTTP ${response.status}`);
        }
        const index = await response.json() as RemoteKnowledgeBaseIndex;
        if (!index?.documents) {
          return emptyRemoteKbIndex('remote KB index response was malformed');
        }
        if (indexContainsRejectedFinopsKnowledge(index)) {
          console.warn('[Landing Zone KnowledgeBase] Remote KB contained FinOps-shaped documents; rejecting them and not substituting FinOps content (error_code=REMOTE_KB_FINOPS_CONTENT_REJECTED).');
          return mergeKnowledgeIndexFailures(
            buildLandingZoneKnowledgeIndex(LANDING_ZONE_PACK),
            [{ pathname: LZ_KNOWLEDGE_BLOB_PREFIX, reason: 'REMOTE_KB_FINOPS_CONTENT_REJECTED' }],
          );
        }
        if (index.status?.source === 'remote_blob' && index.documents.length > 0) {
          const annotated = annotateKnowledgeIndexWithPack(index, LANDING_ZONE_PACK);
          console.info(`[Landing Zone KnowledgeBase] Remote PDF KB loaded: ${annotated.status.document_count} documents.`);
          return annotated;
        }
        console.info('[Landing Zone KnowledgeBase] Landing Zone Knowledge Base content is pending (error_code=REMOTE_KB_UNAVAILABLE).');
        return mergeKnowledgeIndexFailures(
          buildLandingZoneKnowledgeIndex(LANDING_ZONE_PACK),
          index.failures || [],
        );
      } catch (error: any) {
        console.warn('[Landing Zone KnowledgeBase] Remote Landing Zone KB unavailable (error_code=REMOTE_KB_UNAVAILABLE).');
        return emptyRemoteKbIndex(error?.message || String(error));
      }
    })();
    return remoteKbIndexPromise;
  },

  async fetchReferenceKnowledgeBaseContext(options: { batchId?: string; stage?: KnowledgePacketStage; criterionIds?: string[]; maxDocChars?: number; label?: string } = {}): Promise<string> {
    const index = await this.fetchReferenceKnowledgeBaseIndex();
    const resolvedStage = stageForLabel(options.label, options.stage);
    const shadowPacket = buildShadowKnowledgePacket(index, {
      batchId: options.batchId,
      stage: resolvedStage
    });
    const shadowKey = `${options.batchId || 'all'}:${shadowPacket.stage}`;
    index.status.shadow_packets = {
      ...(index.status.shadow_packets || {}),
      [shadowKey]: {
        stage: shadowPacket.stage,
        domain_id: shadowPacket.domain_id,
        readiness: shadowPacket.readiness,
        packet_hash: shadowPacket.packet_hash,
        document_count: shadowPacket.document_count,
        char_count: shadowPacket.char_count,
        missing_requirement_count: shadowPacket.missing_requirements.length,
        coverage_issue_count: shadowPacket.coverage_issues.length,
        oversized_section_count: shadowPacket.oversized_sections.length,
        page_limit_document_count: shadowPacket.page_limit_documents.length
      }
    };
    console.info(
      `[Landing Zone KnowledgeBase] Shadow packet stage=${shadowPacket.stage} readiness=${shadowPacket.readiness}`
      + ` documents=${shadowPacket.document_count} missing=${shadowPacket.missing_requirements.length}`
      + ` coverage=${shadowPacket.coverage_issues.length}`
      + ` oversized=${shadowPacket.oversized_sections.length} page_limited=${shadowPacket.page_limit_documents.length}`
    );
    // Shadow packet readiness describes the future stage-packet contract only.
    // Catalogue BATCH_DEFINITIONS are not a substitute Knowledge Base.
    // Remote parse failures must not be used, but a valid pack index may still
    // be used when the remote blob is simply unavailable.
    if (!knowledgeDocumentsAreUsable(index)
      || (index.status.source === 'remote_blob' && index.status.failure_count > 0)) {
      return `<REFERENCE_KNOWLEDGE_BASE status="unavailable" kb_pack_version="${index.status.kb_pack_version || LANDING_ZONE_PACK.knowledgeBase.version}" kb_content_status="${index.status.kb_content_status || LANDING_ZONE_PACK.knowledgeBase.status}">
${landingZoneContentPendingMessage('knowledge_base')}
Use the Landing Zone criterion definitions in this packet.
</REFERENCE_KNOWLEDGE_BASE>`;
    }
    return formatRemoteKbContext(index, options);
  },

  async fetchStrategicPlaybook(): Promise<string> {
    const tactics = landingZoneTactics();
    if (mustNotFallbackToFinopsContent() && tactics.length === 0) {
      const message = landingZoneContentPendingMessage('tactics');
      console.warn(`[Landing Zone KnowledgeBase] ${message}`);
      return `<VERIFIED_TACTICS_DATABASE status="unavailable">
${message}
Withhold tactics when the approved Landing Zone catalogue is unavailable.
</VERIFIED_TACTICS_DATABASE>

<TACTIC_ACTIVITY_PLAYBOOK status="unavailable" usage="roadmap_activity_guidance_only_not_customer_evidence">
${message}
</TACTIC_ACTIVITY_PLAYBOOK>`;
    }

    const formattedContext = tactics.map(t => {
      let entry = `[${t.category}] IF FOUND "${t.problem_pattern}" -> PRESCRIBE "${t.solution_mechanism}".`;
      entry += `\n   PROOF: ${t.case_study}`;
      if (t.prerequisites?.length) {
        entry += `\n   PREREQUISITES: ${t.prerequisites.join(', ')}`;
      }
      if (t.expected_outcome) {
        entry += `\n   EXPECTED OUTCOME: ${t.expected_outcome}`;
      }
      if (t.risk_notes) {
        entry += `\n   RISK: ${t.risk_notes}`;
      }
      if (t.resource_label) {
        entry += `\n   REFERENCE: ${t.resource_label}${t.resource_url ? ` — ${t.resource_url}` : ''}`;
      }
      return entry;
    }).join("\n\n");

    const activityContext = buildTacticActivityContext(tactics);

    return `<VERIFIED_TACTICS_DATABASE>
${formattedContext}
</VERIFIED_TACTICS_DATABASE>

<TACTIC_ACTIVITY_PLAYBOOK usage="roadmap_activity_guidance_only_not_customer_evidence">
BOUNDARIES:
- Use PRIMARY bindings activated by verified findings as required roadmap foundations.
- Evaluate SUPPORTING and RELATED bindings only when they are exact approved mappings on locked findings. Do not infer extra tactic IDs by title or similarity.
- Use this playbook to enrich roadmap WHY, WHAT, and HOW only after that grounding decision.
- Never cite this playbook as proof of the assessed organization's current state.
- Never copy this playbook into source_evidence_quote.
- Expected artifacts and semantic hints aid candidate discovery; they do not prove applicability.
- Adapt risk-control guidance to the grounded action instead of copying it mechanically.
- If an optional tactic does not match the locked findings or use-when rules, withhold its ID.

${activityContext || '(no tactic activity playbook entries available)'}
</TACTIC_ACTIVITY_PLAYBOOK>`;
  }
};

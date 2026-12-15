import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  authorizeOutputContract,
  OUTPUT_CONTRACT_IDS,
  OutputContractError,
  assertForensicBatchIds,
  canonicalOutputContractText,
  forensicBucketsFromContract,
  forensicClientFailureCode,
  outputContractDiagnostics,
  getOutputContract,
  structuredOutputForPacket,
  validateOutputContractText,
  withOneOutputRegeneration,
} from '../lib/outputContracts.js';

const evidence = {
  phase_3_strategy: {
    executive_summaries: { ciso_leadership: 'Lead', platform_owner: 'Platform', security_owners: 'Security', application_delivery: 'Delivery' },
    evidence_summary: {
      headline: 'Walk', maturity_classification: 'Walk', key_metrics: [], confirmed_strengths: [],
      confirmed_gaps: [], confirmed_antipatterns: [], silent_or_missing_evidence: [],
    },
    diagnosis: {
      executive_summary: 'Cross-lens executive synthesis across CISO, platform, security, and delivery perspectives.',
      primary_bottleneck: 'Ownership', root_causes: [],
      domain_diagnosis: { A: 'A', B: 'B', C: 'C', D: 'D', E: 'E', F: 'F', G: 'G', H: 'H' },
      confidence: 'medium', confidence_rationale: 'Evidence is mixed.',
    },
    visual_scorecard: { headline: 'Walk', maturity_score: 'Medium', burden_score: 'Medium' },
  },
};

const evidenceText = JSON.stringify(evidence);
assert.deepEqual(validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceSynthesis, evidenceText), evidence);
const roadmapContractSample = {
  phase_3_strategy: {
    planning_decision: { decision: 'CONDITIONAL_GO', rationale: 'Proceed carefully.', safe_to_act_on: ['Verify root hierarchy.'], evidence_needed_before_action: ['Collect network routing export.'] },
    remediation_roadmap: [{
      phase: '1. Foundation',
      why: 'Enforce organization hierarchy and identity controls.',
      what: 'Establish management-group policy baseline.',
      deliverables: ['Management-group policy assignment baseline', 'PIM role-elevation matrix'],
      actions: ['Bind root management-group policies across production subscriptions. [A1] [TAC-ORG-A1-01]'],
      confidence: 'high',
      assumptions: [],
    }],
  },
};
assert.deepEqual(
  validateOutputContractText(OUTPUT_CONTRACT_IDS.roadmapSynthesis, JSON.stringify(roadmapContractSample)),
  roadmapContractSample,
  'roadmap contract must require and accept phase deliverables',
);
assert.throws(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceSynthesis, `${evidenceText}\n{"other":true}`), /INVALID_OUTPUT_CONTRACT/);
assert.throws(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceSynthesis, evidenceText.slice(0, -1)), /INVALID_OUTPUT_CONTRACT/);
assert.throws(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceSynthesis, JSON.stringify({ ...evidence, extra: true })), /INVALID_OUTPUT_CONTRACT/);
assert.throws(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceSynthesis, JSON.stringify({ phase_3_strategy: {} })), /INVALID_OUTPUT_CONTRACT/);
assert.throws(() => authorizeOutputContract('roadmap_synthesis', OUTPUT_CONTRACT_IDS.evidenceSynthesis), /INVALID_OUTPUT_CONTRACT/);
assert.throws(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceSynthesis, JSON.stringify({
  ...evidence,
  phase_3_strategy: {
    ...evidence.phase_3_strategy,
    executive_summaries: { finops_lead: 'Lead', cfo: 'CFO', engineering_lead: 'Engineering' },
  },
})), /INVALID_OUTPUT_CONTRACT/, 'evidence synthesis must require Landing Zone personas, not FinOps aliases');
assert.throws(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceSynthesis, JSON.stringify({
  ...evidence,
  phase_3_strategy: {
    ...evidence.phase_3_strategy,
    diagnosis: {
      ...evidence.phase_3_strategy.diagnosis,
      domain_diagnosis: { A: 'A', B: 'B', C: 'C', D: 'D', E: 'E', F: 'F' },
    },
  },
})), /INVALID_OUTPUT_CONTRACT/, 'Landing Zone domain_diagnosis requires pack keys A–H, not A–F');

const gapQuery = {
  schema_version: 'assessment_evidence_gap_query_v1',
  domain_id: 'D',
  queries: [{ criterion_id: 'maturity.D1', themes: ['autoscaling controls'], terms: ['utilization threshold'] }],
};
assert.deepEqual(validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceGapQuery, JSON.stringify(gapQuery)), gapQuery);
assert.doesNotThrow(() => authorizeOutputContract('evidence_gap_analysis', OUTPUT_CONTRACT_IDS.evidenceGapQuery));
assert.throws(() => authorizeOutputContract('synthesis', OUTPUT_CONTRACT_IDS.evidenceGapQuery), /INVALID_OUTPUT_CONTRACT/);
assert.throws(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceGapQuery, JSON.stringify({
  ...gapQuery,
  score: 100,
})), /INVALID_OUTPUT_CONTRACT/, 'the query planner has no scoring authority');
assert.throws(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceGapQuery, JSON.stringify({
  ...gapQuery,
  queries: [{ ...gapQuery.queries[0], terms: ['x'.repeat(81)] }],
})), /INVALID_OUTPUT_CONTRACT/);

const contract = structuredOutputForPacket({ stage: 'synthesis', output_contract: OUTPUT_CONTRACT_IDS.evidenceSynthesis });
assert.equal(contract.name, OUTPUT_CONTRACT_IDS.evidenceSynthesis);
assert.equal(contract.schema.additionalProperties, false);
assert.deepEqual(contract.schema.required, ['phase_3_strategy']);

const factCheck = {
  claims: [{
    claim: 'Evidence density is 92%.',
    classification: 'supported_by_audit',
    rationale: 'The value is present in Phase 2 metrics.',
    source_location: 'diagnosis',
    failure_type: 'not_applicable',
    severity: 'SUPPORTED',
    missing_material: '',
  }],
};
assert.deepEqual(
  validateOutputContractText(OUTPUT_CONTRACT_IDS.summaryFactCheck, JSON.stringify(factCheck)),
  factCheck,
);
assert.throws(
  () => validateOutputContractText(OUTPUT_CONTRACT_IDS.summaryFactCheck, JSON.stringify({ claims: [] })),
  /INVALID_OUTPUT_CONTRACT/,
);
assert.doesNotThrow(
  () => validateOutputContractText(OUTPUT_CONTRACT_IDS.summaryFactCheck, JSON.stringify({
    claims: Array.from({ length: 25 }, () => factCheck.claims[0]),
  })),
  'the worker accepts up to 25 fact-check claims',
);
assert.throws(
  () => validateOutputContractText(OUTPUT_CONTRACT_IDS.summaryFactCheck, JSON.stringify({
    claims: Array.from({ length: 26 }, () => factCheck.claims[0]),
  })),
  /INVALID_OUTPUT_CONTRACT/,
  'the worker still rejects more than 25 fact-check claims',
);
const googleFactCheck = structuredOutputForPacket({
  stage: 'fact_check',
  provider: 'google',
  output_contract: OUTPUT_CONTRACT_IDS.summaryFactCheck,
});
assert.equal(googleFactCheck.schema.properties.claims.maxItems, undefined);
assert.equal(googleFactCheck.schema.properties.claims.minItems, 1);
assert.equal(getOutputContract(OUTPUT_CONTRACT_IDS.summaryFactCheck).schema.properties.claims.maxItems, 25);
const googleEvidenceCheck = structuredOutputForPacket({
  stage: 'evidence_check',
  provider: 'google',
  output_contract: OUTPUT_CONTRACT_IDS.evidenceCheck,
});
assert.equal(googleEvidenceCheck.schema.properties.items.maxItems, 10);
assert.throws(
  () => authorizeOutputContract('synthesis', OUTPUT_CONTRACT_IDS.summaryFactCheck),
  /INVALID_OUTPUT_CONTRACT/,
);
const roadmapFactCheck = {
  claims: [{
    claim: 'Apply [TAC-GOV-002] after validating the governed account prerequisite [C3].',
    classification: 'supported_by_tactics_db',
    rationale: 'The tactic and its use condition exist in the supplied Playbook.',
    source_location: 'roadmap',
    failure_type: 'not_applicable',
    severity: 'SUPPORTED',
    tactic_disposition: 'not_applicable',
    missing_material: '',
  }, {
    claim: 'Apply [TAC-GOV-003] despite a verified do-not-use condition [C2].',
    classification: 'unsupported',
    rationale: 'The locked finding establishes the Playbook contraindication.',
    source_location: 'roadmap',
    failure_type: 'other',
    severity: 'WARN_TACTIC_HYGIENE',
    tactic_disposition: 'contraindicated',
    missing_material: 'Evidence that the do-not-use condition no longer applies.',
  }],
};
assert.equal(OUTPUT_CONTRACT_IDS.roadmapFactCheck, 'assessment_roadmap_fact_check_v2');
assert.equal(OUTPUT_CONTRACT_IDS.evidenceGapQuery, 'assessment_evidence_gap_query_v1');
assert.deepEqual(
  validateOutputContractText(OUTPUT_CONTRACT_IDS.roadmapFactCheck, JSON.stringify(roadmapFactCheck)),
  roadmapFactCheck,
);
assert.throws(() => validateOutputContractText('finops_roadmap_fact_check_v2', JSON.stringify(roadmapFactCheck)), /INVALID_OUTPUT_CONTRACT/);
assert.throws(
  () => validateOutputContractText(OUTPUT_CONTRACT_IDS.roadmapFactCheck, JSON.stringify({
    claims: roadmapFactCheck.claims.map(({ tactic_disposition, ...claim }) => claim),
  })),
  /INVALID_OUTPUT_CONTRACT/,
  'strict roadmap output must require the parser-required tactic disposition field',
);
const anthropicFactCheck = structuredOutputForPacket({
  stage: 'fact_check',
  provider: 'anthropic',
  output_contract: OUTPUT_CONTRACT_IDS.summaryFactCheck,
});
assert.equal('maxItems' in anthropicFactCheck.schema.properties.claims, false);
assert.equal(anthropicFactCheck.schema.properties.claims.minItems, 1);

const diagnostics = outputContractDiagnostics(`${evidenceText}\n{"other":true}`, { code: 'INVALID_OUTPUT_CONTRACT' });
assert.equal(diagnostics.output_chars > evidenceText.length, true);
assert.equal(diagnostics.balanced_object_count, 2);
assert.equal('text' in diagnostics, false);

let attempts = 0;
let retries = 0;
const recovered = await withOneOutputRegeneration(async regenerated => {
  attempts++;
  if (!regenerated) throw Object.assign(new Error(), { code: 'SYNTHESIS_OUTPUT_INVALID' });
  return 'recovered';
}, () => { retries++; });
assert.equal(recovered, 'recovered');
assert.equal(attempts, 2);
assert.equal(retries, 1);
await assert.rejects(
  withOneOutputRegeneration(async () => { throw Object.assign(new Error(), { code: 'INVALID_OUTPUT_CONTRACT' }); }),
  error => error.code === 'SYNTHESIS_OUTPUT_INVALID' && /provider fallback/.test(error.message),
);

const forensicPrompts = await readFile(new URL('../src/prompts.ts', import.meta.url), 'utf8');
assert.match(forensicPrompts, /exactly ONE best evidence quote per assessed item/);
assert.match(forensicPrompts, /quote text at most 240 characters/);
assert.match(forensicPrompts, /evidence at most 180 characters/);
assert.match(forensicPrompts, /reasoning at most 240 characters/);
assert.match(forensicPrompts, /no recommendations or repeated definitions/);
assert.match(forensicPrompts, /"items": \[/);
assert.match(forensicPrompts, /"stream": "maturity"/);
assert.doesNotMatch(forensicPrompts, /"maturity": \{\s*"\$\{columnId\}1"/);
assert.doesNotMatch(forensicPrompts, /assessed \| not_assessed/);
assert.doesNotMatch(forensicPrompts, /derived_evidence_id": ""/);
assert.match(forensicPrompts, /Do not emit evidence_class/);
assert.match(forensicPrompts, /omit chunk_id/);
assert.match(forensicPrompts, /JSON stream is "maturity"/);
assert.match(forensicPrompts, /Anti-pattern ids are AP-\$\{columnId\}1-AP-\$\{columnId\}5/);
assert.match(forensicPrompts, /Do not emit a maturity id on the antipattern stream/);
assert.doesNotMatch(forensicPrompts, /id" MUST be \$\{columnId\}1-\$\{columnId\}5 for BOTH streams/);
assert.doesNotMatch(forensicPrompts, /"id": "\$\{columnId\}1",\n      "count": 0/s);
assert.doesNotMatch(forensicPrompts, /unless this batch letter is A or B/);
assert.doesNotMatch(forensicPrompts, /Return exactly 10 items: Stream A/);

const forensicItem = (stream, id) => ({
  stream,
  id,
  count: 0,
  assessment_status: 'not_assessed',
  question_results: ['unknown', 'unknown', 'unknown'],
  evidence: 'Silent.',
  reasoning: 'Not assessed.',
  evidence_quotes: [],
});
const forensicAudit = {
  items: ['1', '2', '3', '4', '5'].flatMap(n => [
    forensicItem('maturity', `A${n}`),
    forensicItem('antipattern', `A${n}`),
  ]),
};
assert.equal(OUTPUT_CONTRACT_IDS.forensicAudit, 'assessment_forensic_audit_v1');
assert.deepEqual(validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify(forensicAudit)), forensicAudit);
assert.doesNotThrow(() => authorizeOutputContract('forensic_audit', OUTPUT_CONTRACT_IDS.forensicAudit));
assert.throws(() => authorizeOutputContract('evidence_check', OUTPUT_CONTRACT_IDS.forensicAudit), /INVALID_OUTPUT_CONTRACT/);
assert.throws(
  () => validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify({ items: forensicAudit.items.slice(0, 9) })),
  /INVALID_OUTPUT_CONTRACT/,
  'forensic_audit requires all 10 criterion items',
);
const assessedQuote = { quote: 'platform landing zone', category: 'Policy', evidence_source: 'text', source_id: 'src-001', chunk_id: 'src-001-c001' };
const assessedForensic = {
  items: forensicAudit.items.map((item, index) => index === 0 ? {
    ...item,
    count: 1,
    assessment_status: 'assessed',
    question_results: ['supported', 'not_supported', 'unknown'],
    evidence: 'Found one sub-criterion.',
    evidence_quotes: [assessedQuote],
  } : item),
};
assert.deepEqual(validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify(assessedForensic)), assessedForensic);
const nullableOpenAiFinding = structuredClone(assessedForensic);
Object.assign(nullableOpenAiFinding.items[0].evidence_quotes[0], {
  derived_evidence_id: null, page_id: null, page_number: null, sheet_name: null, row_number: null,
});
assert.deepEqual(validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify(nullableOpenAiFinding)), assessedForensic);
nullableOpenAiFinding.items[0].evidence_quotes[0].chunk_id = null;
assert.throws(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify(nullableOpenAiFinding)), /INVALID_OUTPUT_CONTRACT/);
const multiChunkFinding = structuredClone(assessedForensic);
multiChunkFinding.items[0].evidence_quotes.push({ ...assessedQuote, chunk_id: 'src-001-c002' });
assert.deepEqual(validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify(multiChunkFinding)), multiChunkFinding);
delete multiChunkFinding.items[0].evidence_quotes[1].chunk_id;
assert.throws(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify(multiChunkFinding)), /INVALID_OUTPUT_CONTRACT/);

let provenanceError;
try {
  validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify({
    items: forensicAudit.items.map((item, index) => index === 0 ? {
      ...item,
      count: 1,
      assessment_status: 'assessed',
      question_results: ['supported', 'not_supported', 'unknown'],
      evidence: 'Missing quote.',
      evidence_quotes: [],
    } : item),
  }));
} catch (error) {
  provenanceError = error;
}
assert.equal(provenanceError?.category, 'forensic_provenance');
assert.equal(forensicClientFailureCode(provenanceError), 'INVALID_BATCH_OUTPUT_PROVENANCE');
assert.equal(forensicClientFailureCode(new OutputContractError('schema_mismatch')), 'INVALID_BATCH_OUTPUT_SCHEMA');
assert.equal(forensicClientFailureCode(new OutputContractError('forensic_schema')), 'INVALID_BATCH_OUTPUT_SCHEMA');
assert.equal(forensicClientFailureCode(new OutputContractError('json_syntax')), 'INVALID_OUTPUT_CONTRACT');
assert.deepEqual(
  validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify({
    items: forensicAudit.items.map((item, index) => index === 0 ? {
      ...item,
      count: 2,
      assessment_status: 'not_assessed',
      question_results: ['unknown', 'unknown', 'unknown'],
    } : item),
  })),
  forensicAudit,
  'count is coerced from question_results before semantic checks',
);

const promptShaped = {
  items: forensicAudit.items.map((item, index) => index === 0 ? {
    stream: 'maturity',
    id: 'A1',
    count: 0,
    assessment_status: 'assessed',
    question_results: ['supported', 'not_supported', 'unknown'],
    evidence: 'One sub-criterion is supported by the cited chunk.',
    evidence_quotes: [{
      quote: 'Direct text from the cited source chunk',
      category: 'Policy',
      evidence_source: 'text',
      source_id: 'src-001',
      chunk_id: 'src-001-p003-c001',
      derived_evidence_id: '',
      page: 3,
      evidence_class: 'document',
    }],
    reasoning: 'Crit 1: Found. Crit 2: Not found. Crit 3: Unknown. Total: 1.',
  } : item),
};
const promptShapedNormalized = validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify(promptShaped));
assert.equal(promptShapedNormalized.items[0].count, 1);
assert.deepEqual(promptShapedNormalized.items[0].evidence_quotes[0], {
  quote: 'Direct text from the cited source chunk',
  category: 'Policy',
  evidence_source: 'text',
  source_id: 'src-001',
  chunk_id: 'src-001-p003-c001',
  page_number: 3,
});
assert.equal(
  canonicalOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, promptShapedNormalized, 'original'),
  JSON.stringify(promptShapedNormalized),
);
assert.doesNotThrow(() => assertForensicBatchIds(promptShapedNormalized, {
  maturity: ['A1', 'A2', 'A3', 'A4', 'A5'],
  antipattern: ['A1', 'A2', 'A3', 'A4', 'A5'],
}));
assert.throws(
  () => assertForensicBatchIds(promptShapedNormalized, {
    maturity: ['C1', 'C2', 'C3', 'C4', 'C5'],
    antipattern: ['C1', 'C2', 'C3', 'C4', 'C5'],
  }),
  error => error.code === 'INVALID_BATCH_OUTPUT_IDS',
);
assert.equal(
  forensicClientFailureCode(Object.assign(new Error('INVALID_BATCH_OUTPUT_IDS'), { code: 'INVALID_BATCH_OUTPUT_IDS' })),
  'INVALID_BATCH_OUTPUT_IDS',
);
const streamLetterConfusion = {
  items: ['1', '2', '3', '4', '5'].flatMap(n => [
    forensicItem('maturity', `A${n}`),
    forensicItem('antipattern', `B${n}`),
  ]),
};
assert.throws(
  () => assertForensicBatchIds(streamLetterConfusion, {
    maturity: ['C1', 'C2', 'C3', 'C4', 'C5'],
    antipattern: ['C1', 'C2', 'C3', 'C4', 'C5'],
  }),
  error => error.code === 'INVALID_BATCH_OUTPUT_IDS',
  'Stream A/B must not be copied as design-area letters',
);
assert.throws(
  () => assertForensicBatchIds(streamLetterConfusion, {
    maturity: ['A1', 'A2', 'A3', 'A4', 'A5'],
    antipattern: ['A1', 'A2', 'A3', 'A4', 'A5'],
  }),
  error => error.code === 'INVALID_BATCH_OUTPUT_IDS',
  'batch A still fails if anti-pattern ids used B',
);
assert.doesNotThrow(() => assertForensicBatchIds({
  items: ['1', '2', '3', '4', '5'].flatMap(n => [
    forensicItem('maturity', `C${n}`),
    forensicItem('antipattern', `C${n}`),
  ]),
}, {
  maturity: ['C1', 'C2', 'C3', 'C4', 'C5'],
  antipattern: ['C1', 'C2', 'C3', 'C4', 'C5'],
}));
const packAntipatternIds = {
  items: ['1', '2', '3', '4', '5'].flatMap(n => [
    forensicItem('maturity', `C${n}`),
    forensicItem('antipattern', `AP-C${n}`),
  ]),
};
assert.deepEqual(
  validateOutputContractText(OUTPUT_CONTRACT_IDS.forensicAudit, JSON.stringify(packAntipatternIds)),
  packAntipatternIds,
);
assert.doesNotThrow(() => assertForensicBatchIds(packAntipatternIds, {
  maturity: ['C1', 'C2', 'C3', 'C4', 'C5'],
  antipattern: ['AP-C1', 'AP-C2', 'AP-C3', 'AP-C4', 'AP-C5'],
}));
assert.throws(
  () => assertForensicBatchIds({
    items: ['1', '2', '3', '4', '5'].flatMap(n => [
      forensicItem('maturity', `C${n}`),
      forensicItem('antipattern', `C${n}`),
    ]),
  }, {
    maturity: ['C1', 'C2', 'C3', 'C4', 'C5'],
    antipattern: ['AP-C1', 'AP-C2', 'AP-C3', 'AP-C4', 'AP-C5'],
  }),
  error => error.code === 'INVALID_BATCH_OUTPUT_IDS',
  'capability ids on the antipattern stream are not the pack ids',
);

const googleForensic = structuredOutputForPacket({
  stage: 'forensic_audit',
  provider: 'google',
  output_contract: OUTPUT_CONTRACT_IDS.forensicAudit,
});
const googleQuote = googleForensic.schema.properties.items.items.properties.evidence_quotes.items;
assert.equal(googleQuote.properties.page_number, undefined);
assert.equal(googleQuote.properties.page_id, undefined);
assert.equal(googleQuote.properties.sheet_name, undefined);
assert.equal(googleQuote.properties.row_number, undefined);
assert.equal(googleQuote.additionalProperties, false);
assert.deepEqual(Object.keys(googleQuote.properties).sort(), googleQuote.required.sort());
assert.deepEqual(googleQuote.required.sort(), [
  'category', 'chunk_id', 'derived_evidence_id', 'evidence_source', 'quote', 'source_id',
].sort());
assert.equal(
  getOutputContract(OUTPUT_CONTRACT_IDS.forensicAudit).schema.properties.items.items.properties.evidence_quotes.items.properties.page_number.type,
  'integer',
  'Google provider schema must not mutate the worker contract',
);
const xaiForensic = structuredOutputForPacket({
  stage: 'forensic_audit',
  provider: 'xai',
  output_contract: OUTPUT_CONTRACT_IDS.forensicAudit,
});
assert.equal(xaiForensic.schema.properties.items.items.properties.evidence_quotes.items.properties.page_number.type, 'integer');
const batchCSchema = structuredOutputForPacket({
  stage: 'forensic_audit',
  provider: 'xai',
  output_contract: OUTPUT_CONTRACT_IDS.forensicAudit,
  system_instruction: 'Your CURRENT SCOPE is strictly Batch C: Network.',
});
assert.deepEqual(batchCSchema.schema.properties.items.items.properties.id.enum, [
  'C1', 'AP-C1', 'C2', 'AP-C2', 'C3', 'AP-C3', 'C4', 'AP-C4', 'C5', 'AP-C5',
]);
assert.equal(
  getOutputContract(OUTPUT_CONTRACT_IDS.forensicAudit).schema.properties.items.items.properties.id.pattern,
  '^(?:AP-)?[A-H][1-5]$',
  'provider id enum must not mutate the worker contract',
);
const antipatternCatalogue = JSON.parse(await readFile(new URL('../src/domain-packs/landing-zone/antipatterns.json', import.meta.url), 'utf8'));
assert.deepEqual(
  antipatternCatalogue.criteria.filter(item => item.batch === 'C').map(item => item.id),
  ['AP-C1', 'AP-C2', 'AP-C3', 'AP-C4', 'AP-C5'],
);
const geminiRequiredBothIds = {
  items: forensicAudit.items.map((item, index) => index === 0 ? {
    stream: 'maturity',
    id: 'A1',
    count: 1,
    assessment_status: 'assessed',
    question_results: ['supported', 'not_supported', 'unknown'],
    evidence: 'One sub-criterion is supported by the cited chunk.',
    evidence_quotes: [{
      quote: 'Direct text from the cited source chunk',
      category: 'Policy',
      evidence_source: 'text',
      source_id: 'src-001',
      chunk_id: 'src-001-p003-c001',
      derived_evidence_id: 'gemini-required-placeholder',
    }],
    reasoning: 'Crit 1: Found. Crit 2: Not found. Crit 3: Unknown. Total: 1.',
  } : item),
};
const geminiRequiredBothIdsNormalized = validateOutputContractText(
  OUTPUT_CONTRACT_IDS.forensicAudit,
  JSON.stringify(geminiRequiredBothIds),
);
assert.equal(geminiRequiredBothIdsNormalized.items[0].evidence_quotes[0].chunk_id, 'src-001-p003-c001');
assert.equal(geminiRequiredBothIdsNormalized.items[0].evidence_quotes[0].derived_evidence_id, undefined);
const promptShapedBuckets = forensicBucketsFromContract(promptShapedNormalized);
assert.equal(promptShapedBuckets.maturity.A1.count, 1);
assert.equal(promptShapedBuckets.maturity.A1.evidence_quotes[0].chunk_id, 'src-001-p003-c001');
assert.equal(promptShapedBuckets.maturity.A1.evidence_quotes[0].page_number, 3);
assert.equal(promptShapedBuckets.maturity.A1.evidence_quotes[0].evidence_class, undefined);
assert.equal(promptShapedBuckets.antipattern.A1.assessment_status, 'not_assessed');

const targeted = { items: [forensicItem('maturity', 'B2')] };
assert.deepEqual(validateOutputContractText(OUTPUT_CONTRACT_IDS.targetedRescan, JSON.stringify(targeted)), targeted);
assert.doesNotThrow(() => authorizeOutputContract('targeted_rescan', OUTPUT_CONTRACT_IDS.targetedRescan));

const evidenceCheckItem = (stream, id) => ({
  stream,
  id,
  status: 'missing',
  assessment_status: 'not_assessed',
  original_count: 0,
  verified_count: 0,
  rationale: 'Silent source.',
  quote_supported: false,
  rescan_recommended: false,
  antipattern_absence_status: stream === 'antipattern' ? 'unknown_absent' : 'unknown_absent',
  coverage_reason: stream === 'antipattern' ? 'Coverage is silent.' : 'not applicable',
});
const evidenceCheck = {
  items: ['1', '2', '3', '4', '5'].flatMap(n => [
    evidenceCheckItem('maturity', `C${n}`),
    evidenceCheckItem('antipattern', `AP-C${n}`),
  ]),
};
assert.equal(OUTPUT_CONTRACT_IDS.evidenceCheck, 'assessment_evidence_check_v1');
assert.deepEqual(validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceCheck, JSON.stringify(evidenceCheck)), evidenceCheck);
assert.doesNotThrow(() => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceCheck, JSON.stringify({
  items: evidenceCheck.items.map(item => item.stream === 'antipattern' ? { ...item, id: item.id.replace(/^AP-/, '') } : item),
})), 'the worker schema still accepts bare anti-pattern ids; the client pack contract is stricter');
assert.doesNotThrow(() => authorizeOutputContract('evidence_check', OUTPUT_CONTRACT_IDS.evidenceCheck));
assert.throws(
  () => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceCheck, JSON.stringify({ items: evidenceCheck.items.slice(0, 9) })),
  /INVALID_OUTPUT_CONTRACT/,
);
assert.throws(
  () => validateOutputContractText(OUTPUT_CONTRACT_IDS.evidenceCheck, JSON.stringify({
    items: evidenceCheck.items.map((item, index) => index === 0 ? { ...item, verified_count: 1.5 } : item),
  })),
  /INVALID_OUTPUT_CONTRACT/,
);

const xaiEvidence = structuredOutputForPacket({
  stage: 'evidence_check',
  provider: 'xai',
  output_contract: OUTPUT_CONTRACT_IDS.evidenceCheck,
});
assert.equal(xaiEvidence.name, OUTPUT_CONTRACT_IDS.evidenceCheck);
assert.equal(xaiEvidence.schema.additionalProperties, false);
assert.equal(xaiEvidence.schema.properties.items.minItems, 10);

const orchestrator = await readFile(new URL('../src/orchestrator.ts', import.meta.url), 'utf8');
assert.match(orchestrator, /OUTPUT_CONTRACT_IDS\.forensicAudit/);
assert.match(orchestrator, /OUTPUT_CONTRACT_IDS\.targetedRescan/);
assert.match(orchestrator, /assertForensicBatchIds\(validateOutputContractText\(contractId, value\), expected\)/);
assert.match(orchestrator, /forensicBucketsFromContract\(validateOutputContractText\(contractId, response\.text\)\)/);
assert.match(orchestrator, /forensicClientFailureCode/);

const synthesisPrompts = await readFile(new URL('../src/constants.ts', import.meta.url), 'utf8');
assert.match(synthesisPrompts, /ASSESSMENT-STATUS FIDELITY/);
assert.match(synthesisPrompts, /unsupported, verification_unresolved, and not_assessed criteria only as evidence\/verification gaps/);
assert.match(synthesisPrompts, /ciso_leadership/);
assert.match(synthesisPrompts, /TAC-ORG-A1-01/);
assert.match(synthesisPrompts, /TAC-IDENTITY-AP-B1-01/);
assert.doesNotMatch(synthesisPrompts, /FinOps Strategic Architect/);
assert.doesNotMatch(synthesisPrompts, /"finops_lead"/);

const factCheckPrompts = await readFile(new URL('../src/services/factCheckService.ts', import.meta.url), 'utf8');
assert.match(factCheckPrompts, /marks a criterion unsupported, verification_unresolved, or not_assessed/);
assert.match(factCheckPrompts, /supplied use and do-not-use conditions/);

console.log('structured output contract tests passed');

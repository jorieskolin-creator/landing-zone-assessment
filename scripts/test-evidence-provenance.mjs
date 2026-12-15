import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from '../node_modules/typescript/lib/typescript.js';

const dir = await mkdtemp(join(tmpdir(), 'finops-evidence-provenance-'));
const transpile = source => ts.transpileModule(source, {
  compilerOptions: {
    module: ts.ModuleKind.ES2022,
    target: ts.ScriptTarget.ES2020,
    importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
  },
}).outputText;

const supportSource = await readFile(new URL('../src/services/evidenceSupport.ts', import.meta.url), 'utf8');
await writeFile(join(dir, 'evidenceSupport.mjs'), transpile(supportSource), 'utf8');

let checkSource = await readFile(new URL('../src/services/evidenceCheckService.ts', import.meta.url), 'utf8');
checkSource = checkSource
  .replace("import { BATCH_DEFINITIONS, BATCH_IDS, expectedBatchOutputIdsFor, knowledgeBaseService } from '../knowledge_base';", `const BATCH_IDS = ['A', 'B', 'C', 'D', 'E', 'F'];
const BATCH_DEFINITIONS = {};
const knowledgeBaseService = {};
const expectedBatchOutputIdsFor = (batchId) => ({
  maturity: [1, 2, 3, 4, 5].map(index => \`\${batchId}\${index}\`),
  antipattern: [1, 2, 3, 4, 5].map(index => \`AP-\${batchId}\${index}\`),
});`)
  .replace(/import \{[\s\S]*?\} from '\.\.\/types';\n/, '')
  .replace("import { isNonRetryableGovernanceError, isUncertainProviderAttempt, runStage, RunContext, serverLog } from './modelRouter';", 'const runStage = () => {}; const serverLog = () => {}; const isUncertainProviderAttempt = () => false; const isNonRetryableGovernanceError = () => false;')
  .replace("// @ts-expect-error Pure JS contracts are also consumed by the server-side worker.\nimport { OUTPUT_CONTRACT_IDS } from '../../lib/outputContracts.js';", "const OUTPUT_CONTRACT_IDS = { evidenceCheck: 'assessment_evidence_check_v1' };")
  .replace("from './evidenceSupport';", "from './evidenceSupport.mjs';")
  .replace(`import {
  antiPatternStatusDescription,
  normalizeAntiPatternAbsenceStatus,
  resolveAntiPatternAbsenceStatus
} from './antiPatternSemantics';`, "const antiPatternStatusDescription = () => ''; const normalizeAntiPatternAbsenceStatus = value => value; const resolveAntiPatternAbsenceStatus = input => input.explicitStatus || 'unknown_absent';");
await writeFile(join(dir, 'evidenceCheckService.mjs'), transpile(checkSource), 'utf8');

const { stampQuoteLocators, isEvidenceQuoteBoundToChunk, packetCitationInspector } = await import(`file://${join(dir, 'evidenceSupport.mjs')}`);
const { applyEvidenceCheckToBatch, buildUnavailableEvidenceCheck, reconcileEvidenceProvenance } = await import(`file://${join(dir, 'evidenceCheckService.mjs')}`);
const maturityIds = ['A', 'B', 'C', 'D', 'E', 'F'].flatMap(domain => [1, 2, 3, 4, 5].map(index => `${domain}${index}`));
const antipatternIds = maturityIds.map(id => `AP-${id}`);
const emptyLogs = () => Object.fromEntries(maturityIds.map(id => [id, { count: 0, evidence_quotes: [] }]));
const emptyAntipatternLogs = () => Object.fromEntries(antipatternIds.map(id => [id, { count: 0, evidence_quotes: [] }]));
const evidenceItems = [
  ...maturityIds.map(id => ({ stream: 'maturity', id, status: 'supported', original_count: 0, verified_count: 0, rationale: 'No finding.' })),
  ...antipatternIds.map(id => ({ stream: 'antipattern', id, status: 'supported', original_count: 0, verified_count: 0, rationale: 'No finding.' })),
];
const chunk = { chunk_id: 'src-001-c001', source_id: 'src-001', text: 'Teams run monthly cloud cost reviews.', type: 'text', routing: [] };
const semanticGapChunk = { chunk_id: 'src-001-c002', source_id: 'src-001', text: 'Kubernetes autoscaling thresholds are reviewed every month.', type: 'text', routing: [] };
const manifest = { chunk_id: chunk.chunk_id, source_id: chunk.source_id, type: 'text', relevance: 'high', routed_domains: ['C'] };
const packets = Object.fromEntries(['A', 'B', 'C', 'D', 'E', 'F'].map(domain => [domain, {
  domain_id: domain, title: domain, text: '', images: [], manifest: domain === 'C' ? [manifest] : [],
  included_chunk_count: domain === 'C' ? 1 : 0, total_candidate_chunks: domain === 'C' ? 1 : 0,
  weak_coverage: domain !== 'C', coverage_notes: [], char_count: 0,
}]));
const validQuote = { quote: 'monthly cloud cost reviews', chunk_id: chunk.chunk_id, source_id: chunk.source_id };
const forgedQuote = { quote: 'Fabricated allocation policy', chunk_id: chunk.chunk_id, source_id: chunk.source_id };
const derivedLine = 'owner row coverage: 50%; valid=1/2; invalid placeholders=0; state=FIELD_PRESENT_PARTIAL.';
const derivedEvidence = {
  schema_version: 'derived_analytical_evidence_v1', mode: 'authoritative', evidence_id: 'EVID-DER-12345678', source_id: 'table-1',
  targets: [{ stream: 'maturity', criterion_id: 'C4' }], report_eligible: true,
  eligibility: { state: 'ELIGIBLE', reasons: [] }, summary_lines: [derivedLine],
};
const derivedQuote = { evidence_source: 'derived', quote: derivedLine, derived_evidence_id: derivedEvidence.evidence_id, source_id: derivedEvidence.source_id };
const maturity = emptyLogs();
maturity.C1 = { count: 2, status: 'Partial', evidence_quotes: [forgedQuote] };
maturity.C2 = { count: 1, status: 'Partial', evidence_quotes: [validQuote, forgedQuote] };
maturity.C3 = { count: 1, status: 'Partial', evidence_quotes: [] };
maturity.C4 = { count: 1, status: 'Partial', evidence_quotes: [derivedQuote] };
maturity.C5 = { count: 1, status: 'Partial', evidence_quotes: [derivedQuote] };
const antipattern = emptyAntipatternLogs();
antipattern['AP-C1'] = {
  count: 0, status: 'OK', assessment_status: 'assessed', question_results: ['not_supported', 'not_supported', 'not_supported'],
  evidence_quotes: [forgedQuote], antipattern_absence_status: 'tested_absent', coverage_reason: 'Relevant coverage was reviewed.'
};
for (const item of evidenceItems) {
  if (item.stream === 'maturity' && ['C1', 'C2', 'C3', 'C4', 'C5'].includes(item.id)) {
    item.original_count = item.id === 'C1' ? 2 : 1;
    item.verified_count = item.original_count;
  }
  if (item.stream === 'antipattern' && item.id === 'AP-C1') {
    item.assessment_status = 'assessed';
    item.antipattern_absence_status = 'tested_absent';
    item.coverage_reason = 'Relevant coverage was reviewed.';
    item.quote_supported = true;
  }
}
const phase1 = {
  phase_1_audit_logs: { maturity, antipattern },
  evidence_check: {
    total_items: 60, supported_count: 60, weak_count: 0, unsupported_count: 0, missing_count: 0,
    downgraded_count: 0, rescan_count: 0, items: evidenceItems, adjustments: [],
  },
  failed_batches: [], models_used: [], targeted_rescan_models_used: [], evidence_check_models_used: [], evidence_adjudication_models_used: [],
};

const unavailable = buildUnavailableEvidenceCheck('C', {
  maturity: { C1: { count: 3 } },
  antipattern: { 'AP-C2': { count: 2 } },
}, 'verifier unavailable');
assert.equal(unavailable.failed, true);
assert.equal(unavailable.items.length, 10, 'fallback must preserve the complete evidence decision contract');
assert.ok(unavailable.items.every(item => item.verified_count === 0 && item.status === 'missing' && item.verification_unresolved));
assert.equal(unavailable.items.find(item => item.stream === 'maturity' && item.id === 'C1').original_count, 3);
assert.equal(unavailable.items.find(item => item.stream === 'antipattern' && item.id === 'AP-C2').original_count, 2);
assert.equal(unavailable.items.find(item => item.stream === 'antipattern' && item.id === 'AP-C2').antipattern_absence_status, 'unknown_absent');
assert.equal(unavailable.items.some(item => item.stream === 'antipattern' && item.id === 'C2'), false, 'unavailable anti-pattern fallback must not emit bare ids');

const canonicalScanner = {
  maturity: { A1: { count: 1, evidence_quotes: [] } },
  antipattern: { 'AP-A1': { count: 2, evidence_quotes: [] } },
};
const unavailableCanonical = buildUnavailableEvidenceCheck('A', canonicalScanner, 'MODELS_EXHAUSTED');
assert.deepEqual(
  unavailableCanonical.items.filter(item => item.stream === 'antipattern').map(item => item.id),
  ['AP-A1', 'AP-A2', 'AP-A3', 'AP-A4', 'AP-A5'],
);
const appliedCanonical = applyEvidenceCheckToBatch(canonicalScanner, unavailableCanonical, new Set());
assert.deepEqual(Object.keys(appliedCanonical.batch.antipattern).sort(), ['AP-A1', 'AP-A2', 'AP-A3', 'AP-A4', 'AP-A5']);
assert.equal(appliedCanonical.batch.antipattern.A1, undefined, 'unavailable evidence-check must not add bare anti-pattern keys');
assert.equal(appliedCanonical.batch.maturity.A1.original_count, 1);

const reconciled = reconcileEvidenceProvenance(phase1, { chunks: [chunk] }, packets, [derivedEvidence]);
assert.deepEqual(reconciled.adjustedCriteria, ['AP-C1', 'C1', 'C2', 'C3', 'C5']);
assert.equal(reconciled.removedQuoteCount, 4);
assert.equal(reconciled.result.phase_1_audit_logs.maturity.C1.count, 0, 'unsupported positive score must be downgraded');
assert.deepEqual(reconciled.result.phase_1_audit_logs.maturity.C1.evidence_quotes, []);
assert.equal(reconciled.result.evidence_check.items.find(item => item.stream === 'maturity' && item.id === 'C1').status, 'unsupported');
assert.equal(reconciled.result.evidence_check.adjustments.find(item => item.stream === 'maturity' && item.id === 'C1').verified_count, 0);
assert.equal(reconciled.result.phase_1_audit_logs.maturity.C2.count, 0, 'an unbound citation prevents accepting the aggregate sub-criterion score');
assert.deepEqual(reconciled.result.phase_1_audit_logs.maturity.C2.evidence_quotes, []);
assert.equal(reconciled.result.phase_1_audit_logs.maturity.C3.count, 0, 'a positive finding without any quote must be downgraded');
assert.equal(reconciled.result.phase_1_audit_logs.maturity.C4.count, 1, 'an exact derived citation for its declared target must survive');
assert.equal(reconciled.result.phase_1_audit_logs.maturity.C5.count, 0, 'a derived citation used for an undeclared target must be rejected');
assert.equal(reconciled.result.phase_1_audit_logs.antipattern['AP-C1'].assessment_status, 'not_assessed', 'an assessed zero without bound evidence must become unknown');
assert.equal(reconciled.result.phase_1_audit_logs.antipattern['AP-C1'].antipattern_absence_status, 'unknown_absent');
const reconciledZeroVerdict = reconciled.result.evidence_check.items.find(item => item.stream === 'antipattern' && item.id === 'AP-C1');
assert.equal(reconciledZeroVerdict.status, 'unsupported', 'exported Evidence Check must match the provenance-reconciled audit log');
assert.equal(reconciledZeroVerdict.assessment_status, 'not_assessed');
assert.equal(reconciledZeroVerdict.antipattern_absence_status, 'unknown_absent');
assert.equal(phase1.phase_1_audit_logs.maturity.C1.count, 2, 'reconciliation must not mutate the original result');

const semanticGapQuote = { quote: 'autoscaling thresholds are reviewed every month', chunk_id: semanticGapChunk.chunk_id, source_id: semanticGapChunk.source_id };
const semanticGapPhase1 = {
  ...phase1,
  phase_1_audit_logs: {
    maturity: { ...emptyLogs(), C1: { count: 1, status: 'Partial', evidence_quotes: [semanticGapQuote] } },
    antipattern: emptyAntipatternLogs(),
  },
};
const rejectedAgainstBaseline = reconcileEvidenceProvenance(semanticGapPhase1, { chunks: [chunk, semanticGapChunk] }, packets, []);
assert.equal(rejectedAgainstBaseline.result.phase_1_audit_logs.maturity.C1.count, 0, 'a semantic-gap citation is not valid against the baseline manifest');
const effectivePackets = {
  ...packets,
  C: {
    ...packets.C,
    manifest: [...packets.C.manifest, { ...manifest, chunk_id: semanticGapChunk.chunk_id }],
    included_chunk_count: 2,
  },
};
const retainedAgainstEffective = reconcileEvidenceProvenance(semanticGapPhase1, { chunks: [chunk, semanticGapChunk] }, effectivePackets, []);
assert.equal(retainedAgainstEffective.result.phase_1_audit_logs.maturity.C1.count, 1, 'a semantic-gap citation must survive reconciliation against the effective revised manifest');
assert.deepEqual(retainedAgainstEffective.result.phase_1_audit_logs.maturity.C1.evidence_quotes, [semanticGapQuote]);

const locatedChunk = { ...chunk, page_id: 'p-3', page_number: 3, sheet_name: 'Controls', row_number: 12, evidence_class: 'document' };
const locatedManifest = { ...manifest, page_id: 'p-3', page_number: 3, sheet_name: 'Controls', row_number: 12, evidence_class: 'document' };
assert.equal(isEvidenceQuoteBoundToChunk(validQuote, locatedManifest, locatedChunk), false, 'locator-bearing chunks must not bind unstamped quotes');
assert.equal(
  isEvidenceQuoteBoundToChunk(stampQuoteLocators(validQuote, locatedManifest), locatedManifest, locatedChunk),
  true,
  'stamped locators must bind to the cited chunk',
);
const locatedPackets = {
  ...packets,
  C: { ...packets.C, manifest: [locatedManifest] },
};
const locatorPhase1 = {
  ...phase1,
  phase_1_audit_logs: {
    maturity: { ...emptyLogs(), C2: { count: 1, status: 'Partial', evidence_quotes: [validQuote] } },
    antipattern: emptyAntipatternLogs(),
  },
};
const located = reconcileEvidenceProvenance(locatorPhase1, { chunks: [locatedChunk] }, locatedPackets, []);
assert.equal(located.adjustedCriteria.length, 0, 'missing locators must be stamped, not treated as unbound');
assert.equal(located.removedQuoteCount, 0);
assert.deepEqual(located.result.phase_1_audit_logs.maturity.C2.evidence_quotes, [{
  ...validQuote,
  page_id: 'p-3',
  page_number: 3,
  sheet_name: 'Controls',
  row_number: 12,
  evidence_class: 'document',
}]);

const repeat = { ...semanticGapChunk, chunk_id: 'src-001-c003' };
const otherSource = { ...semanticGapChunk, chunk_id: 'src-002-c001', source_id: 'src-002' };
const packetFor = chunks => ({
  evidence: chunks.map(({ text, ...entry }) => ({ ...entry, page_number: entry.chunk_id === semanticGapChunk.chunk_id ? 2 : undefined })),
  sanitized_visual_evidence: [], derived_evidence: [derivedEvidence],
  text: [...chunks, { ...semanticGapChunk, chunk_id: 'withheld-c001' }].map(c => `<CHUNK id="${c.chunk_id}" source_id="${c.source_id}">${c.text}</CHUNK>`).join('\n'),
});
const misplaced = { ...validQuote, quote: 'Kubernetes autoscaling thresholds', page_number: 99, row_number: 99 };
const inspect = packetCitationInspector(packetFor([chunk, semanticGapChunk, otherSource]));
const moved = inspect(misplaced, 'maturity', 'C1');
assert.equal(moved.repaired, true);
assert.equal(moved.quote.chunk_id, semanticGapChunk.chunk_id);
assert.equal(moved.quote.source_id, chunk.source_id);
assert.equal(moved.quote.page_number, 2);
assert.equal(moved.quote.row_number, undefined);
assert.equal(inspect({ ...misplaced, chunk_id: 'withheld-c001' }, 'maturity', 'C1').reason, 'CHUNK_NOT_IN_PACKET');
assert.equal(inspect({ ...misplaced, chunk_id: otherSource.chunk_id }, 'maturity', 'C1').reason, 'SOURCE_MISMATCH');
assert.equal(inspect({ ...misplaced, quote: 'autoscaling threshold policy' }, 'maturity', 'C1').reason, 'QUOTE_NOT_BOUND');
assert.equal(inspect({ ...misplaced, quote: misplaced.quote.toUpperCase() }, 'maturity', 'C1').reason, 'QUOTE_NOT_BOUND');
assert.equal(packetCitationInspector(packetFor([chunk, otherSource]))(misplaced, 'maturity', 'C1').reason, 'QUOTE_NOT_BOUND');
assert.equal(packetCitationInspector(packetFor([chunk, semanticGapChunk, repeat]))(misplaced, 'maturity', 'C1').reason, 'AMBIGUOUS_QUOTE');
assert.equal(inspect(derivedQuote, 'maturity', 'C1').reason, 'UNAPPROVED_DERIVED_CITATION');
assert.equal(inspect(derivedQuote, 'maturity', 'C4').quote, derivedQuote);

console.log('evidence provenance reconciliation tests passed');

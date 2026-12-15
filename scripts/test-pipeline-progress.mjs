import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const component = await readFile(new URL('../src/components/DashboardComponents.tsx', import.meta.url), 'utf8');
const analysis = await readFile(new URL('../src/services/analysisService.ts', import.meta.url), 'utf8');
const orchestrator = await readFile(new URL('../src/orchestrator.ts', import.meta.url), 'utf8');
const app = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8');
const intakeHero = await readFile(new URL('../src/components/IntakeHero.tsx', import.meta.url), 'utf8');
const report = await readFile(new URL('../src/components/ReportView.tsx', import.meta.url), 'utf8');
const exportedReport = await readFile(new URL('../src/services/exportService.ts', import.meta.url), 'utf8');
const loadingComponent = component.slice(component.indexOf('const PIPELINE_STEPS'), component.indexOf('export const TransferProtocol'));

const orderedStages = ['extraction','packetization','privacy','knowledge','analysis','evidence','calculation','synthesis','verification','finalization'];
let previous = -1;
for (const stage of orderedStages) {
  const position = loadingComponent.indexOf(`id: '${stage}'`);
  assert.ok(position > previous, `${stage} must appear in governed pipeline order`);
  previous = position;
}
assert.match(loadingComponent, /Object\.entries\(BATCH_TITLES\)/, 'domain chips must iterate the pack registry rather than a hardcoded A–F list');
assert.doesNotMatch(loadingComponent, /Six domains execute in parallel/);
assert.match(loadingComponent, /design areas execute in parallel/);
const taxonomy = JSON.parse(await readFile(new URL('../src/domain-packs/landing-zone/taxonomy.json', import.meta.url), 'utf8'));
assert.deepEqual(taxonomy.design_areas.map(area => area.id), [...'ABCDEFGH']);
assert.doesNotMatch(loadingComponent, /Claude|GPT|Sonnet|Opus|model/i);
assert.doesNotMatch(app, /Claude|GPT|Sonnet|Opus/);
assert.doesNotMatch(intakeHero, /Claude|GPT|Sonnet|Opus/);
assert.doesNotMatch(app, /Assessment Suite v1\.0/);
assert.match(report, /Landing Zone Assessment Engine v\.\{result\.meta\.engine_version\}/, 'the report identifies the version that generated the assessment');
assert.match(intakeHero, /href="\/Landing_Zone_Assessment_Summary_Report.html"/);
assert.match(intakeHero, /href="\/Landing_Zone_Assessment_Master_Data_Report.html"/);
assert.doesNotMatch(report, /Model routing mode:|Models:/);
assert.doesNotMatch(exportedReport, /Model routing mode:|Models:|Model mode /);
assert.match(orchestrator, /onProgress\(0, totalBatches\)/, 'parallel domain work must be announced before batches settle');
assert.match(orchestrator, /onProgress\(completedCount, totalBatches, batchId\)/, 'domain completion must use actual settled batches');
assert.match(orchestrator, /unavailableEvidenceCheck\(batchId, failure\.error_code\)/, 'failed domains must produce explicit unavailable evidence decisions');
assert.match(orchestrator, /catch \(error\) \{[\s\S]*?'targeted_rescan_unavailable'[\s\S]*?fallback: 'verified_downgrades'/, 'an unavailable targeted rescan must retain conservative verifier downgrades instead of failing the domain');
const integrityGatePosition = analysis.indexOf('validatePreSynthesisIntegrity(');
const effectivePacketPosition = analysis.indexOf('sourcePackets = { ...semanticPackets }');
const provenancePosition = analysis.indexOf('reconcileEvidenceProvenance(');
const calculationPosition = analysis.indexOf('scoreLandingZoneAssessment(');
const synthesisPosition = analysis.indexOf("emitProgress({ stage: 'synthesis', status: 'in_progress' })");
assert.ok(integrityGatePosition > 0 && integrityGatePosition < calculationPosition && calculationPosition < synthesisPosition, 'technical domain failures must stop before calculation and synthesis');
assert.ok(effectivePacketPosition > 0 && effectivePacketPosition < provenancePosition && provenancePosition < integrityGatePosition, 'effective semantic-gap packets must become authoritative before provenance and pre-synthesis integrity checks');
assert.ok(analysis.indexOf('applyLzForensicEvaluation(') > provenancePosition && analysis.indexOf('applyLzForensicEvaluation(') < integrityGatePosition, 'LZ evidence-authority overlay must run after provenance and before pre-synthesis integrity');
assert.match(analysis, /buildRunTrace\(\{[\s\S]*?sourcePackets,[\s\S]*?evidenceStagePackets,[\s\S]*?baselineEvidenceStagePackets,/, 'RunTrace must receive the final effective packet set and baseline packet hashes');
assert.match(analysis, /sourceParseWarnings = sourceParseWarnings\.filter\([\s\S]*?activePacketCoverageWarnings = packetCoverageWarnings\(sourcePackets\)/, 'final report warnings must be refreshed from the effective packet set');
assert.match(analysis, /checkpoint\('phase1', 'accepted'[\s\S]*?effective_source_registry_status:[\s\S]*?effective_evidence_integrity:[\s\S]*?semantic_gap_retrieval:/, 'the accepted Phase 1 checkpoint must retain effective packet lineage');
assert.match(orchestrator, /semantic_gap_retrieval\.passes\.sort\(/, 'parallel semantic-gap traces must be ordered deterministically before delivery');
assert.match(analysis, /throw new PipelineIntegrityError\('ANALYSIS_OUTPUT_INCOMPLETE', 'pre_synthesis'\)/, 'invalid Phase 1 output must terminate before synthesis');
assert.match(analysis, /safeItem\.antipattern_absence_status = item\.antipattern_absence_status/, 'sanitization must preserve validated evidence semantics');
for (const stage of orderedStages) assert.match(analysis, new RegExp(`stage: '${stage}'`));
assert.match(analysis, /checkpoint\('final_report'[\s\S]*readyRun\([\s\S]*emitProgress\(\{ stage: 'finalization', status: 'completed' \}\)/, 'finalization must complete only after the recoverable report is stored and marked ready for delivery');
assert.ok(
  analysis.indexOf('await readyRun(') < analysis.indexOf("serverLog(runId, 'info', 'pipeline_complete'"),
  'pipeline_complete must be emitted only after durable delivery readiness succeeds'
);

console.log('pipeline progress presentation tests passed');

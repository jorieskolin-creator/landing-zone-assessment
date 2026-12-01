# Forensic audit reliability plan

The 1 December 2026 run reached the Phase 1 integrity gate with two failed domains. Domain A repeated an ambiguous Gemini attempt. Domain E hit the Gemini output limit and its OpenAI fallback received HTTP 400. The production log identified commit `0237c62`.

| Increment | Changes | Acceptance |
| --- | --- | --- |
| 1. OpenAI fallback | Adapt audit and rescan schemas for strict OpenAI output. Keep the shared worker contract and evidence validation authoritative. Log a fixed category for recognized failing request parameters. | Check the actual Responses request shape and validate nullable citation fields against the existing evidence contract. Exercise the fallback with synthetic evidence before rollout. |
| 2. Provider deadlines and Gemini audit | Bound Gemini transport and provider-call time explicitly. Record safe failure categories and token counts. Trial lower thinking and shorter audit rationale with the current output cap. | Test timeout classification without provider access. In staging, compare latency, token usage, exact criterion IDs and evidence binding against the baseline. |
| 3. Domain recovery | Stop whole-domain replay after an ambiguous provider send. Wait briefly for the original governed result and protect manual recovery from repeating unresolved calls. Preserve completed domains with evidence and KB lineage for recovery with the same inputs. | Verify that ambiguity does not trigger a new dispatch, that a recovered original result is accepted only with its original binding, and that recovery reuses only validated matching results. |

Run the same five-source case after deployment. All eight domains must complete and clear the pre-synthesis gate. Exercise the fallback separately to ensure the primary model cannot mask an invalid fallback request. Keep the PDF standard-font correction outside these three increments.

Recovery checks the original attempt for a bounded interval. A run with unresolved provider work stays suspended. After a definitive domain failure, run analysis again with the original files and scope. Eligible domain checkpoints expire under the existing checkpoint retention policy, and the engine rechecks their evidence, knowledge, and routing bindings before reuse.

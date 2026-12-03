## Context

See `proposal.md` for motivation. `resolveNativeClassifier` in `src/backend-jev.ts` already queries Pi's available classifier entries and filters out the extension's emulated provider. The explicit branch accepts any eligible classifier; the unset branch stops after `selectJevModel`. The service already shares native resolution between judgment, availability, and capacity disclosure. The status formatter consumes that availability snapshot but labels an unset selection `Jev`.

## Goals / Non-Goals

**Goals:** Use one classifier-selection rule for execution and read-only inspection. Make the default deterministic without changing which Jev model an existing installation selects.

**Non-Goals:** No new settings, ranking data, retry loops, or provider integrations. Do not change timeout or threshold behavior, the LLM model picker, or provider registration.

## Decisions

1. **Extend the unset branch only.** In `resolveNativeClassifier`, keep the exact-reference branch and its endpoint override intact. If no explicit reference is set, reuse the existing Jev selector, including its provider priority and tie-breaking. If it returns no model, find the smallest full `provider/modelid` reference in the same eligible snapshot using an ordinal string comparison, not locale-sensitive sorting or registry order. Return a generic no-available-classifier diagnostic if the snapshot has no eligible model. A single snapshot is sufficient; no per-provider lookup or second discovery pass is needed. A unified sort without the Jev tier would be simpler but could silently move existing default users to a different model.
2. **Treat the Pi catalog type as the dispatch boundary.** Keep the selected classifier object and call the existing Pi `classify` path. Do not infer the dispatch API from the model name or deduplicate across chat and classifier catalogs. A llama.cpp model may legitimately expose both entries. An independently selected chat model still uses the existing LLM backend. The emulated provider is excluded before either explicit or automatic native selection to prevent self-routing.
3. **Present the resolved choice without another lookup.** `formatStatus` renders `Automatic (<provider/modelid>)` or `Automatic (unavailable)` from the service's existing snapshot. Preserve explicit-selection labels, mode suffixes, warning rules, and read-only behavior. `judge()`, `availability()`, and `describeSelection()` continue to use the same resolver with each operation's own snapshot; none pins the result for other operations.
4. **Separate selection from failover.** The resolver admits one native model, not a queue. A runtime failure follows existing mode-based handling: a forced classifier call fails, while `auto` can try the configured LLM under the existing rules. Do not alter `auto-llm` precedence or substitute another classifier when an explicit selection is unavailable.

## Risks / Trade-offs

- With no explicit selection and no Jev, `auto` can now send judgment state to a different provider than before. The resolved reference is visible in status and results. Document explicit `classifierModel` for a fixed classifier and `auto-llm` or `llm` for an LLM preference or requirement, respectively.
- A stable ordering is a tie-breaker, not a ranking of quality, price, locality, or confidence calibration. Existing numeric gates continue to use the selected adapter's fields; a threshold tuned on a different model may need retuning.
- Pi's catalog and credentials can change between operations. Status describes its current snapshot, not a reservation or guarantee of inference success.

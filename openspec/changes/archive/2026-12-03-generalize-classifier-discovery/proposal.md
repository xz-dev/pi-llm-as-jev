## Why

The judgment service already supports both Pi classifiers and tool-calling chat models, but automatic classifier discovery stops at Jev. Users with a usable non-Jev classifier should get a judgment without selecting a model by hand, and calling extensions should keep using the same `judge()` interface.

## What Changes

- Keep an explicit `classifierModel` authoritative. If it is unavailable, do not substitute another classifier; the existing mode rules still determine whether an LLM can be tried.
- When `classifierModel` is unset, keep the existing Jev preference and provider priority. If no Jev is available, select the first other available classifier in stable `provider/modelid` order. Take candidates from Pi's classifier catalog and exclude this extension's own emulated classifier.
- Make `/llm-as-jev status` show that the selection is automatic and identify the resolved classifier, including non-Jev models. Discovery does not run inference or save a selection.
- Keep the existing classifier/LLM routing and cross-backend fallback rules. Do not try a second classifier when the selected one fails. Use Pi's classifier API for catalog classifier entries, including those exposed by llama.cpp; keep the existing LLM backend for chat entries.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `judge-model-settings`: Broaden the meaning of an unset `classifierModel` and report the actual automatic selection in status.
- `judgment-service`: Allow a Pi-available non-Jev classifier to be selected by default when no Jev is available, without changing explicit selection or fallback rules.

## Impact

- Affects native model selection, status output, and their documentation and tests. In `auto` mode, a user with no explicit classifier and no available Jev may now use an available non-Jev classifier before the configured LLM.
- No changes to the client API, package identity, settings schema, or the existing `classifierBaseUrl` override. Changes to Pi's `models.json`, custom classifier registration, credentials, and provider protocols are out of scope.

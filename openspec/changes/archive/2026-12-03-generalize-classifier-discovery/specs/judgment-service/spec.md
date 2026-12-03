## MODIFIED Requirements

### Requirement: Backend selection
Modes SHALL remain `auto`, `auto-llm`, `classifier` and `llm`. `auto` SHALL prefer the selected/default native classifier; `auto-llm` SHALL prefer the independently configured LLM. Forced modes SHALL never switch family. An explicit native model SHALL be honored exactly, including compatible non-Jev classifiers; an unavailable explicit model SHALL NOT be silently replaced by another native model. When `classifierModel` is omitted, selection SHALL first apply the existing Jev identity and provider priority rules. If no Jev model is available, selection SHALL use the first remaining available classifier in ascending, locale-independent `provider/modelid` order, regardless of registry enumeration order. The emulation provider SHALL remain excluded from native selection. Compatibility SHALL require the defined answer and numerical-field semantics, not an assumption that every classifier has uniformly calibrated confidence. Availability SHALL come from Pi's registry. LLM model/thinking SHALL NOT inherit main-session settings.

Automatic modes SHALL consider each family at most once, sequentially. Missing/unavailable candidates, discovery/auth/provider errors, invalid output after the allowed repair, confirmed context overflow and timeout SHALL permit the unused alternate. Invalid requests/policy, caller cancellation, navigation and local consumer faults SHALL remain terminal. Valid negative answers and all-dropped native results SHALL count as success. Every alternate SHALL evaluate the complete immutable request, not a partial prefix or suffix. No operation SHALL rewrite settings or pin the last successful family for the next operation. Each attempt SHALL retain its selected full model identity through questions and repair.

#### Scenario: Default auto with Jev available
- **WHEN** mode is auto, no explicit classifier is configured and an available Jev-family model succeeds
- **THEN** it answers with its actual classifier identity and no LLM dispatch

#### Scenario: Automatic discovery preserves the existing Jev preference
- **WHEN** `classifierModel` is unset and Pi lists both Jev and non-Jev classifiers as available
- **THEN** automatic discovery selects the same Jev model it would have selected if only the Jev models were listed

#### Scenario: Default auto with only non-Jev classifiers
- **WHEN** mode is `auto`, `classifierModel` is unset, no Jev is available, and Pi lists one or more other available classifiers
- **THEN** the service attempts only the first eligible classifier in ascending `provider/modelid` order, and if it succeeds, returns its actual identity without calling the LLM

#### Scenario: Classifier entry shares an ID with a chat entry
- **WHEN** discovery selects a Pi classifier whose `provider/modelid` also exists in Pi's chat catalog
- **THEN** the native attempt uses Pi's classifier operation for the selected classifier entry, not the chat operation

#### Scenario: Explicit non-Jev classifier
- **WHEN** a compatible non-Jev classifier is explicitly configured and available
- **THEN** a native attempt uses that exact model

#### Scenario: Auto without a native candidate
- **WHEN** auto has no usable native candidate and a usable configured LLM
- **THEN** LLM answers and the result identifies it

#### Scenario: Missing explicit model does not select another native model
- **WHEN** an explicit classifier is unavailable but another native model exists
- **THEN** automatic mode can try only its configured LLM alternate and forced classifier mode errors

#### Scenario: Forced classifier with none available
- **WHEN** forced classifier has no usable selected/default native model
- **THEN** it returns error without LLM dispatch

#### Scenario: Emulation is not a native candidate
- **WHEN** the emulation provider appears in classifier listings or is explicitly selected as native
- **THEN** it is excluded and never recursively dispatched as native

#### Scenario: Native failure is not fallback permission
- **WHEN** forced classifier fails authentication, transport or validation
- **THEN** it errors without another native model or LLM attempt

#### Scenario: Native runtime failure permits one LLM attempt
- **WHEN** auto's native attempt fails, another native classifier is available, and its configured LLM succeeds
- **THEN** no second classifier is attempted, and only the complete LLM answers and actual identity are returned

#### Scenario: Selected identity survives registry changes
- **WHEN** registry results change between questions or during repair
- **THEN** that attempt retains its initially selected backend/model identity

#### Scenario: Auto-llm prefers LLM
- **WHEN** auto-llm has two usable candidates and LLM succeeds
- **THEN** no native inference is dispatched

#### Scenario: Auto-llm with no usable LLM
- **WHEN** auto-llm's LLM is unset, unknown or lacks credentials, and selected/default native is usable
- **THEN** native answers without main-model substitution or disabling automatic classifier discovery

#### Scenario: LLM runtime failure permits one native attempt
- **WHEN** auto-llm's LLM fails after permitted repair and native succeeds
- **THEN** only native's complete answers and identity are returned

#### Scenario: Both backend attempts fail
- **WHEN** both candidates fail in either automatic mode
- **THEN** error contains no answers and a redacted summary of both outcomes, with neither family tried again

#### Scenario: Forced backend fails
- **WHEN** a forced family fails while the other is usable
- **THEN** the failure remains terminal

#### Scenario: No failover for valid business outcomes
- **WHEN** valid false answers or an all-dropped native result is returned
- **THEN** that successful business outcome is final without consulting the alternate

#### Scenario: Invalid request does not select an alternate
- **WHEN** a request or threshold policy is invalid
- **THEN** neither backend runs inference

#### Scenario: Next call restores configured priority
- **WHEN** a previous call succeeded through fallback
- **THEN** the next call starts with its current configured preference

#### Scenario: Runtime failure and full fallback
- **WHEN** primary fails after answering part of a multi-question request
- **THEN** its alternate evaluates all original questions against the original state once

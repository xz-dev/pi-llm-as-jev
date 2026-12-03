## 1. Generalize native classifier discovery

- [x] 1.1 Update the unset-selection branch of `resolveNativeClassifier` in `src/backend-jev.ts` according to `specs/judgment-service/spec.md` and `design.md`. Extend `test/native-selector.test.ts` to verify unchanged Jev priority with mixed candidates, selection of a non-Jev classifier when it is the only candidate, stable ordering across reversed catalogs, exclusion of the emulated classifier, and no same-family substitution for an unavailable explicit selection.
- [x] 1.2 Verify the shared resolver at the service boundary in `test/service.test.ts` and `test/capacity-disclosure.test.ts`: a discovered non-Jev model uses Pi `classify`, even with a matching chat catalog entry; availability, capacity, and successful execution identify that model under the same catalog. Verify that a native failure never tries a second classifier and continues to respect the existing forced and automatic mode rules.

## 2. Expose and document the automatic selection

- [x] 2.1 Update the classifier row in `src/ui.ts` to use the existing availability snapshot as specified in `specs/judge-model-settings/spec.md`. Update `test/ui.test.ts` and the command regression in `test/index.test.ts` to verify the automatic label and resolved reference, no-candidate and explicit-unavailable display, and that status sends no inference and writes no settings.
- [x] 2.2 Update `README.md` to explain automatic classifier discovery, how it can change which backend receives a judgment, and how to keep a fixed classifier or prefer the LLM. Verify the examples and behavior descriptions match the resolver and status output.

## 3. Verify the integrated change

- [x] 3.1 Run `npm run check` and `openspec validate generalize-classifier-discovery --strict`. Review the diff for unchanged client API, settings schema, endpoint override, and provider registration.

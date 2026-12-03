import assert from "node:assert/strict";
import test from "node:test";
import {
	type AuthResolvingRegistry,
	credentialValuesFromAuth,
	REDACTED_PLACEHOLDER,
	RedactionKeyCollisionError,
	redactBoundedDiagnostic,
	redactDiagnostic,
	redactJson,
	redactString,
	resolveKnownSecrets,
} from "../src/redaction.ts";

test("redactString replaces every occurrence of each secret", () => {
	assert.equal(
		redactString("a SECRET1 b SECRET1 c", ["SECRET1"]),
		`a ${REDACTED_PLACEHOLDER} b ${REDACTED_PLACEHOLDER} c`,
	);
	assert.equal(redactString("clean", ["S"]), "clean");
	assert.equal(redactString("empty secret stays", [""]), "empty secret stays");
});

test("redactBoundedDiagnostic checks the entire compact form before publishing it", () => {
	const detailed = { text: "oversized ".repeat(20) };
	const compact = { text: "llm: failed;\nclassifier: unavailable" };
	assert.equal(
		redactBoundedDiagnostic(
			detailed,
			compact,
			[";\nclassifier", "REDACTED"],
			80,
		),
		"llm: failed[MASKED]: unavailable",
	);
	assert.equal(
		redactBoundedDiagnostic(
			detailed,
			compact,
			[";\nclassifier", "REDACTED", "MASKED"],
			80,
		),
		"judgment request rejected",
	);
});

test("redactBoundedDiagnostic checks final size against credentials known at publication", () => {
	const detailed = { text: `llm ref~: failed; classifier: unavailable` };
	const compact = { text: "llm: failed; classifier: unavailable" };
	const maxLength = detailed.text.length;
	assert.equal(
		redactBoundedDiagnostic(detailed, compact, [], maxLength),
		detailed.text,
	);
	assert.equal(
		redactBoundedDiagnostic(detailed, compact, ["~"], maxLength),
		compact.text,
	);
});

test("redactDiagnostic verifies the fallback against known credentials", () => {
	const secrets = ["-middle-", "before[REDACTED]after", ""];
	assert.equal(
		redactDiagnostic("before-middle-after", secrets),
		"judgment request rejected",
	);
	assert.equal(
		redactDiagnostic("before-middle-after", [...secrets, "request"]),
		"",
	);
	assert.equal(
		redactDiagnostic("ordinary -middle- diagnostic", secrets),
		"ordinary [REDACTED] diagnostic",
	);
});

test("redactDiagnostic checks an alternate rendering of the original text", () => {
	const text = "before-middle-after";
	const secrets = ["-middle-", "before[REDACTED]after"];
	assert.equal(
		redactDiagnostic(text, secrets, "[MASKED]"),
		"before[MASKED]after",
	);
	assert.equal(
		redactDiagnostic(text, [...secrets, "before[MASKED]after"], "[MASKED]"),
		"judgment request rejected",
	);
});

test("redactString unions overlapping credential spans in any collection order", () => {
	// A shorter credential that prefixes a longer one must never mask the
	// longer match: replacement happens only after all spans are unioned.
	for (const secrets of [
		["shared-head", "shared-head-llmtail"],
		["shared-head-llmtail", "shared-head"],
	]) {
		assert.equal(
			redactString("note shared-head-llmtail end", secrets),
			`note ${REDACTED_PLACEHOLDER} end`,
		);
	}
	// Crossing overlaps union into one placeholder as well.
	for (const secrets of [
		["abcd", "cdefg"],
		["cdefg", "abcd"],
	]) {
		assert.equal(
			redactString("x abcdefg y", secrets),
			`x ${REDACTED_PLACEHOLDER} y`,
		);
	}
	// A credential contained inside a larger one is covered by its span.
	for (const secrets of [
		["secret", "top-secret-whole"],
		["top-secret-whole", "secret"],
	]) {
		assert.equal(
			redactString("the top-secret-whole value", secrets),
			`the ${REDACTED_PLACEHOLDER} value`,
		);
	}
});

test("redactString keeps non-overlapping occurrences as separate placeholders", () => {
	// Adjacent but non-overlapping spans are not one credential mass.
	assert.equal(
		redactString("AAABBB", ["AAA", "BBB"]),
		`${REDACTED_PLACEHOLDER}${REDACTED_PLACEHOLDER}`,
	);
	assert.equal(
		redactString("aa x aa", ["aa"]),
		`${REDACTED_PLACEHOLDER} x ${REDACTED_PLACEHOLDER}`,
	);
	assert.equal(redactString("nothing here", ["zzz"]), "nothing here");
});

test("redactJson walks nested objects, arrays, keys and values", () => {
	const input = {
		token: "sk-live-123",
		nested: { note: "uses sk-live-123 here", safe: 42 },
		list: ["sk-live-123", null, true],
	};
	const out = redactJson(input, ["sk-live-123"]);
	assert.equal(out.token, REDACTED_PLACEHOLDER);
	assert.ok(String(out.nested.note).includes(REDACTED_PLACEHOLDER));
	assert.equal(out.nested.safe, 42);
	assert.equal(out.list[0], REDACTED_PLACEHOLDER);
	assert.equal(out.list[1], null);
	assert.equal(out.list[2], true);
});

test("redactJson preserves legal own keys like __proto__", () => {
	const input = JSON.parse('{"__proto__":"has sk-1","safe":"ok"}');
	const out = redactJson(input, ["sk-1"]);
	assert.ok(Object.hasOwn(out, "__proto__"));
	assert.equal(
		Object.getOwnPropertyDescriptor(out, "__proto__")?.value,
		`has ${REDACTED_PLACEHOLDER}`,
	);
	assert.equal(Object.getPrototypeOf(out), Object.prototype);
});

test("redactJson rejects colliding own keys rather than overwriting a fact", () => {
	const input = {
		"fixture-short": "first fact",
		"fixture-short-long": "second fact",
	};
	assert.throws(
		() => redactJson(input, ["fixture-short", "fixture-short-long"]),
		RedactionKeyCollisionError,
	);
});

test("redactJson does not mutate the input", () => {
	const input = { a: "sk-2" };
	redactJson(input, ["sk-2"]);
	assert.equal(input.a, "sk-2");
});

test("redactJson preserves shared references that are not cycles", () => {
	const shared = { note: "fixture-key" };
	const list = [shared];
	const input = { first: shared, second: shared, arrays: [list, list] };
	const out = redactJson(input, ["fixture-key"]);
	assert.deepEqual(out, {
		first: { note: REDACTED_PLACEHOLDER },
		second: { note: REDACTED_PLACEHOLDER },
		arrays: [
			[{ note: REDACTED_PLACEHOLDER }],
			[{ note: REDACTED_PLACEHOLDER }],
		],
	});
	assert.equal(shared.note, "fixture-key");
});

test("resolveKnownSecrets collects api keys through the registry only", async () => {
	const registry: AuthResolvingRegistry = {
		getProviders: () => [{ id: "alpha" }, { id: "beta" }, { id: "gamma" }],
		getAuth: async (id) => {
			// Bulk collection stays apiKey-only; header credentials belong to
			// the selected-provider seam, not every enumerated provider.
			if (id === "alpha")
				return {
					auth: {
						apiKey: "KEY-A",
						headers: { authorization: "Bearer HEADER-OUT-OF-SCOPE" },
					},
				};
			if (id === "beta") return {}; // no key resolved
			throw new Error("auth store down");
		},
	};
	const secrets = await resolveKnownSecrets(registry);
	assert.deepEqual(secrets, ["KEY-A"]);
});

test("resolveKnownSecrets with no provider list resolves nothing", async () => {
	const registry: AuthResolvingRegistry = {
		getAuth: async () => ({ auth: { apiKey: "X" } }),
	};
	assert.deepEqual(await resolveKnownSecrets(registry), []);
});

test("credentialValuesFromAuth extracts header credential material only", () => {
	const values = credentialValuesFromAuth({
		apiKey: "KEY-A",
		headers: {
			Authorization: "Bearer TOKEN-B",
			"cf-aig-authorization": "Bearer TOKEN-C",
			"x-api-key": "TOKEN-D",
			// Null means header removal; content/routing headers are not credentials.
			"x-goog-api-key": null,
			"content-type": "application/json",
			"x-provider-routing": "eu-west",
		},
	});
	assert.deepEqual(values.sort(), ["KEY-A", "TOKEN-B", "TOKEN-C", "TOKEN-D"]);
	// Header names match case-insensitively; a scheme-less value is whole.
	assert.deepEqual(
		credentialValuesFromAuth({ headers: { authorization: "TOKEN-E" } }),
		["TOKEN-E"],
	);
	assert.deepEqual(credentialValuesFromAuth(undefined), []);
	assert.deepEqual(credentialValuesFromAuth({}), []);
});

test("credentialValuesFromAuth trims before stripping a scheme", () => {
	// Configured literal header values can carry leading whitespace; the
	// token must still be extracted, or state holding only it would leak.
	assert.deepEqual(
		credentialValuesFromAuth({
			headers: { authorization: "  Bearer TOKEN-LEAD" },
		}),
		["TOKEN-LEAD"],
	);
	assert.deepEqual(
		credentialValuesFromAuth({
			headers: { "cf-aig-authorization": "\tBearer TOKEN-TAB  " },
		}),
		["TOKEN-TAB"],
	);
});

test("credentialValuesFromAuth treats api-key values as opaque wholes", () => {
	// Internal whitespace is part of the credential, never a delimiter.
	assert.deepEqual(
		credentialValuesFromAuth({
			headers: { "x-api-key": "secret-left secret-right" },
		}),
		["secret-left secret-right"],
	);
	assert.deepEqual(
		credentialValuesFromAuth({ headers: { "api-key": "  spaced  " } }),
		["spaced"],
	);
	// An unrecognized authorization scheme is not stripped: the composite
	// value itself is the opaque secret.
	assert.deepEqual(
		credentialValuesFromAuth({
			headers: { authorization: "Token opaque-composite" },
		}),
		["Token opaque-composite"],
	);
	// A bare scheme word carries no credential material.
	assert.deepEqual(
		credentialValuesFromAuth({ headers: { authorization: "Bearer" } }),
		[],
	);
	assert.deepEqual(
		credentialValuesFromAuth({ headers: { "x-api-key": "   " } }),
		[],
	);
});

test("credentialValuesFromAuth extracts x-goog-api-key and Basic material", () => {
	// Google's SDK authenticates with an explicit x-goog-api-key header;
	// the value is opaque like any other api-key header.
	assert.deepEqual(
		credentialValuesFromAuth({ headers: { "X-Goog-Api-Key": "GOOG-KEY" } }),
		["GOOG-KEY"],
	);
	assert.deepEqual(
		credentialValuesFromAuth({
			headers: { "x-goog-api-key": "goog left right" },
		}),
		["goog left right"],
	);
	// Basic scheme: the encoded value is extracted verbatim, never decoded.
	assert.deepEqual(
		credentialValuesFromAuth({
			headers: { authorization: "Basic Zm9vLWJhcg==" },
		}),
		["Zm9vLWJhcg=="],
	);
	assert.deepEqual(
		credentialValuesFromAuth({
			headers: { authorization: "  basic Zm9vLWJhcg==  " },
		}),
		["Zm9vLWJhcg=="],
	);
	// A bare scheme word alone carries no credential material.
	assert.deepEqual(
		credentialValuesFromAuth({ headers: { authorization: "Basic" } }),
		[],
	);
});

test("credentialValuesFromAuth never treats public key metadata as credentials", () => {
	// Exact name matching only: `x-api-key-id` names a public key, not a
	// secret, and must not join the redaction set.
	assert.deepEqual(
		credentialValuesFromAuth({
			headers: {
				"x-api-key-id": "public-id",
				"x-authorization-scheme": "bearer",
				"not-authorization": "Bearer nope",
			},
		}),
		[],
	);
});

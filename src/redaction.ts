/**
 * Known-key redaction (design D9). Key values are resolved through Pi's
 * registry auth (`getAuth`), never by separate endpoint/env fallback code.
 * Every resolved api-key value is replaced by a placeholder in outgoing
 * fixed state, evidence, questions and returned error messages; credential
 * values are never logged.
 */

/** Registry slice that can resolve provider auth. */
export interface AuthResolvingRegistry {
	getAuth(providerId: string): Promise<
		| {
				auth?: {
					apiKey?: string;
					headers?: Record<string, string | null>;
				};
		  }
		| undefined
	>;
	getProviders?(): readonly { id: string }[];
}

/**
 * Credential-bearing auth header names, exact case-insensitive matches of
 * the names pi-ai's providers emit for credential material. No substring
 * matching: a public metadata header such as `x-api-key-id` is not a
 * credential and must not join the redaction set.
 */
const AUTHORIZATION_HEADER_NAMES = new Set([
	"authorization",
	"cf-aig-authorization",
]);
// Google's SDK authenticates through an explicit x-goog-api-key header.
const API_KEY_HEADER_NAMES = new Set([
	"x-api-key",
	"api-key",
	"x-goog-api-key",
]);

/** Known authorization schemes whose scheme word itself carries no secret. */
const AUTHORIZATION_SCHEME = /^(bearer|basic)\s+(.+)$/is;

/**
 * Extract credential material from one resolved Pi auth result: the api key
 * plus the secret portion of credential-bearing headers. Header values are
 * trimmed first — configured literal headers can carry leading whitespace —
 * then treated as opaque wholes: internal whitespace is part of the secret,
 * never a delimiter. Only a recognized authorization scheme prefix
 * (`Bearer` or `Basic`) is stripped from authorization headers — the encoded
 * Basic value is redacted verbatim, never decoded — and redacting the token
 * already rewrites the composite header string wherever it appears. API-key
 * headers never have a scheme stripped — their value is the credential. A
 * null header value means removal and carries no secret; non-credential
 * headers (content-type, routing metadata, public key metadata) are never
 * collected, so their ordinary values cannot corrupt redacted state. Values
 * are used in-memory only, never logged or persisted.
 */
export function credentialValuesFromAuth(
	auth:
		| {
				apiKey?: string;
				headers?: Record<string, string | null>;
		  }
		| undefined,
): string[] {
	const values: string[] = [];
	const key = auth?.apiKey;
	if (typeof key === "string" && key.length > 0) values.push(key);
	for (const [name, value] of Object.entries(auth?.headers ?? {})) {
		if (value === null) continue;
		const lower = name.toLowerCase();
		const isAuthorization = AUTHORIZATION_HEADER_NAMES.has(lower);
		if (!isAuthorization && !API_KEY_HEADER_NAMES.has(lower)) continue;
		const trimmed = value.trim();
		if (trimmed.length === 0) continue;
		if (isAuthorization) {
			const scheme = AUTHORIZATION_SCHEME.exec(trimmed);
			if (scheme) {
				const secret = scheme[2].trim();
				if (secret.length > 0) values.push(secret);
			} else if (!/^(?:bearer|basic)$/i.test(trimmed)) {
				// No recognized scheme: the value is opaque credential material.
				// A bare scheme word alone carries no secret.
				values.push(trimmed);
			}
		} else {
			values.push(trimmed);
		}
	}
	return values;
}

export const REDACTED_PLACEHOLDER = "[REDACTED]";

/**
 * Redact one string against known secrets. Every literal occurrence is
 * matched against the ORIGINAL text first and strictly overlapping spans
 * are unioned before replacement, so a shorter credential can never mask
 * a longer one that contains or crosses it, regardless of the order the
 * credentials were collected in. Adjacent but non-overlapping occurrences
 * stay separate placeholders, matching per-secret replacement behavior.
 */
export function redactString(text: string, secrets: readonly string[]): string {
	return redactStringWithPlaceholder(text, secrets, REDACTED_PLACEHOLDER);
}

type TextRange = [start: number, end: number];

function credentialSpans(
	text: string,
	secrets: readonly string[],
): TextRange[] {
	const spans: TextRange[] = [];
	for (const secret of secrets) {
		if (secret.length === 0) continue;
		let index = text.indexOf(secret);
		while (index !== -1) {
			spans.push([index, index + secret.length]);
			index = text.indexOf(secret, index + 1);
		}
	}
	spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
	const merged: TextRange[] = [];
	for (const [start, finish] of spans) {
		const open = merged[merged.length - 1];
		if (open && start < open[1]) {
			// Overlapping or contained: one credential mass, one marker.
			open[1] = Math.max(open[1], finish);
		} else {
			merged.push([start, finish]);
		}
	}
	return merged;
}

function redactStringWithPlaceholder(
	text: string,
	secrets: readonly string[],
	placeholder: string,
): string {
	return maskSpans(text, credentialSpans(text, secrets), placeholder);
}

function maskSpans(
	text: string,
	spans: readonly TextRange[],
	placeholder: string,
): string {
	let out = "";
	let cursor = 0;
	for (const [start, finish] of spans) {
		out += text.slice(cursor, start) + placeholder;
		cursor = finish;
	}
	return out + text.slice(cursor);
}

function containsKnownCredential(
	text: string,
	secrets: readonly string[],
): boolean {
	return secrets.some((secret) => secret.length > 0 && text.includes(secret));
}

/** The placeholder and its surroundings can form a different known credential. */
export function redactDiagnostic(
	text: string,
	secrets: readonly string[],
	alternatePlaceholder?: string,
): string {
	return renderRedactedDiagnostic([{ text }], secrets, alternatePlaceholder);
}

export interface DiagnosticCandidate {
	text: string;
	/** Original outcome reason ranges that must survive masking intact. */
	requiredReasons?: readonly TextRange[];
}

/** Prefer complete detail; never truncate a diagnostic into credential fragments. */
export function redactBoundedDiagnostic(
	detailed: DiagnosticCandidate,
	compact: DiagnosticCandidate,
	secrets: readonly string[],
	maxLength: number,
): string {
	return renderRedactedDiagnostic(
		[detailed, compact],
		secrets,
		"[MASKED]",
		maxLength,
	);
}

function renderRedactedDiagnostic(
	candidates: readonly DiagnosticCandidate[],
	secrets: readonly string[],
	alternatePlaceholder?: string,
	maxLength?: number,
): string {
	const placeholders =
		alternatePlaceholder === undefined
			? [REDACTED_PLACEHOLDER]
			: [REDACTED_PLACEHOLDER, alternatePlaceholder];
	for (const { text, requiredReasons } of candidates) {
		// Match across separators before normalization can split a credential.
		const spans = credentialSpans(text, secrets);
		if (
			requiredReasons?.some(([start, end]) =>
				spans.some(([from, to]) => from < end && to > start),
			)
		)
			continue;
		for (const placeholder of placeholders) {
			const redacted = maskSpans(text, spans, placeholder);
			const message =
				maxLength === undefined
					? redacted
					: redacted.replace(/\s+/g, " ").trim();
			if (
				(maxLength === undefined || message.length <= maxLength) &&
				!containsKnownCredential(message, secrets)
			)
				return message;
		}
	}
	const fallback = "judgment request rejected";
	return (maxLength !== undefined && fallback.length > maxLength) ||
		containsKnownCredential(fallback, secrets)
		? ""
		: fallback;
}

export class RedactionError extends Error {}

export class RedactionKeyCollisionError extends RedactionError {
	constructor() {
		super("request keys are ambiguous after credential redaction");
	}
}

function redactJsonString(text: string, secrets: readonly string[]): string {
	const redacted = redactString(text, secrets);
	if (containsKnownCredential(redacted, secrets))
		throw new RedactionError("request cannot be safely redacted");
	return redacted;
}

function redactUnknown(
	value: unknown,
	secrets: readonly string[],
	seen?: WeakSet<object>,
): unknown {
	if (typeof value === "string") return redactJsonString(value, secrets);
	if (Array.isArray(value)) {
		if (seen?.has(value)) return undefined; // cyclic caller data
		const next = seen ?? new WeakSet();
		next.add(value);
		const out = value.map((v) => redactUnknown(v, secrets, next));
		next.delete(value);
		return out;
	}
	if (value !== null && typeof value === "object") {
		if (seen?.has(value)) return undefined; // cyclic caller data
		const next = seen ?? new WeakSet();
		next.add(value);
		const out: Record<string, unknown> = {};
		for (const [key, v] of Object.entries(value)) {
			// Redact the key name too: a key can itself be a secret value.
			const redactedKey = redactJsonString(key, secrets);
			if (Object.hasOwn(out, redactedKey))
				throw new RedactionKeyCollisionError();
			Object.defineProperty(out, redactedKey, {
				value: redactUnknown(v, secrets, next),
				enumerable: true,
				writable: true,
				configurable: true,
			});
		}
		next.delete(value);
		return out;
	}
	return value;
}

/** Redact JSON strings and own keys; reject unsafe replacements and key collisions. */
export function redactJson<T>(value: T, secrets: readonly string[]): T {
	return redactUnknown(value, secrets) as T;
}

/**
 * Collect known provider api-key values through Pi's registry. Values are
 * used in-memory only, never logged or persisted. Unavailable resolution is
 * skipped (redaction is best-effort over what Pi can resolve).
 */
export async function resolveKnownSecrets(
	registry: AuthResolvingRegistry,
): Promise<string[]> {
	const providers = registry.getProviders?.() ?? [];
	const secrets: string[] = [];
	await Promise.all(
		providers.map(async (provider) => {
			try {
				const auth = await registry.getAuth(provider.id);
				const key = auth?.auth?.apiKey;
				if (typeof key === "string" && key.length > 0) secrets.push(key);
			} catch {
				// Auth resolution failure never breaks judgment; skip provider.
			}
		}),
	);
	return secrets;
}

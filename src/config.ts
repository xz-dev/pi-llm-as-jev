/**
 * Settings for the judgment service, stored at `<agentDir>/llm-as-jev.json`.
 *
 * Model references split on their FIRST slash: `provider/modelid` where the
 * model id itself may contain slashes (design D8). `classifierModel` and the
 * LLM `model` are independent slots: configuring one never mutates the other,
 * and the file never inherits the main-session model or thinking level.
 *
 * Any invalid KNOWN field invalidates the whole file: all known fields fall
 * back to defaults rather than partially accepting it (spec
 * judge-model-settings/Configuration file). Unknown extra keys are preserved
 * on save and never by themselves make the file invalid. An explicit
 * `classifierModel` absent from Pi's catalog is preserved as an unavailable
 * explicit selection, not erased.
 */

import { readFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { homedir } from "node:os";

/** Declared context limits for one exact `provider/modelid` reference. */
export interface ContextLimitProfile {
	request?: number;
	stateAndLongestQuestion?: number;
}

/** Exact provider/model references; an override replaces the default profile. */
export type ContextLimitOverrides = Record<string, ContextLimitProfile>;

/** Per-backend-slot waiting configuration (version two). */
export interface BackendTimeouts {
	/**
	 * Generation-progress idle duration (ms). Renewed only by nonempty
	 * generated text/reasoning/tool-argument deltas or a validated completed
	 * question answer; heartbeats, headers, empty events and request starts
	 * never renew it.
	 */
	idleTimeoutMs?: number;
	/**
	 * Optional whole-model-attempt hard limit (ms) over setup, every question
	 * and the single permitted output repair. Absent means NO hard limit.
	 */
	modelTimeoutMs?: number;
}

export type JudgmentMode = "auto" | "auto-llm" | "classifier" | "llm";
export type JudgmentThinkingLevel =
	| "off"
	| "minimal"
	| "low"
	| "medium"
	| "high"
	| "xhigh"
	| "max";

export const DEFAULT_MODE: JudgmentMode = "auto";
/** Native classifier default generation-progress idle window (ms). */
export const DEFAULT_CLASSIFIER_IDLE_TIMEOUT_MS = 10_000;
/** LLM default generation-progress idle window (ms). */
export const DEFAULT_LLM_IDLE_TIMEOUT_MS = 15_000;
/** Largest accepted timer duration (platform setTimeout range). */
export const MAX_TIMEOUT_MS = 2_147_483_647;

/** Legacy field surface for the explicit migration diagnostic. */
export const LEGACY_TIMEOUT_FIELD = "timeoutMs";

export interface JudgmentConfig {
	mode: JudgmentMode;
	/** Optional explicit native classifier `provider/modelid`. Unset means
	 * automatic discovery (Jev-preferred, then any classifier); an
	 * unavailable explicit reference stays selected
	 * (for diagnostics) and never silently resolves to another native model. */
	classifierModel?: string;
	/** Model id portion of `classifierModel`, without the provider prefix. */
	classifierModelId?: string;
	/** Provider portion of `classifierModel`, before the first slash. */
	classifierProvider?: string;
	/** Optional http(s) base URL replacing the explicit `classifierModel`'s
	 * catalog endpoint (third-party/proxy host of the same API). Requires
	 * `classifierModel`; credentials still come from that provider in Pi. */
	classifierBaseUrl?: string;
	/** `provider/modelid`; unset means no LLM backend is available — the
	 * service must never fall back to the main-session model. */
	model?: string;
	/** Model id portion of `model`, without the provider prefix. */
	modelId?: string;
	/** Provider portion of `model`, before the first slash. */
	provider?: string;
	thinkingLevel: JudgmentThinkingLevel;
	/** Backend-slot waiting policies; each key is optional per slot. */
	timeouts?: {
		classifier?: BackendTimeouts;
		llm?: BackendTimeouts;
	};
	contextLimits?: ContextLimitOverrides;
}

/**
 * Effective waiting policy for one backend family. `modelTimeoutMs`
 * undefined means NO hard limit — never derived from idle or host settings.
 */
export interface EffectiveTimeouts {
	idleTimeoutMs: number;
	modelTimeoutMs?: number;
}

/**
 * Resolve the effective per-attempt waiting policy. Precedence: caller
 * option > configured backend slot > idle default / no hard limit. Each
 * attempted family resolves independently; fallback never inherits spent
 * time or another family's policy fields unless the same caller override
 * applies to both.
 */
export function resolveTimeouts(
	config: JudgmentConfig,
	backend: "classifier" | "llm",
	caller: { idleTimeoutMs?: number; modelTimeoutMs?: number } | undefined,
): EffectiveTimeouts {
	const slot = config.timeouts?.[backend];
	return {
		idleTimeoutMs:
			caller?.idleTimeoutMs ??
			slot?.idleTimeoutMs ??
			(backend === "classifier"
				? DEFAULT_CLASSIFIER_IDLE_TIMEOUT_MS
				: DEFAULT_LLM_IDLE_TIMEOUT_MS),
		modelTimeoutMs: caller?.modelTimeoutMs ?? slot?.modelTimeoutMs,
	};
}

export interface ConfigDiagnostic {
	message: string;
}

export interface LoadedConfig {
	config: JudgmentConfig;
	/** Diagnostics for the invalid file; empty when the file is clean. */
	diagnostics: ConfigDiagnostic[];
	/** True when no file exists and defaults were applied. */
	defaults: boolean;
	/**
	 * True while the legacy top-level `timeoutMs` field is present. Other
	 * settings still apply, but inference must refuse until the field is
	 * removed or replaced with explicit `timeouts` members.
	 */
	migrationRequired?: boolean;
}

const MODES: readonly JudgmentMode[] = [
	"auto",
	"auto-llm",
	"classifier",
	"llm",
];
const LEVELS: readonly JudgmentThinkingLevel[] = [
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
];
const KNOWN_KEYS = [
	"mode",
	"classifierModel",
	"classifierBaseUrl",
	"model",
	"thinkingLevel",
	"timeoutMs",
	"timeouts",
	"contextLimits",
] as const;
let saveSeq = 0;

/**
 * Resolve `<agentDir>`: `PI_CODING_AGENT_DIR` or `~/.pi/agent`. Windows has no
 * `HOME` unless a shell injects it, so fall back to `os.homedir()` like Pi.
 */
export function agentDir(): string {
	const env = process.env.PI_CODING_AGENT_DIR;
	if (env && env.trim() !== "") {
		return env;
	}
	const home = (process.env.HOME || homedir()).replace(/\\/g, "/");
	return home === "" ? "" : `${home.replace(/\/+$/, "")}/.pi/agent`;
}

export function configFilePath(dir = agentDir()): string {
	return dir === "" ? "llm-as-jev.json" : `${dir}/llm-as-jev.json`;
}

function defaultConfig(): JudgmentConfig {
	return {
		mode: DEFAULT_MODE,
		thinkingLevel: "off",
	};
}

function parseModelReference(
	value: string,
	field: string,
	diagnostics: ConfigDiagnostic[],
): { provider?: string; modelId?: string } {
	const slash = value.indexOf("/");
	if (slash <= 0 || slash === value.length - 1) {
		diagnostics.push({
			message: `llm-as-jev.json: ${field} "${value}" is not in provider/modelid form; using default settings`,
		});
		return {};
	}
	return { provider: value.slice(0, slash), modelId: value.slice(slash + 1) };
}

/** Validate one model reference field; returns the split parts when valid. */
function readModelField(
	obj: Record<string, unknown>,
	field: "classifierModel" | "model",
	diagnostics: ConfigDiagnostic[],
): { ok: boolean; provider?: string; modelId?: string } {
	const value = obj[field];
	if (value === undefined) return { ok: true };
	if (typeof value !== "string" || value.trim() === "") {
		diagnostics.push({
			message: `llm-as-jev.json: ${field} ${JSON.stringify(value)} is not a non-empty string; using default settings`,
		});
		return { ok: false };
	}
	const ref = parseModelReference(value, field, diagnostics);
	if (ref.provider === undefined) return { ok: false };
	return { ok: true, provider: ref.provider, modelId: ref.modelId };
}

function readHttpUrl(value: unknown): string | undefined {
	if (typeof value !== "string" || value.trim() === "") return undefined;
	try {
		const url = new URL(value.trim());
		return url.protocol === "http:" || url.protocol === "https:"
			? value.trim()
			: undefined;
	} catch {
		return undefined;
	}
}

function readContextLimits(value: unknown): ContextLimitOverrides | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		return undefined;
	const entries = Object.entries(value);
	const limits: [string, ContextLimitOverrides[string]][] = [];
	for (const [ref, profile] of entries) {
		const slash = ref.indexOf("/");
		if (
			slash <= 0 ||
			slash === ref.length - 1 ||
			profile === null ||
			typeof profile !== "object" ||
			Array.isArray(profile)
		)
			return undefined;
		const fields = Object.entries(profile);
		if (
			!fields.length ||
			fields.some(
				([key, limit]) =>
					!["request", "stateAndLongestQuestion"].includes(key) ||
					typeof limit !== "number" ||
					!Number.isSafeInteger(limit) ||
					limit <= 0,
			)
		)
			return undefined;
		limits.push([ref, Object.fromEntries(fields)]);
	}
	return Object.fromEntries(limits);
}

/**
 * Validate a raw config object into effective settings plus diagnostics.
 * All-or-defaults: one invalid KNOWN field discards every known field;
 * unknown extras are tolerated and never trigger diagnostics.
 */
export function validateConfig(raw: unknown): LoadedConfig {
	const diagnostics: ConfigDiagnostic[] = [];
	const config = defaultConfig();
	const fields: {
		mode?: JudgmentMode;
		classifierModel?: { provider: string; modelId: string };
		classifierBaseUrl?: string;
		model?: { provider: string; modelId: string };
		thinkingLevel?: JudgmentThinkingLevel;
		timeouts?: JudgmentConfig["timeouts"];
		contextLimits?: ContextLimitOverrides;
	} = {};
	let migrationRequired = false;
	let invalid = false;

	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
		diagnostics.push({
			message:
				"llm-as-jev.json: root is not a JSON object; using default settings",
		});
		return { config, diagnostics, defaults: false };
	}
	const obj = raw as Record<string, unknown>;

	if (obj.mode !== undefined) {
		if (
			typeof obj.mode === "string" &&
			MODES.includes(obj.mode as JudgmentMode)
		) {
			fields.mode = obj.mode as JudgmentMode;
		} else {
			invalid = true;
			diagnostics.push({
				message: `llm-as-jev.json: unknown mode ${JSON.stringify(obj.mode)} (expected auto|auto-llm|classifier|llm); using default settings`,
			});
		}
	}

	const classifier = readModelField(obj, "classifierModel", diagnostics);
	if (!classifier.ok) invalid = true;
	else if (classifier.provider !== undefined)
		fields.classifierModel = {
			provider: classifier.provider,
			modelId: classifier.modelId as string,
		};

	if (obj.classifierBaseUrl !== undefined) {
		const url = readHttpUrl(obj.classifierBaseUrl);
		if (!url) {
			invalid = true;
			diagnostics.push({
				message: `llm-as-jev.json: classifierBaseUrl ${JSON.stringify(obj.classifierBaseUrl)} is not an http(s) URL; using default settings`,
			});
		} else if (obj.classifierModel === undefined) {
			invalid = true;
			diagnostics.push({
				message:
					"llm-as-jev.json: classifierBaseUrl requires classifierModel; using default settings",
			});
		} else fields.classifierBaseUrl = url;
	}

	const llm = readModelField(obj, "model", diagnostics);
	if (!llm.ok) invalid = true;
	else if (llm.provider !== undefined)
		fields.model = {
			provider: llm.provider,
			modelId: llm.modelId as string,
		};

	if (obj.thinkingLevel !== undefined) {
		if (
			typeof obj.thinkingLevel === "string" &&
			LEVELS.includes(obj.thinkingLevel as JudgmentThinkingLevel)
		) {
			fields.thinkingLevel = obj.thinkingLevel as JudgmentThinkingLevel;
		} else {
			invalid = true;
			diagnostics.push({
				message: `llm-as-jev.json: unknown thinkingLevel ${JSON.stringify(obj.thinkingLevel)} (expected one of ${LEVELS.join("|")}); using default settings`,
			});
		}
	}

	// Legacy top-level `timeoutMs` had two incompatible meanings (native
	// whole-call deadline vs LLM inactivity). It is never silently mapped or
	// dropped: presence requires explicit migration. Other valid known fields
	// still apply; inference callers must refuse until it is removed.
	if (Object.hasOwn(obj, LEGACY_TIMEOUT_FIELD)) {
		migrationRequired = true;
		diagnostics.push({
			message: `llm-as-jev.json: legacy "${LEGACY_TIMEOUT_FIELD}" requires migration: remove it for the 10s classifier / 15s LLM idle defaults, or replace it with timeouts.classifier and/or timeouts.llm {idleTimeoutMs, modelTimeoutMs}; inference is disabled until then`,
		});
	}

	if (obj.timeouts !== undefined) {
		const timeouts = readTimeouts(obj.timeouts);
		if (timeouts === undefined) {
			invalid = true;
			diagnostics.push({
				message:
					"llm-as-jev.json: timeouts requires classifier/llm objects with positive integer idleTimeoutMs and/or modelTimeoutMs within the timer range; using default settings",
			});
		} else {
			fields.timeouts = timeouts;
		}
	}

	if (obj.contextLimits !== undefined) {
		fields.contextLimits = readContextLimits(obj.contextLimits);
		if (!fields.contextLimits) {
			invalid = true;
			diagnostics.push({
				message:
					"llm-as-jev.json: contextLimits requires provider/model profiles with positive integer request and/or stateAndLongestQuestion limits; using default settings",
			});
		}
	}

	if (invalid)
		return {
			config: defaultConfig(),
			diagnostics,
			defaults: false,
			// Migration still applies: legacy timeoutMs in the file is
			// reported even though invalid fields fell back to defaults.
			...(migrationRequired ? { migrationRequired } : {}),
		};

	if (fields.mode !== undefined) config.mode = fields.mode;
	if (fields.classifierModel !== undefined) {
		const value = obj.classifierModel as string;
		config.classifierModel = value;
		config.classifierProvider = fields.classifierModel.provider;
		config.classifierModelId = fields.classifierModel.modelId;
	}
	if (fields.classifierBaseUrl !== undefined)
		config.classifierBaseUrl = fields.classifierBaseUrl;
	if (fields.model !== undefined) {
		const value = obj.model as string;
		config.model = value;
		config.provider = fields.model.provider;
		config.modelId = fields.model.modelId;
	}
	if (fields.thinkingLevel !== undefined)
		config.thinkingLevel = fields.thinkingLevel;
	if (fields.timeouts !== undefined) config.timeouts = fields.timeouts;
	if (fields.contextLimits !== undefined)
		config.contextLimits = fields.contextLimits;
	return { config, diagnostics, defaults: false, migrationRequired };
}

/** Validate the `timeouts` member: optional slot objects, positive integral ms. */
function readTimeouts(value: unknown): JudgmentConfig["timeouts"] | undefined {
	if (value === null || typeof value !== "object" || Array.isArray(value))
		return undefined;
	const out: NonNullable<JudgmentConfig["timeouts"]> = {};
	for (const slot of ["classifier", "llm"] as const) {
		const raw = (value as Record<string, unknown>)[slot];
		if (raw === undefined) continue;
		if (raw === null || typeof raw !== "object" || Array.isArray(raw))
			return undefined;
		const slotTimeouts: BackendTimeouts = {};
		for (const field of ["idleTimeoutMs", "modelTimeoutMs"] as const) {
			const v = (raw as Record<string, unknown>)[field];
			if (v === undefined) continue;
			if (
				typeof v !== "number" ||
				!Number.isInteger(v) ||
				v <= 0 ||
				v > MAX_TIMEOUT_MS
			)
				return undefined;
			slotTimeouts[field] = v;
		}
		out[slot] = slotTimeouts;
	}
	return out;
}

/** Shared decoding for asynchronous operations and synchronous metadata. */
function parseConfigText(text: string): LoadedConfig {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch (error) {
		return {
			config: defaultConfig(),
			diagnostics: [
				{
					message: `llm-as-jev.json: malformed JSON (${(error as Error).message}); using default settings`,
				},
			],
			defaults: false,
		};
	}
	return validateConfig(raw);
}

function unreadableConfig(error: unknown): LoadedConfig {
	const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
	return {
		config: defaultConfig(),
		diagnostics: missing
			? []
			: [
					{
						message: `llm-as-jev.json: could not read settings file (${(error as Error).message}); using default settings`,
					},
				],
		defaults: missing,
	};
}

/** Load current contents, without caching file contents or timestamps. */
export async function loadConfig(dir = agentDir()): Promise<LoadedConfig> {
	try {
		return parseConfigText(await fs.readFile(configFilePath(dir), "utf8"));
	} catch (error) {
		return unreadableConfig(error);
	}
}

/** Synchronous native metadata callbacks use the same decoding/default policy. */
export function loadConfigSync(dir = agentDir()): LoadedConfig {
	try {
		return parseConfigText(readFileSync(configFilePath(dir), "utf8"));
	} catch (error) {
		return unreadableConfig(error);
	}
}

/**
 * Write the config file atomically (temp file + rename).
 *
 * Steps (F8): normalize the EXISTING known settings once to a valid
 * all-default base via `validateConfig`, copy unknown OWN extras — including
 * `__proto__` — without mutating prototypes, apply the confirmed update
 * (including `null` removals) to that base, then validate the result. An
 * invalid update throws before writing: the confirmed save can never
 * silently resurrect invalid persisted fields or drop the new choice. The
 * written file contains exactly the validated known fields plus preserved
 * extras and any legacy timeout migration marker; ordinary saves cannot
 * resolve its ambiguous semantics. The returned config and migration state
 * equal what a reload would produce.
 *
 * The two model slots are independent: updating one leaves the other
 * untouched. Pass `null` for `classifierModel` or `model` to remove that
 * slot (the classifier slot's removal restores automatic discovery).
 */
export async function saveConfig(
	update: {
		mode?: JudgmentMode;
		classifierModel?: string | null;
		model?: string | null;
		thinkingLevel?: JudgmentThinkingLevel;
		timeouts?: JudgmentConfig["timeouts"] | null;
		contextLimits?: ContextLimitOverrides | null;
	},
	dir = agentDir(),
): Promise<LoadedConfig> {
	const path = configFilePath(dir);
	let existing: Record<string, unknown> = {};
	const diagnostics: ConfigDiagnostic[] = [];
	try {
		const text = await fs.readFile(path, "utf8");
		const parsed: unknown = JSON.parse(text);
		if (
			parsed !== null &&
			typeof parsed === "object" &&
			!Array.isArray(parsed)
		) {
			existing = parsed as Record<string, unknown>;
		} else {
			diagnostics.push({
				message:
					"llm-as-jev.json: existing file is not a JSON object; unknown keys not preserved",
			});
		}
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== "ENOENT") {
			diagnostics.push({
				message: `llm-as-jev.json: could not read existing file (${(error as Error).message}); unknown keys not preserved`,
			});
		}
	}

	// 1. Normalize existing known settings once. An invalid persisted file
	//    contributes only its extras; its broken known fields never reach the
	//    write (no resurrected "jev" modes or malformed references).
	const base = validateConfig(existing).config;

	// 2. Unknown own extras and the legacy migration marker survive verbatim,
	//    including `__proto__`, via defineProperty on a null-prototype record.
	//    Only an explicit file edit can remove legacy timeout ambiguity.
	const next: Record<string, unknown> = Object.create(null);
	for (const key of Object.keys(existing)) {
		if (
			key === LEGACY_TIMEOUT_FIELD ||
			!(KNOWN_KEYS as readonly string[]).includes(key)
		) {
			Object.defineProperty(next, key, {
				value: existing[key],
				enumerable: true,
				writable: true,
				configurable: true,
			});
		}
	}

	// 3. Apply the confirmed update to the normalized base. `null` removes a
	//    slot; omitted fields keep the base value.
	const candidate: Record<string, unknown> = {};
	candidate.mode = update.mode !== undefined ? update.mode : base.mode;
	if (update.classifierModel === null) {
		// removed — field stays absent
	} else if (update.classifierModel !== undefined) {
		candidate.classifierModel = update.classifierModel;
	} else if (base.classifierModel !== undefined) {
		candidate.classifierModel = base.classifierModel;
	}
	// The base URL belongs to the model it was configured for: keep it only
	// while that same classifier stays selected.
	if (
		base.classifierBaseUrl !== undefined &&
		candidate.classifierModel === base.classifierModel
	)
		candidate.classifierBaseUrl = base.classifierBaseUrl;
	if (update.model === null) {
		// removed — field stays absent
	} else if (update.model !== undefined) {
		candidate.model = update.model;
	} else if (base.model !== undefined) {
		candidate.model = base.model;
	}
	candidate.thinkingLevel =
		update.thinkingLevel !== undefined
			? update.thinkingLevel
			: base.thinkingLevel;
	if (update.timeouts === null) {
		// removed — all timing slots reset to defaults
	} else if (update.timeouts !== undefined) {
		// Slot-wise merge: an update naming one backend preserves the other.
		const merged: JudgmentConfig["timeouts"] = {};
		for (const slot of ["classifier", "llm"] as const) {
			const next = update.timeouts[slot] ?? base.timeouts?.[slot];
			if (next !== undefined) merged[slot] = next;
		}
		candidate.timeouts = merged;
	} else if (base.timeouts !== undefined) {
		candidate.timeouts = base.timeouts;
	}
	const contextLimits =
		update.contextLimits === undefined
			? base.contextLimits
			: update.contextLimits;
	if (contextLimits != null) candidate.contextLimits = contextLimits;

	// 4. Validate the final update. Invalid → throw BEFORE writing: disk and
	//    memory stay unchanged and no success is reported.
	const merged = validateConfig(candidate);
	if (merged.diagnostics.length > 0) {
		throw new Error(merged.diagnostics.map((d) => d.message).join("; "));
	}

	// 5. Validated known fields plus preserved extras and migration marker.
	next.mode = merged.config.mode;
	next.thinkingLevel = merged.config.thinkingLevel;
	if (merged.config.timeouts !== undefined)
		next.timeouts = merged.config.timeouts;
	if (merged.config.model !== undefined) {
		next.model = merged.config.model;
	}
	if (merged.config.contextLimits !== undefined)
		next.contextLimits = merged.config.contextLimits;
	if (merged.config.classifierModel !== undefined) {
		next.classifierModel = merged.config.classifierModel;
	}
	if (merged.config.classifierBaseUrl !== undefined)
		next.classifierBaseUrl = merged.config.classifierBaseUrl;

	await fs.mkdir(dir, { recursive: true });
	// pid alone can collide across concurrent test processes; add a monotonic
	// counter so two saves in the same process and millisecond stay unique.
	let seq = ++saveSeq;
	if (seq >= Number.MAX_SAFE_INTEGER) {
		saveSeq = 0;
		seq = ++saveSeq;
	}
	const tmp = `${path}.tmp-${process.pid}-${Date.now()}-${seq}`;
	await fs.writeFile(tmp, `${JSON.stringify(next, null, "\t")}\n`, {
		mode: 0o600,
	});
	try {
		await fs.rename(tmp, path);
	} catch (error) {
		await fs.rm(tmp, { force: true }).catch(() => {});
		throw error;
	}

	const saved = validateConfig(next);
	return {
		...saved,
		diagnostics: [...diagnostics, ...saved.diagnostics],
	};
}

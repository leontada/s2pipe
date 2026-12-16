import { clearPad, setPad } from "@/services/pico.ts";
import type { MacroRunMode, MacroRunnerState, SavedMacro } from "@s2pipe/shared/types/node";
import { PAD_COUNT } from "@s2pipe/shared/types/pad";
import { type MacroStep, parseMacroScript } from "@s2pipe/shared/utils/macro";

const MACROS_FILE = Deno.env.get("MACROS_FILE") || "/app/data/macros.json";
const MAX_SAVED_MACROS = 100;
const PROGRESS_THROTTLE_MS = 250;

const savedMacros = new Map<string, SavedMacro>();
const listeners = new Set<() => void>();

let status: "idle" | "running" | "paused" = "idle";
let activeMacroId: string | null = null;
let activeMacroName: string | null = null;
let activeSeat = 0;
let activeMode: MacroRunMode = "once";
let currentLoop = 0;
let totalLoops: number | null = null;
let stepIndex = 0;
let activeSteps: MacroStep[] = [];
let activeLoopDelayMs = 0;
let inLoopDelay = false;
let startedAt: number | null = null;
let stepDeadlineMs = 0;
let remainingOnPauseMs = 0;
let tickTimer: ReturnType<typeof setTimeout> | null = null;
let lastProgressEmitMs = 0;

function clampSeat(seat: unknown, fallback = 0): number {
	const n = typeof seat === "number" ? Math.floor(seat) : fallback;
	if (!Number.isFinite(n) || n < 0 || n >= PAD_COUNT) return fallback;
	return n;
}

function clampMode(mode: unknown, fallback: MacroRunMode = "once"): MacroRunMode {
	return mode === "once" || mode === "count" || mode === "infinite" ? mode : fallback;
}

function clampRepeatCount(count: unknown, fallback = 1): number {
	const n = typeof count === "number" ? Math.floor(count) : fallback;
	if (!Number.isFinite(n) || n < 1) return 1;
	return Math.min(99999, n);
}

function clampLoopDelay(ms: unknown, fallback = 0): number {
	const n = typeof ms === "number" ? Math.round(ms) : fallback;
	if (!Number.isFinite(n) || n < 0) return 0;
	return Math.min(3_600_000, n);
}

function parentDir(path: string): string {
	const idx = path.lastIndexOf("/");
	return idx > 0 ? path.slice(0, idx) : ".";
}

function loadFromDisk(): void {
	try {
		const raw = Deno.readTextFileSync(MACROS_FILE);
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return;
		savedMacros.clear();
		for (const item of parsed) {
			if (!item || typeof item !== "object") continue;
			if (typeof item.id !== "string" || typeof item.name !== "string" || typeof item.script !== "string") continue;
			savedMacros.set(item.id, {
				id: item.id,
				name: item.name.slice(0, 60),
				script: item.script,
				defaultSeat: clampSeat(item.defaultSeat, 0),
				defaultMode: clampMode(item.defaultMode, "once"),
				defaultRepeatCount: clampRepeatCount(item.defaultRepeatCount, 1),
				loopDelayMs: clampLoopDelay(item.loopDelayMs, 0),
				updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
			});
		}
		console.info(`[Macros] Loaded ${savedMacros.size} macro(s) from ${MACROS_FILE}`);
	} catch (err) {
		if (!(err instanceof Deno.errors.NotFound)) {
			console.warn(`[Macros] Could not load ${MACROS_FILE}:`, err);
		}
	}
}

function persistToDisk(): void {
	try {
		const dir = parentDir(MACROS_FILE);
		Deno.mkdirSync(dir, { recursive: true });
		const tmp = `${MACROS_FILE}.tmp`;
		const payload = JSON.stringify(listMacros(), null, 2);
		Deno.writeTextFileSync(tmp, payload);
		Deno.renameSync(tmp, MACROS_FILE);
	} catch (err) {
		console.error(`[Macros] Failed to persist ${MACROS_FILE}:`, err);
	}
}

function emit(force = true): void {
	const now = Date.now();
	if (!force && now - lastProgressEmitMs < PROGRESS_THROTTLE_MS) return;
	lastProgressEmitMs = now;
	for (const fn of listeners) {
		try {
			fn();
		} catch {
			// ignore listener error
		}
	}
}

export function onMacroChange(fn: () => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

export function listMacros(): SavedMacro[] {
	return Array.from(savedMacros.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function getMacroRunnerState(): MacroRunnerState {
	return {
		status,
		macroId: activeMacroId,
		macroName: activeMacroName,
		seat: activeSeat,
		mode: activeMode,
		currentLoop,
		totalLoops,
		currentStep: status === "idle" ? 0 : Math.min(activeSteps.length, stepIndex + 1),
		totalSteps: activeSteps.length,
		startedAt,
	};
}

export function isSeatControlledByMacro(seat: number): boolean {
	return status === "running" && activeSeat === seat;
}

export function saveMacro(input: {
	id?: string;
	name: string;
	script: string;
	defaultSeat?: number;
	defaultMode?: MacroRunMode;
	defaultRepeatCount?: number;
	loopDelayMs?: number;
}): { ok: true; macro: SavedMacro } | { ok: false; error: string } {
	const name = input.name.trim().slice(0, 60);
	if (!name) {
		return { ok: false, error: "Informe um nome para o macro." };
	}

	const parsed = parseMacroScript(input.script);
	if (!parsed.ok) {
		return { ok: false, error: parsed.error };
	}

	const existing = input.id ? savedMacros.get(input.id) : undefined;
	if (!existing && savedMacros.size >= MAX_SAVED_MACROS) {
		return { ok: false, error: `Limite de ${MAX_SAVED_MACROS} macros salvos atingido.` };
	}

	const macro: SavedMacro = {
		id: existing?.id ?? crypto.randomUUID(),
		name,
		script: input.script,
		defaultSeat: clampSeat(input.defaultSeat, existing?.defaultSeat ?? 0),
		defaultMode: clampMode(input.defaultMode, existing?.defaultMode ?? "once"),
		defaultRepeatCount: clampRepeatCount(input.defaultRepeatCount, existing?.defaultRepeatCount ?? 1),
		loopDelayMs: clampLoopDelay(input.loopDelayMs, existing?.loopDelayMs ?? 0),
		updatedAt: Date.now(),
	};

	savedMacros.set(macro.id, macro);
	persistToDisk();
	emit(true);
	return { ok: true, macro };
}

export function deleteMacro(id: string): { ok: true } | { ok: false; error: string } {
	if (!savedMacros.has(id)) {
		return { ok: false, error: "Macro não encontrado." };
	}
	if (activeMacroId === id && status !== "idle") {
		stopMacro();
	}
	savedMacros.delete(id);
	persistToDisk();
	emit(true);
	return { ok: true };
}

function clearTimer(): void {
	if (tickTimer !== null) {
		clearTimeout(tickTimer);
		tickTimer = null;
	}
}

function resetRunner(releasePad = true): void {
	clearTimer();
	const prevSeat = activeSeat;
	const wasActive = status !== "idle";
	status = "idle";
	activeMacroId = null;
	activeMacroName = null;
	currentLoop = 0;
	totalLoops = null;
	stepIndex = 0;
	activeSteps = [];
	activeLoopDelayMs = 0;
	inLoopDelay = false;
	startedAt = null;
	stepDeadlineMs = 0;
	remainingOnPauseMs = 0;
	if (releasePad && wasActive) {
		clearPad(prevSeat);
	}
}

function scheduleTick(): void {
	clearTimer();
	if (status !== "running") return;

	const now = performance.now();
	const remaining = stepDeadlineMs - now;

	if (remaining <= 2) {
		advanceStep();
		return;
	}

	// Sleep close to the deadline, waking finely near transitions to stay aligned with 8ms Pico flush
	const delay = remaining > 20 ? Math.min(25, remaining - 8) : Math.max(2, remaining);
	tickTimer = setTimeout(() => {
		tickTimer = null;
		if (status === "running") scheduleTick();
	}, delay);
}

function advanceStep(): void {
	if (status !== "running") return;

	const now = performance.now();
	const nextBase = now - stepDeadlineMs > 500 ? now : stepDeadlineMs;

	if (inLoopDelay) {
		inLoopDelay = false;
		currentLoop++;
		stepIndex = 0;
		const first = activeSteps[0]!;
		setPad(activeSeat, first.pad);
		stepDeadlineMs = nextBase + first.durationMs;
		emit(true);
		scheduleTick();
		return;
	}

	stepIndex++;
	if (stepIndex < activeSteps.length) {
		const step = activeSteps[stepIndex]!;
		setPad(activeSeat, step.pad);
		stepDeadlineMs = nextBase + step.durationMs;
		emit(false);
		scheduleTick();
		return;
	}

	// End of current cycle
	const doneAllLoops = activeMode === "once" || (activeMode === "count" && totalLoops !== null && currentLoop >= totalLoops);
	if (doneAllLoops) {
		resetRunner(true);
		emit(true);
		return;
	}

	if (activeLoopDelayMs > 0) {
		inLoopDelay = true;
		clearPad(activeSeat);
		stepDeadlineMs = nextBase + activeLoopDelayMs;
		emit(false);
		scheduleTick();
		return;
	}

	currentLoop++;
	stepIndex = 0;
	const first = activeSteps[0]!;
	setPad(activeSeat, first.pad);
	stepDeadlineMs = nextBase + first.durationMs;
	emit(true);
	scheduleTick();
}

export function startMacro(options: {
	id: string;
	seat?: number;
	mode?: MacroRunMode;
	repeatCount?: number;
	loopDelayMs?: number;
}): { ok: true } | { ok: false; error: string } {
	const macro = savedMacros.get(options.id);
	if (!macro) {
		return { ok: false, error: "Macro não encontrado." };
	}

	const parsed = parseMacroScript(macro.script);
	if (!parsed.ok) {
		return { ok: false, error: parsed.error };
	}

	// Safely clear any previously active macro first
	if (status !== "idle") {
		resetRunner(true);
	}

	activeMacroId = macro.id;
	activeMacroName = macro.name;
	activeSeat = clampSeat(options.seat, macro.defaultSeat);
	activeMode = clampMode(options.mode, macro.defaultMode);
	totalLoops = activeMode === "once" ? 1 : activeMode === "count" ? clampRepeatCount(options.repeatCount, macro.defaultRepeatCount) : null;
	activeLoopDelayMs = clampLoopDelay(options.loopDelayMs, macro.loopDelayMs);
	activeSteps = parsed.steps;
	currentLoop = 1;
	stepIndex = 0;
	inLoopDelay = false;
	startedAt = Date.now();
	status = "running";

	const first = activeSteps[0]!;
	setPad(activeSeat, first.pad);
	stepDeadlineMs = performance.now() + first.durationMs;

	emit(true);
	scheduleTick();
	return { ok: true };
}

export function pauseMacro(): { ok: true } | { ok: false; error: string } {
	if (status !== "running") {
		return { ok: false, error: "Nenhum macro em execução." };
	}
	clearTimer();
	remainingOnPauseMs = Math.max(8, Math.round(stepDeadlineMs - performance.now()));
	status = "paused";
	clearPad(activeSeat);
	emit(true);
	return { ok: true };
}

export function resumeMacro(): { ok: true } | { ok: false; error: string } {
	if (status !== "paused" || activeSteps.length === 0) {
		return { ok: false, error: "Nenhum macro pausado para retomar." };
	}
	status = "running";
	if (inLoopDelay) {
		clearPad(activeSeat);
	} else {
		const step = activeSteps[stepIndex] ?? activeSteps[0]!;
		setPad(activeSeat, step.pad);
	}
	stepDeadlineMs = performance.now() + Math.max(8, remainingOnPauseMs);
	emit(true);
	scheduleTick();
	return { ok: true };
}

export function stopMacro(): { ok: true } {
	resetRunner(true);
	emit(true);
	return { ok: true };
}

loadFromDisk();

globalThis.addEventListener("unload", () => {
	resetRunner(true);
});

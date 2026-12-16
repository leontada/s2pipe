import { neutralPad, PAD_CENTER, type PadState, samePad, sanitizePad } from "@s2pipe/shared/types/pad";
import { formatPadAction, type MacroStep, serializeMacroSteps } from "@s2pipe/shared/utils/macro";

export type MacroRecorderOptions = {
	ignoreSticks: boolean;
	deadzone?: number;
	stickDelta?: number;
};

export type MacroRecorderStatus = {
	waiting: boolean;
	steps: number;
	elapsedMs: number;
	lastAction: string | null;
};

export type MacroRecordingResult = {
	steps: MacroStep[];
	script: string;
	totalMs: number;
};

const NEUTRAL = neutralPad();

function snapAxis(value: number, deadzone: number): number {
	if (Math.abs(value - PAD_CENTER) <= deadzone) return PAD_CENTER;
	if (value <= deadzone) return 0;
	if (value >= 255 - deadzone) return 255;
	return value;
}

function normalizeForRecording(raw: PadState, ignoreSticks: boolean, deadzone: number): PadState {
	const clean = sanitizePad(raw);
	if (ignoreSticks) {
		return {
			buttons: clean.buttons,
			lx: PAD_CENTER,
			ly: PAD_CENTER,
			rx: PAD_CENTER,
			ry: PAD_CENTER,
		};
	}
	return {
		buttons: clean.buttons,
		lx: snapAxis(clean.lx, deadzone),
		ly: snapAxis(clean.ly, deadzone),
		rx: snapAxis(clean.rx, deadzone),
		ry: snapAxis(clean.ry, deadzone),
	};
}

function sticksChangedSignificantly(prev: PadState, next: PadState, delta: number): boolean {
	const pairs: ReadonlyArray<[number, number]> = [
		[prev.lx, next.lx],
		[prev.ly, next.ly],
		[prev.rx, next.rx],
		[prev.ry, next.ry],
	];
	for (const [a, b] of pairs) {
		if (a === b) continue;
		// Always record returning to center or hitting exact edges
		if (b === PAD_CENTER || b === 0 || b === 255) return true;
		if (Math.abs(a - b) >= delta) return true;
	}
	return false;
}

export function createMacroRecorder(options: MacroRecorderOptions) {
	const deadzone = options.deadzone ?? 14;
	const stickDelta = options.stickDelta ?? 14;
	const ignoreSticks = options.ignoreSticks;

	let started = false;
	let startedAt = 0;
	let lastChangeAt = 0;
	let currentPad: PadState = NEUTRAL;
	const steps: MacroStep[] = [];

	function pushStep(pad: PadState, durationMs: number): void {
		const dur = Math.max(16, Math.round(durationMs));
		const prev = steps[steps.length - 1];
		if (prev && samePad(prev.pad, pad)) {
			prev.durationMs += dur;
			return;
		}
		steps.push({ pad, durationMs: dur });
	}

	function feed(rawPad: PadState, nowMs = performance.now()): void {
		const pad = normalizeForRecording(rawPad, ignoreSticks, deadzone);

		if (!started) {
			if (samePad(pad, NEUTRAL)) return;
			started = true;
			startedAt = nowMs;
			lastChangeAt = nowMs;
			currentPad = pad;
			return;
		}

		const buttonsChanged = pad.buttons !== currentPad.buttons;
		const sticksChanged = !ignoreSticks && sticksChangedSignificantly(currentPad, pad, stickDelta);
		if (!buttonsChanged && !sticksChanged) return;

		const elapsed = nowMs - lastChangeAt;
		if (elapsed >= 12) {
			pushStep(currentPad, elapsed);
		}
		currentPad = pad;
		lastChangeAt = nowMs;
	}

	function getStatus(nowMs = performance.now()): MacroRecorderStatus {
		if (!started) {
			return { waiting: true, steps: 0, elapsedMs: 0, lastAction: null };
		}
		return {
			waiting: false,
			steps: steps.length + 1,
			elapsedMs: Math.max(0, Math.round(nowMs - startedAt)),
			lastAction: formatPadAction(currentPad),
		};
	}

	function stop(nowMs = performance.now()): MacroRecordingResult {
		if (!started) {
			return { steps: [], script: "", totalMs: 0 };
		}

		// Discard trailing dead air (neutral state while reaching for Stop)
		if (!samePad(currentPad, NEUTRAL)) {
			const elapsed = nowMs - lastChangeAt;
			if (elapsed >= 12) {
				pushStep(currentPad, elapsed);
			}
		}

		while (steps.length > 0 && samePad(steps[steps.length - 1]!.pad, NEUTRAL)) {
			steps.pop();
		}

		const totalMs = steps.reduce((acc, s) => acc + s.durationMs, 0);
		const stamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
		const script = steps.length > 0 ? serializeMacroSteps(steps, `Gravado às ${stamp}`) : "";
		return { steps: [...steps], script, totalMs };
	}

	return { feed, getStatus, stop };
}

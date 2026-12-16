import { clampAxis, neutralPad, PAD_CENTER, PadButton, type PadState, samePad, sanitizePad } from "../types/pad.ts";

export type MacroStep = {
	pad: PadState;
	durationMs: number;
	line?: number;
};

export type ParseMacroResult =
	| { ok: true; steps: MacroStep[]; totalMs: number }
	| { ok: false; error: string; line: number };

const MAX_STEPS = 5000;
const MIN_DURATION_MS = 8;
const MAX_DURATION_MS = 3_600_000; // 1 hour per step

const BUTTON_BY_NAME: Record<string, number> = {
	Y: PadButton.Y,
	B: PadButton.B,
	A: PadButton.A,
	X: PadButton.X,
	L: PadButton.L,
	R: PadButton.R,
	ZL: PadButton.ZL,
	ZR: PadButton.ZR,
	MINUS: PadButton.Minus,
	SELECT: PadButton.Minus,
	PLUS: PadButton.Plus,
	START: PadButton.Plus,
	L3: PadButton.LStick,
	LSTICK: PadButton.LStick,
	LS_BTN: PadButton.LStick,
	R3: PadButton.RStick,
	RSTICK: PadButton.RStick,
	RS_BTN: PadButton.RStick,
	HOME: PadButton.Home,
	CAPTURE: PadButton.Capture,
	CAP: PadButton.Capture,
	UP: PadButton.Up,
	DOWN: PadButton.Down,
	LEFT: PadButton.Left,
	RIGHT: PadButton.Right,
};

const CANONICAL_BUTTONS: ReadonlyArray<[number, string]> = [
	[PadButton.Up, "UP"],
	[PadButton.Down, "DOWN"],
	[PadButton.Left, "LEFT"],
	[PadButton.Right, "RIGHT"],
	[PadButton.A, "A"],
	[PadButton.B, "B"],
	[PadButton.X, "X"],
	[PadButton.Y, "Y"],
	[PadButton.L, "L"],
	[PadButton.R, "R"],
	[PadButton.ZL, "ZL"],
	[PadButton.ZR, "ZR"],
	[PadButton.Minus, "MINUS"],
	[PadButton.Plus, "PLUS"],
	[PadButton.LStick, "L3"],
	[PadButton.RStick, "R3"],
	[PadButton.Home, "HOME"],
	[PadButton.Capture, "CAPTURE"],
];

const STICK_SHORTCUTS: Record<string, { stick: "L" | "R"; x: number; y: number }> = {
	LS_UP: { stick: "L", x: 128, y: 0 },
	LS_DOWN: { stick: "L", x: 128, y: 255 },
	LS_LEFT: { stick: "L", x: 0, y: 128 },
	LS_RIGHT: { stick: "L", x: 255, y: 128 },
	LS_UP_LEFT: { stick: "L", x: 0, y: 0 },
	LS_UP_RIGHT: { stick: "L", x: 255, y: 0 },
	LS_DOWN_LEFT: { stick: "L", x: 0, y: 255 },
	LS_DOWN_RIGHT: { stick: "L", x: 255, y: 255 },
	RS_UP: { stick: "R", x: 128, y: 0 },
	RS_DOWN: { stick: "R", x: 128, y: 255 },
	RS_LEFT: { stick: "R", x: 0, y: 128 },
	RS_RIGHT: { stick: "R", x: 255, y: 128 },
	RS_UP_LEFT: { stick: "R", x: 0, y: 0 },
	RS_UP_RIGHT: { stick: "R", x: 255, y: 0 },
	RS_DOWN_LEFT: { stick: "R", x: 0, y: 255 },
	RS_DOWN_RIGHT: { stick: "R", x: 255, y: 255 },
};

function parseDurationMs(raw: string): number | null {
	const text = raw.trim().toLowerCase();
	const match = /^(\d+(?:\.\d+)?)(ms|s)?$/.exec(text);
	if (!match) return null;
	const num = Number(match[1]);
	if (!Number.isFinite(num) || num <= 0) return null;
	const unit = match[2] ?? "ms";
	const ms = unit === "s" ? Math.round(num * 1000) : Math.round(num);
	if (ms < MIN_DURATION_MS || ms > MAX_DURATION_MS) return null;
	return ms;
}

const STICK_COORD_RE = /^(LS|LSTICK|RS|RSTICK)\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i;

export function parseMacroScript(script: string): ParseMacroResult {
	const lines = script.split(/\r?\n/);
	const steps: MacroStep[] = [];
	let totalMs = 0;

	for (let i = 0; i < lines.length; i++) {
		const lineNo = i + 1;
		const withoutComment = lines[i]!.replace(/#.*$/, "").trim();
		if (!withoutComment) continue;

		// Normalize spaces inside parentheses like LS(128, 0) so splitting on whitespace keeps token intact
		const normalized = withoutComment.replace(/\(\s*([^)]*?)\s*\)/g, (_m, inner: string) =>
			`(${inner.replace(/\s+/g, "")})`
		);

		const parts = normalized.split(/\s+/);
		if (parts.length !== 2) {
			return {
				ok: false,
				line: lineNo,
				error: `Linha ${lineNo}: formato inválido (use "<AÇÃO> <duração_ms>", ex.: "A 120" ou "WAIT 500").`,
			};
		}

		const [actionRaw, durationRaw] = parts as [string, string];
		const durationMs = parseDurationMs(durationRaw);
		if (durationMs === null) {
			return {
				ok: false,
				line: lineNo,
				error: `Linha ${lineNo}: duração inválida "${durationRaw}" (use entre ${MIN_DURATION_MS}ms e 1h, ex.: 120 ou 1.5s).`,
			};
		}

		const pad = neutralPad();
		const tokens = actionRaw.split("+").map((t) => t.trim()).filter(Boolean);
		if (tokens.length === 0) {
			return {
				ok: false,
				line: lineNo,
				error: `Linha ${lineNo}: nenhuma ação informada.`,
			};
		}

		for (const token of tokens) {
			const upper = token.toUpperCase();
			if (upper === "WAIT" || upper === "NONE" || upper === "NEUTRAL") {
				if (tokens.length > 1) {
					return {
						ok: false,
						line: lineNo,
						error: `Linha ${lineNo}: "${token}" não pode ser combinado com "+".`,
					};
				}
				continue;
			}

			const stickMatch = STICK_COORD_RE.exec(token);
			if (stickMatch) {
				const which = stickMatch[1]!.toUpperCase().startsWith("L") ? "L" : "R";
				const x = Number(stickMatch[2]);
				const y = Number(stickMatch[3]);
				if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x > 255 || y < 0 || y > 255) {
					return {
						ok: false,
						line: lineNo,
						error: `Linha ${lineNo}: coordenadas do analógico fora do intervalo 0..255 em "${token}".`,
					};
				}
				if (which === "L") {
					pad.lx = x;
					pad.ly = y;
				} else {
					pad.rx = x;
					pad.ry = y;
				}
				continue;
			}

			const shortcut = STICK_SHORTCUTS[upper];
			if (shortcut) {
				if (shortcut.stick === "L") {
					pad.lx = shortcut.x;
					pad.ly = shortcut.y;
				} else {
					pad.rx = shortcut.x;
					pad.ry = shortcut.y;
				}
				continue;
			}

			const bit = BUTTON_BY_NAME[upper];
			if (bit !== undefined) {
				pad.buttons |= bit;
				continue;
			}

			return {
				ok: false,
				line: lineNo,
				error: `Linha ${lineNo}: ação desconhecida "${token}".`,
			};
		}

		steps.push({ pad: sanitizePad(pad), durationMs, line: lineNo });
		totalMs += durationMs;

		if (steps.length > MAX_STEPS) {
			return {
				ok: false,
				line: lineNo,
				error: `Macro excede o limite de ${MAX_STEPS} passos.`,
			};
		}
	}

	if (steps.length === 0) {
		return {
			ok: false,
			line: 1,
			error: "O macro está vazio. Adicione ao menos um passo (ex.: A 120).",
		};
	}

	return { ok: true, steps, totalMs };
}

function formatStick(prefix: "LS" | "RS", x: number, y: number): string | null {
	const cx = clampAxis(x);
	const cy = clampAxis(y);
	if (cx === PAD_CENTER && cy === PAD_CENTER) return null;
	if (cx === PAD_CENTER && cy === 0) return `${prefix}_UP`;
	if (cx === PAD_CENTER && cy === 255) return `${prefix}_DOWN`;
	if (cx === 0 && cy === PAD_CENTER) return `${prefix}_LEFT`;
	if (cx === 255 && cy === PAD_CENTER) return `${prefix}_RIGHT`;
	return `${prefix}(${cx},${cy})`;
}

export function formatPadAction(pad: PadState): string {
	const clean = sanitizePad(pad);
	if (samePad(clean, neutralPad())) return "WAIT";

	const parts: string[] = [];
	for (const [bit, label] of CANONICAL_BUTTONS) {
		if (clean.buttons & bit) parts.push(label);
	}
	const ls = formatStick("LS", clean.lx, clean.ly);
	if (ls) parts.push(ls);
	const rs = formatStick("RS", clean.rx, clean.ry);
	if (rs) parts.push(rs);

	return parts.length > 0 ? parts.join("+") : "WAIT";
}

export function serializeMacroSteps(steps: MacroStep[], headerComment?: string): string {
	const out: string[] = [];
	if (headerComment) {
		for (const line of headerComment.split(/\r?\n/)) {
			out.push(line.startsWith("#") ? line : `# ${line}`);
		}
	}
	for (const step of steps) {
		const ms = Math.max(MIN_DURATION_MS, Math.round(step.durationMs));
		out.push(`${formatPadAction(step.pad)} ${ms}`);
	}
	return out.join("\n");
}

export function formatMacroDuration(ms: number): string {
	if (ms < 1000) return `${Math.round(ms)} ms`;
	const sec = ms / 1000;
	if (sec < 60) return `${sec.toFixed(sec >= 10 ? 1 : 2)} s`;
	const mins = Math.floor(sec / 60);
	const remSec = Math.round(sec % 60);
	return `${mins}m ${remSec}s`;
}

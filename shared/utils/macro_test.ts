import { neutralPad, PadButton } from "../types/pad.ts";
import { parseMacroScript, serializeMacroSteps } from "./macro.ts";

function assert(cond: unknown, msg: string): void {
	if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

Deno.test("parseMacroScript parses buttons, combos, sticks, shortcuts, comments, and units", () => {
	const script = `
		# Header comment
		A 120
		WAIT 500ms # inline comment
		UP+A+ZR 200
		WAIT 1.5s
		LS(128, 0) 400
		RS_RIGHT+B 300
		HOME 150
		CAPTURE 100
	`;
	const res = parseMacroScript(script);
	assert(res.ok, res.ok ? "" : res.error);
	if (!res.ok) return;

	assert(res.steps.length === 8, `expected 8 steps, got ${res.steps.length}`);
	assert(res.totalMs === 120 + 500 + 200 + 1500 + 400 + 300 + 150 + 100, `unexpected totalMs ${res.totalMs}`);
	assert(res.steps[0]!.pad.buttons === PadButton.A, "step 0 should be A");
	assert(res.steps[1]!.pad.buttons === 0, "step 1 should be neutral");
	assert(res.steps[2]!.pad.buttons === (PadButton.Up | PadButton.A | PadButton.ZR), "step 2 combo");
	assert(res.steps[3]!.durationMs === 1500, "step 3 seconds conversion");
	assert(res.steps[4]!.pad.lx === 128 && res.steps[4]!.pad.ly === 0, "step 4 LS(128,0)");
	assert(res.steps[5]!.pad.rx === 255 && res.steps[5]!.pad.ry === 128 && res.steps[5]!.pad.buttons === PadButton.B, "step 5 RS_RIGHT+B");
	assert(res.steps[6]!.pad.buttons === PadButton.Home, "step 6 HOME");
	assert(res.steps[7]!.pad.buttons === PadButton.Capture, "step 7 CAPTURE");
});

Deno.test("parseMacroScript reports line number on invalid syntax", () => {
	const bad1 = "A 120\nFOOBAR 200";
	const r1 = parseMacroScript(bad1);
	assert(!r1.ok && r1.line === 2, "expected error on line 2");

	const bad2 = "A 120\nWAIT 3";
	const r2 = parseMacroScript(bad2);
	assert(!r2.ok && r2.line === 2, "expected error for <8ms duration");

	const bad3 = "LS(300,128) 200";
	const r3 = parseMacroScript(bad3);
	assert(!r3.ok && r3.line === 1, "expected error for >255 coordinate");

	const bad4 = "# only comments\n   ";
	const r4 = parseMacroScript(bad4);
	assert(!r4.ok, "expected error for empty macro");
});

Deno.test("serializeMacroSteps round-trips cleanly through parseMacroScript", () => {
	const steps = [
		{ pad: { ...neutralPad(), buttons: PadButton.A | PadButton.Up }, durationMs: 140 },
		{ pad: neutralPad(), durationMs: 500 },
		{ pad: { ...neutralPad(), lx: 200, ly: 40, buttons: PadButton.B }, durationMs: 320 },
		{ pad: { ...neutralPad(), lx: 128, ly: 0 }, durationMs: 600 },
	];
	const text = serializeMacroSteps(steps, "Gravado automaticamente");
	const parsed = parseMacroScript(text);
	assert(parsed.ok, parsed.ok ? "" : parsed.error);
	if (!parsed.ok) return;
	assert(parsed.steps.length === steps.length, "length mismatch");
	for (let i = 0; i < steps.length; i++) {
		assert(parsed.steps[i]!.durationMs === steps[i]!.durationMs, `duration mismatch at ${i}`);
		assert(parsed.steps[i]!.pad.buttons === steps[i]!.pad.buttons, `buttons mismatch at ${i}`);
		assert(parsed.steps[i]!.pad.lx === steps[i]!.pad.lx && parsed.steps[i]!.pad.ly === steps[i]!.pad.ly, `L stick mismatch at ${i}`);
	}
});

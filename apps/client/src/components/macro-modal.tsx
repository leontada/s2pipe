import { useEffect, useRef, useState } from "preact/hooks";
import {
	Circle,
	Download,
	HelpCircle,
	Pause,
	Play,
	Plus,
	Save,
	Square,
	Trash2,
	Upload,
	X,
} from "lucide-preact";

import type { MacroRunMode, MacroRunnerState, SavedMacro } from "@s2pipe/shared/types/node";
import { PAD_COUNT } from "@s2pipe/shared/types/pad";
import { formatMacroDuration, parseMacroScript } from "@s2pipe/shared/utils/macro";

type Props = {
	open: boolean;
	macros: SavedMacro[];
	runner: MacroRunnerState;
	ignoreSticks: boolean;
	onToggleIgnoreSticks: (val: boolean) => void;
	recordedDraft: { script: string; seq: number } | null;
	lastSavedId: { id: string; seq: number } | null;
	onClearRecordedDraft: () => void;
	onStartRecording: () => void;
	onSave: (data: {
		id?: string;
		name: string;
		script: string;
		defaultSeat: number;
		defaultMode: MacroRunMode;
		defaultRepeatCount: number;
		loopDelayMs: number;
	}) => void;
	onDelete: (id: string) => void;
	onStart: (data: {
		id: string;
		seat: number;
		mode: MacroRunMode;
		repeatCount: number;
		loopDelayMs: number;
	}) => void;
	onPause: () => void;
	onResume: () => void;
	onStop: () => void;
	onClose: () => void;
};

const DEFAULT_TEMPLATE = `# Exemplo de Macro (1 passo por linha: <AÇÃO> <duração_ms>)
A 120
WAIT 400
UP+A 150
WAIT 500`;

export default function MacroModal({
	open,
	macros,
	runner,
	ignoreSticks,
	onToggleIgnoreSticks,
	recordedDraft,
	lastSavedId,
	onClearRecordedDraft,
	onStartRecording,
	onSave,
	onDelete,
	onStart,
	onPause,
	onResume,
	onStop,
	onClose,
}: Props) {
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [name, setName] = useState("");
	const [script, setScript] = useState(DEFAULT_TEMPLATE);
	const [seat, setSeat] = useState(0);
	const [mode, setMode] = useState<MacroRunMode>("once");
	const [repeatCount, setRepeatCount] = useState(5);
	const [loopDelayMs, setLoopDelayMs] = useState(0);
	const [showHelp, setShowHelp] = useState(false);
	const [dirty, setDirty] = useState(false);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const lastDraftSeqRef = useRef(0);
	const lastSavedSeqRef = useRef(0);

	useEffect(() => {
		if (lastSavedId && lastSavedId.seq !== lastSavedSeqRef.current) {
			lastSavedSeqRef.current = lastSavedId.seq;
			setSelectedId(lastSavedId.id);
			setDirty(false);
		}
	}, [lastSavedId]);

	// Load initial macro when modal opens and nothing is selected
	useEffect(() => {
		if (!open) return;
		if (recordedDraft && recordedDraft.seq !== lastDraftSeqRef.current) {
			lastDraftSeqRef.current = recordedDraft.seq;
			setScript(recordedDraft.script);
			if (!name.trim()) {
				setName(`Macro ${new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`);
			}
			setDirty(true);
			onClearRecordedDraft();
			return;
		}
		if (selectedId) {
			const exists = macros.find((m) => m.id === selectedId);
			if (!exists) {
				setSelectedId(null);
			}
		} else if (!dirty && macros.length > 0 && !name.trim()) {
			loadMacro(macros[0]!);
		}
	}, [open, macros, recordedDraft]);

	// Close on Escape
	useEffect(() => {
		if (!open) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") {
				e.stopPropagation();
				onClose();
			}
		};
		globalThis.addEventListener("keydown", onKey);
		return () => globalThis.removeEventListener("keydown", onKey);
	}, [open, onClose]);

	if (!open) return null;

	function loadMacro(m: SavedMacro): void {
		setSelectedId(m.id);
		setName(m.name);
		setScript(m.script);
		setSeat(m.defaultSeat);
		setMode(m.defaultMode);
		setRepeatCount(m.defaultRepeatCount);
		setLoopDelayMs(m.loopDelayMs);
		setDirty(false);
	}

	function startNewMacro(): void {
		setSelectedId(null);
		setName("");
		setScript(DEFAULT_TEMPLATE);
		setSeat(0);
		setMode("once");
		setRepeatCount(5);
		setLoopDelayMs(0);
		setDirty(false);
	}

	const parsed = parseMacroScript(script);
	const canSave = Boolean(name.trim()) && parsed.ok;

	function handleSave(): void {
		if (!canSave) return;
		onSave({
			id: selectedId ?? undefined,
			name: name.trim(),
			script,
			defaultSeat: seat,
			defaultMode: mode,
			defaultRepeatCount: Math.max(1, Math.floor(repeatCount) || 1),
			loopDelayMs: Math.max(0, Math.round(loopDelayMs) || 0),
		});
		setDirty(false);
	}

	function handleRun(): void {
		if (!selectedId) return;
		if (dirty && canSave) {
			handleSave();
		}
		onStart({
			id: selectedId,
			seat,
			mode,
			repeatCount: Math.max(1, Math.floor(repeatCount) || 1),
			loopDelayMs: Math.max(0, Math.round(loopDelayMs) || 0),
		});
	}

	function handleExportTxt(): void {
		const filename = `${(name.trim() || "macro").replace(/[^\w\-]+/g, "_")}.txt`;
		const blob = new Blob([script], { type: "text/plain;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = filename;
		document.body.appendChild(a);
		a.click();
		a.remove();
		URL.revokeObjectURL(url);
	}

	function handleImportTxt(e: Event): void {
		const input = e.target as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		const reader = new FileReader();
		reader.onload = () => {
			if (typeof reader.result === "string") {
				setScript(reader.result);
				if (!name.trim()) {
					setName(file.name.replace(/\.txt$/i, "").slice(0, 60));
				}
				setDirty(true);
			}
		};
		reader.readAsText(file);
		input.value = "";
	}

	return (
		<div class="play-modal-backdrop" onClick={onClose}>
			<div class="macro-modal" onClick={(e) => e.stopPropagation()}>
				<div class="macro-modal-header">
					<div class="macro-modal-title">
						<h3>Macros de Input (Admin)</h3>
						<span class="macro-badge-server">Execução no Servidor</span>
					</div>
					<button type="button" class="btn btn-icon btn-sm" aria-label="Fechar" onClick={onClose}>
						<X size={16} />
					</button>
				</div>

				{runner.status !== "idle" && (
					<div class={`macro-runner-banner ${runner.status}`}>
						<div class="macro-runner-info">
							<span class="macro-runner-dot" />
							<strong>{runner.macroName || "Macro"}</strong>
							<span class="macro-runner-meta">
								P{runner.seat + 1} ·{" "}
								{runner.mode === "infinite"
									? `Loop ${runner.currentLoop} (∞)`
									: `Loop ${runner.currentLoop}/${runner.totalLoops ?? 1}`}{" "}
								· Passo {runner.currentStep}/{runner.totalSteps}
								{runner.status === "paused" ? " · PAUSADO" : ""}
							</span>
						</div>
						<div class="macro-runner-actions">
							{runner.status === "running" ? (
								<button type="button" class="btn btn-xs btn-warn" onClick={onPause}>
									<Pause size={12} /> Pausar
								</button>
							) : (
								<button type="button" class="btn btn-xs btn-primary" onClick={onResume}>
									<Play size={12} /> Retomar
								</button>
							)}
							<button type="button" class="btn btn-xs btn-danger" onClick={onStop}>
								<Square size={12} /> Parar
							</button>
						</div>
					</div>
				)}

				<div class="macro-modal-body">
					<aside class="macro-sidebar">
						<div class="macro-sidebar-actions">
							<button type="button" class="btn btn-xs btn-primary" onClick={startNewMacro}>
								<Plus size={13} /> Novo
							</button>
							<button
								type="button"
								class="btn btn-xs btn-danger"
								title="Minimiza o modal e grava seus comandos no Switch"
								onClick={onStartRecording}
							>
								<Circle size={11} fill="currentColor" /> Gravar
							</button>
						</div>

						<label class="macro-record-opt">
							<input
								type="checkbox"
								checked={ignoreSticks}
								onChange={(e) => onToggleIgnoreSticks((e.target as HTMLInputElement).checked)}
							/>
							<span>Só botões/D-Pad ao gravar</span>
						</label>

						<div class="macro-list">
							{macros.length === 0 ? (
								<p class="macro-list-empty">
									Nenhum macro salvo ainda. Clique em <strong>Gravar</strong> ou <strong>Novo</strong>.
								</p>
							) : (
								macros.map((m) => {
									const isSelected = selectedId === m.id;
									const isActive = runner.macroId === m.id && runner.status !== "idle";
									const info = parseMacroScript(m.script);
									return (
										<div
											key={m.id}
											class={`macro-list-item ${isSelected ? "selected" : ""} ${isActive ? "running" : ""}`}
											onClick={() => loadMacro(m)}
										>
											<div class="macro-list-item-main">
												<span class="macro-list-name">{m.name}</span>
												<span class="macro-list-sub">
													P{m.defaultSeat + 1} ·{" "}
													{info.ok ? `${info.steps.length} passos · ${formatMacroDuration(info.totalMs)}` : "Inválido"}
												</span>
											</div>
											<div class="macro-list-item-btns" onClick={(e) => e.stopPropagation()}>
												<button
													type="button"
													class="btn btn-icon btn-xs"
													title="Executar com configuração salva"
													onClick={() =>
														onStart({
															id: m.id,
															seat: m.defaultSeat,
															mode: m.defaultMode,
															repeatCount: m.defaultRepeatCount,
															loopDelayMs: m.loopDelayMs,
														})}
												>
													<Play size={12} />
												</button>
												<button
													type="button"
													class="btn btn-icon btn-xs macro-del-btn"
													title="Excluir macro"
													onClick={() => {
														if (confirm(`Excluir o macro "${m.name}"?`)) {
															if (selectedId === m.id) startNewMacro();
															onDelete(m.id);
														}
													}}
												>
													<Trash2 size={12} />
												</button>
											</div>
										</div>
									);
								})
							)}
						</div>
					</aside>

					<section class="macro-editor-pane">
						<div class="macro-name-row">
							<input
								type="text"
								class="macro-name-input"
								maxLength={60}
								placeholder="Nome do macro (ex.: Farm de Moedas)"
								value={name}
								onInput={(e) => {
									setName((e.target as HTMLInputElement).value);
									setDirty(true);
								}}
							/>
							<button
								type="button"
								class="btn btn-xs"
								title="Importar arquivo .txt"
								onClick={() => fileInputRef.current?.click()}
							>
								<Upload size={12} /> Importar
							</button>
							<button type="button" class="btn btn-xs" title="Exportar arquivo .txt" onClick={handleExportTxt}>
								<Download size={12} /> Exportar
							</button>
							<button
								type="button"
								class={`btn btn-icon btn-xs ${showHelp ? "btn-primary" : ""}`}
								title="Ajuda de sintaxe"
								onClick={() => setShowHelp(!showHelp)}
							>
								<HelpCircle size={13} />
							</button>
							<input
								ref={fileInputRef}
								type="file"
								accept=".txt,text/plain"
								style="display: none"
								onChange={handleImportTxt}
							/>
						</div>

						{showHelp && (
							<div class="macro-syntax-help">
								<strong>Sintaxe (1 passo por linha):</strong> <code>&lt;AÇÃO&gt; &lt;duração_ms ou s&gt;</code>
								<div>
									<strong>Botões:</strong> <code>A B X Y L R ZL ZR UP DOWN LEFT RIGHT PLUS MINUS L3 R3 HOME CAPTURE</code>
								</div>
								<div>
									<strong>Espera / Combos:</strong> <code>WAIT 500</code> · <code>WAIT 1.5s</code> · <code>UP+A 200</code> ·{" "}
									<code># comentário</code>
								</div>
								<div>
									<strong>Analógicos:</strong> <code>LS_UP</code>, <code>LS_DOWN</code>, <code>LS_LEFT</code>,{" "}
									<code>LS_RIGHT</code>, <code>RS_*</code> ou coordenadas <code>LS(128,0)</code> (0–255, centro 128)
								</div>
							</div>
						)}

						<textarea
							class="macro-script-textarea"
							spellcheck={false}
							value={script}
							onInput={(e) => {
								setScript((e.target as HTMLTextAreaElement).value);
								setDirty(true);
							}}
							placeholder="A 120&#10;WAIT 500"
						/>

						<div class={`macro-validation-bar ${parsed.ok ? "ok" : "err"}`}>
							{parsed.ok ? (
								<span>
									✓ {parsed.steps.length} passo(s) · Ciclo: <strong>{formatMacroDuration(parsed.totalMs)}</strong>
								</span>
							) : (
								<span>⚠ {parsed.error}</span>
							)}
						</div>

						<div class="macro-run-config">
							<label class="macro-field">
								<span>Assento</span>
								<select
									value={seat}
									onChange={(e) => {
										setSeat(Number((e.target as HTMLSelectElement).value));
										setDirty(true);
									}}
								>
									{Array.from({ length: PAD_COUNT }, (_, i) => (
										<option key={i} value={i}>P{i + 1}</option>
									))}
								</select>
							</label>

							<label class="macro-field">
								<span>Repetição</span>
								<select
									value={mode}
									onChange={(e) => {
										setMode((e.target as HTMLSelectElement).value as MacroRunMode);
										setDirty(true);
									}}
								>
									<option value="once">1 vez</option>
									<option value="count">N vezes</option>
									<option value="infinite">Infinito (até pausar/parar)</option>
								</select>
							</label>

							{mode === "count" && (
								<label class="macro-field macro-field-sm">
									<span>Vezes</span>
									<input
										type="number"
										min={1}
										max={99999}
										value={repeatCount}
										onInput={(e) => {
											setRepeatCount(Math.max(1, Number((e.target as HTMLInputElement).value) || 1));
											setDirty(true);
										}}
									/>
								</label>
							)}

							{mode !== "once" && (
								<label class="macro-field macro-field-sm">
									<span>Pausa loop (ms)</span>
									<input
										type="number"
										min={0}
										max={3600000}
										step={50}
										value={loopDelayMs}
										onInput={(e) => {
											setLoopDelayMs(Math.max(0, Number((e.target as HTMLInputElement).value) || 0));
											setDirty(true);
										}}
									/>
								</label>
							)}
						</div>

						<div class="macro-editor-footer">
							<button
								type="button"
								class="btn btn-sm btn-secondary"
								disabled={!canSave}
								onClick={handleSave}
							>
								<Save size={14} /> {selectedId ? "Salvar Alterações" : "Salvar Macro"}
							</button>
							<button
								type="button"
								class="btn btn-sm btn-primary"
								disabled={!selectedId || !parsed.ok}
								title={!selectedId ? "Salve o macro primeiro para executar no servidor" : "Iniciar execução no servidor"}
								onClick={handleRun}
							>
								<Play size={14} /> Executar no Servidor
							</button>
						</div>
					</section>
				</div>
			</div>
		</div>
	);
}

import type { PadState } from "./pad.ts";

export type CaptureStatus = {
	running: boolean;
	source: string;
	error: string | null;
};

export type PicoStatus = {
	connected: boolean;
	path: string | null;
	error: string | null;
	wake: boolean;
};

export type StatusData = {
	capture: CaptureStatus;
	pico: PicoStatus;
	occupied: number[];
	playing: number;
	viewers?: number;
	pinRequired?: boolean;
	chatEnabled?: boolean;
	privacyMode?: boolean;
};

export type NodeStatus = {
	service: "s2pipe-node";
	uptimeSec: number;
} & StatusData;

export type SeatInfo = {
	seat: number;
	occupied: boolean;
	muted: boolean;
};

export type AdminState = {
	viewers: number;
	seats: SeatInfo[];
	allMuted: boolean;
	chatEnabled: boolean;
	privacyMode: boolean;
};

export type ChatMessage = {
	id: string;
	nick: string;
	text: string;
	time: number;
	seat?: number;
	isAdmin?: boolean;
	isSystem?: boolean;
};

export type ChatUser = {
	nick: string;
	seat?: number;
	isAdmin?: boolean;
};

export type VoiceSeatState = {
	seat: number;
	talking: boolean;
	muted: boolean;
};

export type VoiceParticipant = {
	identity: string;
	nick: string;
	seat?: number;
	role: "listener" | "speaker";
	talking: boolean;
	muted: boolean;
};

export type MacroRunMode = "once" | "count" | "infinite";

export type SavedMacro = {
	id: string;
	name: string;
	script: string;
	defaultSeat: number;
	defaultMode: MacroRunMode;
	defaultRepeatCount: number;
	loopDelayMs: number;
	updatedAt: number;
};

export type MacroRunnerState = {
	status: "idle" | "running" | "paused";
	macroId: string | null;
	macroName: string | null;
	seat: number;
	mode: MacroRunMode;
	currentLoop: number;
	totalLoops: number | null;
	currentStep: number;
	totalSteps: number;
	startedAt: number | null;
};

export type ClientMessage =
	| { op: "play"; data?: { count?: number }; pin?: string }
	| { op: "watch" }
	| { op: "pad"; data: PadState; seat?: number }
	| { op: "pong" }
	| { op: "admin_login"; password: string }
	| { op: "admin_kick"; seat: number }
	| { op: "admin_kick_all" }
	| { op: "admin_mute_seat"; seat: number; muted: boolean }
	| { op: "admin_mute_all"; muted: boolean }
	| { op: "admin_wake" }
	| { op: "admin_home" }
	| { op: "admin_toggle_chat"; enabled: boolean }
	| { op: "admin_clear_chat" }
	| { op: "admin_toggle_privacy"; enabled: boolean }
	| {
		op: "admin_macro_save";
		data: {
			id?: string;
			name: string;
			script: string;
			defaultSeat?: number;
			defaultMode?: MacroRunMode;
			defaultRepeatCount?: number;
			loopDelayMs?: number;
		};
	  }
	| { op: "admin_macro_delete"; id: string }
	| {
		op: "admin_macro_start";
		data: {
			id: string;
			seat?: number;
			mode?: MacroRunMode;
			repeatCount?: number;
			loopDelayMs?: number;
		};
	  }
	| { op: "admin_macro_pause" }
	| { op: "admin_macro_resume" }
	| { op: "admin_macro_stop" }
	| { op: "chat_send"; text: string }
	| { op: "chat_nick"; nick: string; silent?: boolean }
	| { op: "voice_signal"; toSeat: number; data: unknown }
	| { op: "voice_state"; talking: boolean; muted: boolean }
	| { op: "voice_token_req"; role: "listener" | "speaker" }
	| { op: "voice_leave_speaker" };

export type ServerMessage =
	| { op: "status"; data: StatusData }
	| { op: "play"; data: { playing: boolean; seats?: number[]; error?: string } }
	| { op: "ping" }
	| { op: "admin_auth"; data: { ok: boolean } }
	| { op: "admin_state"; data: AdminState }
	| { op: "input_status"; data: { muted: boolean; reason?: string } }
	| { op: "admin_wake_ack"; data: { success: boolean; reason?: string } }
	| { op: "admin_home_ack"; data: { success: boolean; reason?: string } }
	| { op: "chat_init"; data: { enabled: boolean; userNick: string; history: ChatMessage[]; users?: ChatUser[] } }
	| { op: "chat_users"; data: { users: ChatUser[] } }
	| { op: "chat_msg"; data: ChatMessage }
	| { op: "chat_nick_ack"; data: { nick: string; success: boolean; error?: string } }
	| { op: "chat_status"; data: { enabled: boolean } }
	| { op: "chat_cleared"; data: { history: ChatMessage[] } }
	| { op: "privacy_status"; data: { enabled: boolean } }
	| { op: "voice_signal"; fromSeat: number; toSeat: number; data: unknown }
	| { op: "voice_state"; seat: number; talking: boolean; muted: boolean }
	| { op: "voice_roster"; seats: VoiceSeatState[] }
	| {
		op: "voice_token_res";
		data: {
			token: string;
			url: string;
			role: "listener" | "speaker";
			backend: "livekit" | "legacy";
		};
	  }
	| {
		op: "voice_token_err";
		data: {
			reason: "NICK_REQUIRED" | "MUTED" | "MAX_SPEAKERS_REACHED" | "FORBIDDEN" | string;
			message: string;
		};
	  }
	| {
		op: "voice_roster_v2";
		data: {
			speakersCount: number;
			maxSpeakers: number;
			participants: VoiceParticipant[];
		};
	  }
	| {
		op: "voice_force_mute";
		data: {
			muted: boolean;
			reason?: string;
		};
	  }
	| {
		op: "admin_macros_state";
		data: {
			macros: SavedMacro[];
			runner: MacroRunnerState;
		};
	  }
	| {
		op: "admin_macro_ack";
		data: {
			ok: boolean;
			action: "save" | "delete" | "start" | "pause" | "resume" | "stop";
			id?: string;
			error?: string;
		};
	  };

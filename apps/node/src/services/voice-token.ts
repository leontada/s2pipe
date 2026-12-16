import { config } from "@/config.ts";
import type { VoiceParticipant } from "@s2pipe/shared/types/node";

interface ActiveSpeaker {
	ws: WebSocket;
	identity: string;
	nick: string;
	seat?: number;
	talking: boolean;
	muted: boolean;
	joinedAt: number;
}

const activeSpeakers = new Map<WebSocket, ActiveSpeaker>();
const ROOM_NAME = "s2pipe-voice";

function base64Url(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.byteLength; i++) {
		binary += String.fromCharCode(bytes[i]!);
	}
	return btoa(binary)
		.replace(/\+/g, "-")
		.replace(/\//g, "_")
		.replace(/=+$/, "");
}

async function createLiveKitJwt(options: {
	identity: string;
	name: string;
	canPublish: boolean;
	canSubscribe: boolean;
	seat?: number;
	ttlSeconds?: number;
}): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const ttl = options.ttlSeconds ?? 14400; // 4 hours

	const header = {
		alg: "HS256",
		typ: "JWT",
	};

	const metadataObj: Record<string, unknown> = {
		nick: options.name,
		role: options.canPublish ? "speaker" : "listener",
	};
	if (options.seat !== undefined) {
		metadataObj.seat = options.seat;
	}

	const payload = {
		exp: now + ttl,
		nbf: now - 5,
		iss: config.livekitApiKey,
		sub: options.identity,
		name: options.name,
		video: {
			room: ROOM_NAME,
			roomJoin: true,
			canPublish: options.canPublish,
			canSubscribe: options.canSubscribe,
			canPublishData: true,
		},
		metadata: JSON.stringify(metadataObj),
	};

	const encoder = new TextEncoder();
	const headerB64 = base64Url(encoder.encode(JSON.stringify(header)));
	const payloadB64 = base64Url(encoder.encode(JSON.stringify(payload)));
	const data = encoder.encode(`${headerB64}.${payloadB64}`);

	const key = await crypto.subtle.importKey(
		"raw",
		encoder.encode(config.livekitApiSecret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);

	const signature = await crypto.subtle.sign("HMAC", key, data);
	const sigB64 = base64Url(new Uint8Array(signature));

	return `${headerB64}.${payloadB64}.${sigB64}`;
}

export function getSpeakersCount(): number {
	return activeSpeakers.size;
}

export function getMaxSpeakers(): number {
	return config.maxVoiceSpeakers;
}

export function isSpeaker(ws: WebSocket): boolean {
	return activeSpeakers.has(ws);
}

export function getSpeaker(ws: WebSocket): ActiveSpeaker | undefined {
	return activeSpeakers.get(ws);
}

export async function requestListenerToken(params: {
	nick: string;
	seat?: number;
}): Promise<{ token: string; url: string; identity: string }> {
	const identity = `u_${crypto.randomUUID().slice(0, 8)}_${encodeURIComponent(params.nick)}`;
	const token = await createLiveKitJwt({
		identity,
		name: params.nick,
		canPublish: false,
		canSubscribe: true,
		seat: params.seat,
	});

	return {
		token,
		url: config.livekitUrl,
		identity,
	};
}

export async function requestSpeakerToken(params: {
	ws: WebSocket;
	nick: string;
	seat?: number;
}): Promise<
	| { ok: true; token: string; url: string; identity: string }
	| { ok: false; reason: "MAX_SPEAKERS_REACHED" | "ALREADY_SPEAKER" | string; message: string }
> {
	// If already an active speaker, refresh token
	const existing = activeSpeakers.get(params.ws);
	if (existing) {
		const token = await createLiveKitJwt({
			identity: existing.identity,
			name: params.nick,
			canPublish: true,
			canSubscribe: true,
			seat: params.seat ?? existing.seat,
		});
		existing.nick = params.nick;
		existing.seat = params.seat ?? existing.seat;
		return { ok: true, token, url: config.livekitUrl, identity: existing.identity };
	}

	if (activeSpeakers.size >= config.maxVoiceSpeakers) {
		return {
			ok: false,
			reason: "MAX_SPEAKERS_REACHED",
			message: `O limite de ${config.maxVoiceSpeakers} pessoas com microfone ativo no canal de voz foi atingido. Tente novamente mais tarde.`,
		};
	}

	const identity = `spk_${crypto.randomUUID().slice(0, 8)}_${encodeURIComponent(params.nick)}`;
	const token = await createLiveKitJwt({
		identity,
		name: params.nick,
		canPublish: true,
		canSubscribe: true,
		seat: params.seat,
	});

	activeSpeakers.set(params.ws, {
		ws: params.ws,
		identity,
		nick: params.nick,
		seat: params.seat,
		talking: false,
		muted: false,
		joinedAt: Date.now(),
	});

	return {
		ok: true,
		token,
		url: config.livekitUrl,
		identity,
	};
}

export function releaseSpeaker(ws: WebSocket): boolean {
	return activeSpeakers.delete(ws);
}

export function updateSpeakerState(
	ws: WebSocket,
	talking: boolean,
	muted: boolean,
): boolean {
	const speaker = activeSpeakers.get(ws);
	if (!speaker) return false;
	speaker.talking = talking;
	speaker.muted = muted;
	return true;
}

export function muteSpeakerByNick(nick: string, muted: boolean): { ws: WebSocket; speaker: ActiveSpeaker } | null {
	const lower = nick.trim().toLowerCase();
	for (const [ws, speaker] of activeSpeakers) {
		if (speaker.nick.toLowerCase() === lower) {
			speaker.muted = muted;
			if (muted) speaker.talking = false;
			return { ws, speaker };
		}
	}
	return null;
}

export function kickSpeakerByNick(nick: string): { ws: WebSocket; speaker: ActiveSpeaker } | null {
	const lower = nick.trim().toLowerCase();
	for (const [ws, speaker] of activeSpeakers) {
		if (speaker.nick.toLowerCase() === lower) {
			activeSpeakers.delete(ws);
			return { ws, speaker };
		}
	}
	return null;
}

export function muteAllSpeakers(muted: boolean): WebSocket[] {
	const sockets: WebSocket[] = [];
	for (const [ws, speaker] of activeSpeakers) {
		speaker.muted = muted;
		if (muted) speaker.talking = false;
		sockets.push(ws);
	}
	return sockets;
}

export function getVoiceRosterV2(): VoiceParticipant[] {
	const out: VoiceParticipant[] = [];
	for (const speaker of activeSpeakers.values()) {
		out.push({
			identity: speaker.identity,
			nick: speaker.nick,
			seat: speaker.seat,
			role: "speaker",
			talking: speaker.talking,
			muted: speaker.muted,
		});
	}
	return out;
}

import {
	Room,
	RoomEvent,
	Track,
	type RemoteTrack,
	type RemoteParticipant,
	type LocalTrackPublication,
} from "livekit-client";
import { startAudioWhip, type WhipHandle } from "./whep.ts";
import type {
	ClientMessage,
	VoiceParticipant,
	VoiceSeatState,
} from "@s2pipe/shared/types/node";

export type VoiceMode = "ptt" | "vad";

export type VoiceConfig = {
	mode: VoiceMode;
	pttKey: string;
	echoCancellation: boolean;
	noiseSuppression: boolean;
};

const DEFAULT_CONFIG: VoiceConfig = {
	mode: "ptt",
	pttKey: "KeyV",
	echoCancellation: true,
	noiseSuppression: true,
};

const ICE_SERVERS: RTCIceServer[] = [
	{ urls: "stun:stun.l.google.com:19302" },
	{ urls: "stun:stun1.l.google.com:19302" },
];

export class VoiceManager {
	private audioCtx: AudioContext | null = null;
	private micStream: MediaStream | null = null;
	private micSource: MediaStreamAudioSourceNode | null = null;
	private micGain: GainNode | null = null;
	private micAnalyser: AnalyserNode | null = null;
	private localDestination: MediaStreamAudioDestinationNode | null = null;
	private masterDestination: MediaStreamAudioDestinationNode | null = null;

	// Legacy Mesh & WHIP
	private peers = new Map<number, RTCPeerConnection>();
	private peerAudios = new Map<number, HTMLAudioElement>();
	private peerSources = new Map<number, MediaStreamAudioSourceNode>();
	private whipHandle: WhipHandle | null = null;
	private isBroadcasting = false;

	// LiveKit SFU
	private livekitRoom: Room | null = null;
	private livekitToken = "";
	private livekitUrl = "";
	private publishedPub: LocalTrackPublication | null = null;
	private remoteAudioElements = new Map<string, HTMLAudioElement>();
	private remoteVolume = 1.0;
	private remoteMuted = false;
	public isSpeakerRole = false;
	public isLiveKit = true;
	public get isLegacy(): boolean {
		return !this.isLiveKit;
	}
	public maxSpeakers = 8;
	public v2Roster: VoiceParticipant[] = [];
	public activeSpeakingNicks = new Set<string>();
	private micLevel = 0;

	public getMicLevel(): number {
		return this.isMuted ? 0 : this.micLevel;
	}

	public isParticipantSpeaking(nick: string): boolean {
		return this.activeSpeakingNicks.has(nick);
	}

	private micInitPromise: Promise<boolean> | null = null;
	private mySeat: number | null = null;
	private occupiedSeats: number[] = [];
	private nodeUrl = "";
	private sendWs: ((msg: ClientMessage) => void) | null = null;

	private config: VoiceConfig = { ...DEFAULT_CONFIG };
	private isPttActive = false;
	private isToggleMuted = true;
	private currentTalking = false;

	private vadInterval: number | null = null;
	private listeners = new Set<() => void>();

	public roster = new Map<number, VoiceSeatState>();

	constructor() {
		this.loadConfig();
	}

	private loadConfig(): void {
		try {
			const saved = localStorage.getItem("s2pipe_voice_config");
			if (saved) {
				this.config = { ...DEFAULT_CONFIG, ...JSON.parse(saved) };
			}
		} catch {}
	}

	public saveConfig(config: Partial<VoiceConfig>): void {
		this.config = { ...this.config, ...config };
		try {
			localStorage.setItem("s2pipe_voice_config", JSON.stringify(this.config));
		} catch {}
		this.updateGain();
		this.notify();
	}

	public getConfig(): VoiceConfig {
		return { ...this.config };
	}

	public subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private notify(): void {
		for (const l of this.listeners) l();
	}

	public get activeMode(): VoiceMode {
		return this.config.mode;
	}

	public get isMuted(): boolean {
		if (this.config.mode === "ptt") {
			return !this.isPttActive;
		}
		return this.isToggleMuted;
	}

	public get isTalking(): boolean {
		return this.currentTalking;
	}

	public get broadcasting(): boolean {
		return this.isLiveKit ? this.isSpeakerRole : this.isBroadcasting;
	}

	public get hasMicPermission(): boolean {
		return this.micStream !== null;
	}

	public get speakerCount(): number {
		return this.v2Roster.filter((p) => p.role === "speaker").length;
	}

	public setPttPressed(pressed: boolean): void {
		if (this.config.mode !== "ptt") return;
		if (this.isPttActive === pressed) return;
		if (this.audioCtx && this.audioCtx.state === "suspended") {
			void this.audioCtx.resume().catch(() => {});
		}
		this.isPttActive = pressed;
		this.updateGain();
		this.notify();
	}

	public toggleMute(): void {
		if (this.audioCtx && this.audioCtx.state === "suspended") {
			void this.audioCtx.resume().catch(() => {});
		}
		if (this.config.mode === "ptt") {
			this.isPttActive = !this.isPttActive;
		} else {
			this.isToggleMuted = !this.isToggleMuted;
		}
		this.updateGain();
		this.notify();
	}

	public setToggleMuted(muted: boolean): void {
		this.isToggleMuted = muted;
		this.updateGain();
		this.notify();
	}

	public setMode(mode: VoiceMode): void {
		this.saveConfig({ mode });
		if (mode === "ptt") {
			this.isPttActive = false;
		} else {
			this.isToggleMuted = false;
		}
		if (this.audioCtx && this.audioCtx.state === "suspended") {
			void this.audioCtx.resume().catch(() => {});
		}
		this.updateGain();
		this.notify();
	}

	public async initMicrophone(): Promise<boolean> {
		if (this.micStream) return true;
		if (this.micInitPromise) return this.micInitPromise;

		this.micInitPromise = (async () => {
			try {
				const stream = await navigator.mediaDevices.getUserMedia({
					audio: {
						echoCancellation: this.config.echoCancellation,
						noiseSuppression: this.config.noiseSuppression,
						autoGainControl: true,
					},
				});

				this.micStream = stream;
				const AudioContextClass = window.AudioContext ||
					(window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
				const ctx = new AudioContextClass();
				this.audioCtx = ctx;

				this.micSource = ctx.createMediaStreamSource(stream);
				this.micGain = ctx.createGain();
				this.micAnalyser = ctx.createAnalyser();
				this.micAnalyser.fftSize = 256;

				this.localDestination = ctx.createMediaStreamDestination();
				this.masterDestination = ctx.createMediaStreamDestination();

				this.micSource.connect(this.micGain);
				this.micGain.connect(this.micAnalyser);
				this.micGain.connect(this.localDestination);
				this.micGain.connect(this.masterDestination);

				// Loop de renderização com ganho 0 para Chromium / Blink
				const dummyGain = ctx.createGain();
				dummyGain.gain.value = 0;
				this.micGain.connect(dummyGain);
				dummyGain.connect(ctx.destination);

				if (ctx.state === "suspended") {
					void ctx.resume().catch(() => {});
				}

				this.updateGain();
				this.startVad();

				if (!this.isLiveKit) {
					this.reconnectPeers();
					this.checkBroadcasterRole();
				}

				this.notify();
				return true;
			} catch (err) {
				console.warn("[Voice] Microphone access failed or denied:", err);
				return false;
			} finally {
				this.micInitPromise = null;
			}
		})();

		return this.micInitPromise;
	}

	private updateGain(): void {
		if (!this.micGain) return;
		const muted = this.isMuted;
		const target = muted ? 0.0 : 1.0;
		if (this.audioCtx && this.audioCtx.state === "running") {
			try {
				this.micGain.gain.cancelScheduledValues(this.audioCtx.currentTime);
				this.micGain.gain.setTargetAtTime(target, this.audioCtx.currentTime, 0.01);
			} catch {
				this.micGain.gain.value = target;
			}
		} else {
			this.micGain.gain.value = target;
			if (this.audioCtx && this.audioCtx.state === "suspended" && !muted) {
				void this.audioCtx.resume().catch(() => {});
			}
		}

		// Sincroniza track no LiveKit
		if (this.publishedPub?.track) {
			if (muted) {
				void this.publishedPub.track.mute();
			} else {
				void this.publishedPub.track.unmute();
			}
		}

		if (muted && this.currentTalking) {
			this.currentTalking = false;
			this.broadcastVoiceState();
		}
	}

	private startVad(): void {
		if (this.vadInterval) clearInterval(this.vadInterval);
		const dataArray = new Uint8Array(this.micAnalyser?.frequencyBinCount ?? 128);

		this.vadInterval = window.setInterval(() => {
			if (!this.micAnalyser || this.isMuted) {
				this.micLevel = 0;
				if (this.currentTalking) {
					this.currentTalking = false;
					this.broadcastVoiceState();
					this.notify();
				}
				return;
			}

			this.micAnalyser.getByteFrequencyData(dataArray);
			let sum = 0;
			for (let i = 0; i < dataArray.length; i++) {
				sum += dataArray[i]!;
			}
			const average = sum / dataArray.length;
			this.micLevel = Math.min(100, Math.round((average / 128) * 100 * 2.2));
			const talking = average > 18;

			if (talking !== this.currentTalking) {
				this.currentTalking = talking;
				this.broadcastVoiceState();
				this.notify();
			}
		}, 60);
	}

	private broadcastVoiceState(): void {
		if (!this.sendWs) return;
		this.sendWs({
			op: "voice_state",
			talking: this.currentTalking,
			muted: this.isMuted,
		});
	}

	// ==========================================
	// LIVEKIT SFU INTEGRATION
	// ==========================================

	public requestListenerToken(): void {
		if (this.sendWs) {
			this.sendWs({ op: "voice_token_req", role: "listener" });
		}
	}

	public requestSpeakerRole(): void {
		if (this.sendWs) {
			this.sendWs({ op: "voice_token_req", role: "speaker" });
		}
	}

	public leaveSpeakerRole(): void {
		if (this.publishedPub && this.livekitRoom) {
			try {
				void this.livekitRoom.localParticipant.unpublishTrack(this.publishedPub.track!);
			} catch {}
			this.publishedPub = null;
		}
		this.isSpeakerRole = false;
		if (this.sendWs) {
			this.sendWs({ op: "voice_leave_speaker" });
			this.sendWs({ op: "voice_token_req", role: "listener" });
		}
		this.notify();
	}

	public async handleTokenResponse(data: {
		token: string;
		url: string;
		role: "listener" | "speaker";
		backend: "livekit" | "legacy";
	}): Promise<void> {
		this.isLiveKit = data.backend === "livekit";

		if (!this.isLiveKit) {
			// Em modo legado, fecha LiveKit e mantém mesh ativo
			if (this.livekitRoom) {
				this.livekitRoom.disconnect();
				this.livekitRoom = null;
			}
			return;
		}

		// Fecha legado se ativo
		this.closeAllPeers();
		this.stopBroadcast();

		this.livekitToken = data.token;
		this.livekitUrl = data.url;

		if (data.role === "speaker") {
			// O token de ouvinte anterior não possui permissão para publicar áudio.
			// É mandatório reconectar com o novo token de speaker se não estivermos já como speaker conectado!
			const shouldReconnect = !this.livekitRoom || this.livekitRoom.state !== "connected" || !this.isSpeakerRole;
			if (shouldReconnect) {
				await this.connectLiveKitRoom(data.url, data.token);
			}
			this.isSpeakerRole = true;
			await this.publishLocalMicToLiveKit();
		} else {
			// Papel listener: se estava como speaker e saiu, reconecta como ouvinte
			const shouldReconnect = !this.livekitRoom || this.livekitRoom.state !== "connected" || this.isSpeakerRole;
			if (shouldReconnect) {
				await this.connectLiveKitRoom(data.url, data.token);
			}
			this.isSpeakerRole = false;
			if (this.publishedPub && this.livekitRoom) {
				try {
					void this.livekitRoom.localParticipant.unpublishTrack(this.publishedPub.track!);
				} catch {}
				this.publishedPub = null;
			}
		}
		this.notify();
	}

	private async connectLiveKitRoom(url: string, token: string): Promise<void> {
		if (this.livekitRoom) {
			try {
				this.livekitRoom.disconnect();
			} catch {}
			this.livekitRoom = null;
			for (const el of this.remoteAudioElements.values()) {
				try { el.remove(); } catch {}
			}
			this.remoteAudioElements.clear();
		}

		const room = new Room({
			adaptiveStream: true,
			dynacast: true,
		});
		this.livekitRoom = room;

		room.on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub: unknown, participant: RemoteParticipant) => {
			if (track.kind === Track.Kind.Audio) {
				const el = track.attach();
				el.volume = this.remoteVolume;
				el.muted = this.remoteMuted;
				el.style.display = "none";
				el.setAttribute("data-livekit-participant", participant.identity || "");
				if (typeof document !== "undefined" && document.body) {
					document.body.appendChild(el);
				}
				void el.play().catch((err: unknown) => {
					console.warn("[Voice] Remote track play pending user gesture:", err);
				});
				this.remoteAudioElements.set(track.sid || participant.identity, el);
			}
		});

		room.on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, _pub: unknown, participant: RemoteParticipant) => {
			track.detach();
			const key = track.sid || participant.identity;
			const el = this.remoteAudioElements.get(key);
			if (el) {
				try { el.remove(); } catch {}
				this.remoteAudioElements.delete(key);
			}
		});

		room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
			if (!room.canPlaybackAudio) {
				console.warn("[Voice] Audio playback blocked by browser. Unlocking on next user gesture.");
			}
		});

		room.on(RoomEvent.ActiveSpeakersChanged, (speakers: Array<{ name?: string; identity?: string }>) => {
			this.activeSpeakingNicks.clear();
			for (const p of speakers) {
				if (p.name) {
					this.activeSpeakingNicks.add(p.name);
				} else if (p.identity) {
					const parts = p.identity.split("_");
					if (parts.length >= 3) {
						this.activeSpeakingNicks.add(decodeURIComponent(parts.slice(2).join("_")));
					} else {
						this.activeSpeakingNicks.add(p.identity);
					}
				}
			}
			this.notify();
		});

		room.on(RoomEvent.Disconnected, () => {
			this.activeSpeakingNicks.clear();
			for (const el of this.remoteAudioElements.values()) {
				try { el.remove(); } catch {}
			}
			this.remoteAudioElements.clear();
			this.publishedPub = null;
			this.isSpeakerRole = false;
			this.notify();
		});

		try {
			await room.connect(url, token);
			void room.startAudio().catch(() => {});
		} catch (err) {
			console.warn("[Voice] LiveKit connect failed:", err);
		}
	}

	private async publishLocalMicToLiveKit(): Promise<void> {
		if (!this.livekitRoom || this.livekitRoom.state !== "connected") return;
		const ok = await this.initMicrophone();
		if (!ok || !this.micStream) return;

		// Prioriza a track nativa do microfone (getUserMedia) para transmissão direta ao LiveKit
		const nativeTrack = this.micStream.getAudioTracks()[0];
		const destTrack = this.localDestination?.stream.getAudioTracks()[0];
		const audioTrack = nativeTrack || destTrack;
		if (!audioTrack) return;

		if (this.publishedPub) {
			if (this.publishedPub.track === audioTrack) {
				if (this.isMuted) {
					audioTrack.enabled = false;
					void this.publishedPub.track?.mute();
				} else {
					audioTrack.enabled = true;
					void this.publishedPub.track?.unmute();
				}
				return;
			}
			try {
				void this.livekitRoom.localParticipant.unpublishTrack(this.publishedPub.track!);
			} catch {}
			this.publishedPub = null;
		}

		try {
			this.publishedPub = await this.livekitRoom.localParticipant.publishTrack(audioTrack, {
				name: "microphone",
				source: Track.Source.Microphone,
			});
			if (this.isMuted) {
				audioTrack.enabled = false;
				void this.publishedPub.track?.mute();
			} else {
				audioTrack.enabled = true;
				void this.publishedPub.track?.unmute();
			}
		} catch (err) {
			console.warn("[Voice] Failed to publish mic track to LiveKit:", err);
		}
	}

	public handleVoiceRosterV2(data: {
		speakersCount: number;
		maxSpeakers: number;
		participants: VoiceParticipant[];
	}): void {
		this.maxSpeakers = data.maxSpeakers;
		this.v2Roster = data.participants;

		// Sincroniza também roster por assento para manter badges P1..P4 retrocompatíveis
		for (const p of data.participants) {
			if (p.seat !== undefined) {
				this.roster.set(p.seat, {
					seat: p.seat,
					talking: p.talking,
					muted: p.muted,
				});
			}
		}
		this.notify();
	}

	public handleForceMute(data: { muted: boolean; reason?: string }): void {
		if (data.muted) {
			this.isPttActive = false;
			this.isToggleMuted = true;
			this.updateGain();
			this.notify();
		}
	}

	public setRemoteVolume(volume: number): void {
		this.remoteVolume = Math.max(0, Math.min(1, volume));
		for (const el of this.remoteAudioElements.values()) {
			el.volume = this.remoteVolume;
		}
	}

	public setRemoteMuted(muted: boolean): void {
		this.remoteMuted = muted;
		for (const el of this.remoteAudioElements.values()) {
			el.muted = muted;
			if (!muted && el.paused) {
				void el.play().catch(() => {});
			}
		}
	}

	// ==========================================
	// SESSION SYNC & LEGACY MESH SUPPORT
	// ==========================================

	public syncSession(
		nodeUrl: string,
		sendWs: (msg: ClientMessage) => void,
		mySeats: number[],
		occupied: number[],
	): void {
		this.nodeUrl = nodeUrl;
		this.sendWs = sendWs;

		const allOccupied = new Set<number>(occupied);
		for (const s of mySeats) allOccupied.add(s);
		this.occupiedSeats = Array.from(allOccupied).sort((a, b) => a - b);

		const prevSeat = this.mySeat;
		this.mySeat = mySeats.length > 0 ? mySeats[0]! : null;

		if (this.audioCtx && this.audioCtx.state === "suspended") {
			void this.audioCtx.resume().catch(() => {});
		}

		if (!this.isLiveKit) {
			if (prevSeat !== this.mySeat) {
				this.reconnectPeers();
			} else {
				this.updateMeshTopology();
			}
			this.checkBroadcasterRole();
		}
	}

	private reconnectPeers(): void {
		this.closeAllPeers();
		this.updateMeshTopology();
	}

	private closeAllPeers(): void {
		for (const [_seat, pc] of this.peers) {
			pc.close();
		}
		this.peers.clear();

		for (const [_seat, audio] of this.peerAudios) {
			audio.pause();
			audio.srcObject = null;
		}
		this.peerAudios.clear();
		this.peerSources.clear();
	}

	private updateMeshTopology(): void {
		if (this.mySeat === null || !this.localDestination) return;

		const targetSeats = this.occupiedSeats.filter((s) => s !== this.mySeat);

		for (const [seat, pc] of this.peers) {
			if (!targetSeats.includes(seat)) {
				pc.close();
				this.peers.delete(seat);
				const audio = this.peerAudios.get(seat);
				if (audio) {
					audio.pause();
					audio.srcObject = null;
					this.peerAudios.delete(seat);
				}
				this.peerSources.delete(seat);
			}
		}

		for (const otherSeat of targetSeats) {
			if (!this.peers.has(otherSeat)) {
				if (this.mySeat < otherSeat) {
					void this.initiatePeerConnection(otherSeat);
				}
			}
		}
	}

	private createPeer(targetSeat: number): RTCPeerConnection {
		const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
		this.peers.set(targetSeat, pc);

		if (this.localDestination) {
			for (const track of this.localDestination.stream.getAudioTracks()) {
				pc.addTrack(track, this.localDestination.stream);
			}
		}

		pc.onicecandidate = (event) => {
			if (event.candidate && this.sendWs) {
				this.sendWs({
					op: "voice_signal",
					toSeat: targetSeat,
					data: { type: "candidate", candidate: event.candidate },
				});
			}
		};

		pc.ontrack = (event) => {
			const stream = event.streams[0] || new MediaStream([event.track]);

			let audio = this.peerAudios.get(targetSeat);
			if (!audio) {
				audio = new Audio();
				audio.autoplay = true;
				this.peerAudios.set(targetSeat, audio);
			}
			audio.srcObject = stream;
			void audio.play().catch(() => {});

			if (this.audioCtx && this.masterDestination && !this.peerSources.has(targetSeat)) {
				try {
					const source = this.audioCtx.createMediaStreamSource(stream);
					source.connect(this.masterDestination);
					this.peerSources.set(targetSeat, source);
				} catch (err) {
					console.warn("[Voice] Error attaching peer to master mixer:", err);
				}
			}
		};

		return pc;
	}

	private async initiatePeerConnection(targetSeat: number): Promise<void> {
		const pc = this.createPeer(targetSeat);
		const offer = await pc.createOffer();
		await pc.setLocalDescription(offer);

		if (this.sendWs) {
			this.sendWs({
				op: "voice_signal",
				toSeat: targetSeat,
				data: { type: "offer", sdp: offer.sdp },
			});
		}
	}

	public async handleSignal(fromSeat: number, data: any): Promise<void> {
		if (this.mySeat === null || this.isLiveKit) return;

		let pc = this.peers.get(fromSeat);

		if (data?.type === "offer") {
			if (!pc) pc = this.createPeer(fromSeat);
			await pc.setRemoteDescription(new RTCSessionDescription({ type: "offer", sdp: data.sdp }));
			const answer = await pc.createAnswer();
			await pc.setLocalDescription(answer);

			if (this.sendWs) {
				this.sendWs({
					op: "voice_signal",
					toSeat: fromSeat,
					data: { type: "answer", sdp: answer.sdp },
				});
			}
		} else if (data?.type === "answer") {
			if (pc) {
				await pc.setRemoteDescription(new RTCSessionDescription({ type: "answer", sdp: data.sdp }));
			}
		} else if (data?.type === "candidate" && data.candidate) {
			if (pc) {
				await pc.addIceCandidate(new RTCIceCandidate(data.candidate)).catch(() => {});
			}
		}
	}

	private checkBroadcasterRole(): void {
		if (this.isLiveKit) return;
		const leaderSeat = this.occupiedSeats.length > 0 ? this.occupiedSeats[0] : null;
		const shouldBroadcast = this.mySeat !== null && this.mySeat === leaderSeat;

		if (shouldBroadcast && !this.isBroadcasting) {
			this.startBroadcast();
		} else if (!shouldBroadcast && this.isBroadcasting) {
			this.stopBroadcast();
		}
	}

	private async startBroadcast(): Promise<void> {
		if (!this.masterDestination || !this.nodeUrl) return;
		if (this.audioCtx && this.audioCtx.state === "suspended") {
			await this.audioCtx.resume().catch(() => {});
		}
		this.isBroadcasting = true;
		this.notify();

		try {
			this.whipHandle = await startAudioWhip(
				this.nodeUrl,
				this.masterDestination.stream,
				"/switch-voice/whip",
			);
			if (!this.whipHandle) {
				this.isBroadcasting = false;
				this.notify();
				setTimeout(() => this.checkBroadcasterRole(), 2500);
				return;
			}
			this.whipHandle.pc.addEventListener("connectionstatechange", () => {
				const state = this.whipHandle?.pc.connectionState;
				if (state === "failed" || state === "closed") {
					this.stopBroadcast();
					this.checkBroadcasterRole();
				}
			});
		} catch (err) {
			console.warn("[Voice] WHIP broadcast failed:", err);
			this.isBroadcasting = false;
			this.notify();
			setTimeout(() => this.checkBroadcasterRole(), 2500);
		}
	}

	private stopBroadcast(): void {
		if (this.whipHandle) {
			void this.whipHandle.close();
			this.whipHandle = null;
		}
		this.isBroadcasting = false;
		this.notify();
	}

	public updateRoster(seats: VoiceSeatState[]): void {
		this.roster.clear();
		for (const s of seats) {
			this.roster.set(s.seat, s);
		}
		this.notify();
	}

	public updateSeatState(seat: number, talking: boolean, muted: boolean): void {
		this.roster.set(seat, { seat, talking, muted });
		this.notify();
	}

	public resumeAudios(): void {
		if (this.audioCtx && this.audioCtx.state === "suspended") {
			void this.audioCtx.resume().catch(() => {});
		}
		if (this.livekitRoom) {
			void this.livekitRoom.startAudio().catch(() => {});
		}
		for (const audio of this.peerAudios.values()) {
			if (audio.paused) {
				void audio.play().catch(() => {});
			}
		}
		for (const audio of this.remoteAudioElements.values()) {
			if (audio.paused) {
				void audio.play().catch(() => {});
			}
		}
	}

	public async getDiagnostics(): Promise<Record<string, unknown>> {
		let currentLevelPercent = 0;
		if (this.micAnalyser) {
			const buf = new Uint8Array(this.micAnalyser.frequencyBinCount);
			this.micAnalyser.getByteFrequencyData(buf);
			let sum = 0;
			for (let i = 0; i < buf.length; i++) sum += buf[i]!;
			const avg = sum / buf.length;
			currentLevelPercent = Math.round((avg / 255) * 100);
		}

		return {
			backend: this.isLiveKit ? "LiveKit SFU" : "Legacy P2P Mesh",
			livekitRoomState: this.livekitRoom?.state ?? "disconnected",
			livekitParticipants: this.livekitRoom?.remoteParticipants.size ?? 0,
			isSpeakerRole: this.isSpeakerRole,
			speakerCount: `${this.speakerCount}/${this.maxSpeakers}`,
			mode: this.config.mode,
			isMuted: this.isMuted,
			isTalking: this.currentTalking,
			inputLevelPercent: `${currentLevelPercent}%`,
			audioContextState: this.audioCtx?.state ?? "none",
			micStreamActive: this.micStream?.active ?? false,
			remoteAudioCount: this.remoteAudioElements.size,
			peerConnections: this.peers.size,
		};
	}

	public destroy(): void {
		if (this.vadInterval) clearInterval(this.vadInterval);
		this.leaveSpeakerRole();
		if (this.livekitRoom) {
			this.livekitRoom.disconnect();
			this.livekitRoom = null;
		}
		this.stopBroadcast();
		this.closeAllPeers();

		if (this.micStream) {
			for (const t of this.micStream.getTracks()) t.stop();
			this.micStream = null;
		}
		if (this.audioCtx) {
			void this.audioCtx.close();
			this.audioCtx = null;
		}
		this.listeners.clear();
	}
}

export const voiceManager = new VoiceManager();

if (typeof globalThis !== "undefined") {
	// deno-lint-ignore no-explicit-any
	const g = globalThis as any;
	g.__voiceManager = voiceManager;
	g.__voiceDebug = async () => {
		const diag = await voiceManager.getDiagnostics();
		console.log(
			"%c=== [Voice] DIAGNÓSTICO DO CANAL DE VOZ ===",
			"color: #00ff88; font-weight: bold; font-size: 14px;",
		);
		console.table(diag);
		return diag;
	};
}

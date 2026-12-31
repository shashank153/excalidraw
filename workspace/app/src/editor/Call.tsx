import clsx from "clsx";
import { useEffect, useRef, useState } from "react";

import {
  DeviceDesktopIcon,
  microphoneIcon,
  microphoneMutedIcon,
} from "@excalidraw/excalidraw/components/icons";

import { get } from "../api";
import { IconButton, toastError } from "../ui";

import type { Socket } from "socket.io-client";

import type { Participant } from "./sync";

type Peer = {
  connection: RTCPeerConnection;
  audio: MediaStream | null;
  screen: MediaStream | null;
  makingOffer: boolean;
  /** gives way when both sides change something at the same time */
  polite: boolean;
  ignoring: boolean;
};

type CallState = {
  joined: boolean;
  muted: boolean;
  sharing: boolean;
  speaking: Set<string>;
  audio: [string, MediaStream][];
  screens: [string, MediaStream][];
};

const IDLE: CallState = {
  joined: false,
  muted: false,
  sharing: false,
  speaking: new Set(),
  audio: [],
  screens: [],
};

const SPEAKING_LEVEL = 0.018;

/** voice and screens, sent directly between everyone's browsers */
class Call {
  private readonly socket: Socket;
  private readonly onState: (state: CallState) => void;
  private readonly peers = new Map<string, Peer>();
  private iceServers: RTCIceServer[] = [];
  private microphone: MediaStream | null = null;
  private screen: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private meters = new Map<string, AnalyserNode>();
  private meterTimer = 0;
  private state = IDLE;

  constructor(socket: Socket, onState: (state: CallState) => void) {
    this.socket = socket;
    this.onState = onState;
    socket.on("call:peers", this.onPeers);
    socket.on("call:signal", this.onSignal);
    socket.on("call:left", this.onLeft);
    socket.on("init", this.onReconnected);
  }

  private publish(next: Partial<CallState> = {}) {
    const streams = (kind: "audio" | "screen") =>
      [...this.peers].flatMap(([id, peer]): [string, MediaStream][] =>
        peer[kind] ? [[id, peer[kind]]] : [],
      );
    this.state = {
      ...this.state,
      ...next,
      audio: streams("audio"),
      screens: streams("screen"),
    };
    this.onState(this.state);
  }

  async join() {
    if (!navigator.mediaDevices) {
      throw new Error("Calls only work on https:// addresses and localhost");
    }
    try {
      this.microphone = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true },
      });
    } catch {
      throw new Error("Allow the microphone in your browser to join the call");
    }
    const config = await get<{ iceServers: RTCIceServer[] }>("/api/config");
    this.iceServers = config.iceServers;
    this.audioContext = new AudioContext();
    this.measure(this.socket.id!, this.microphone);
    this.meterTimer = window.setInterval(() => this.updateSpeaking(), 200);
    this.socket.emit("call:join");
    this.publish({ joined: true, muted: false, sharing: false });
  }

  leave() {
    if (!this.state.joined) {
      return;
    }
    this.socket.emit("call:leave");
    this.stop();
  }

  private stop() {
    window.clearInterval(this.meterTimer);
    for (const { connection } of this.peers.values()) {
      connection.close();
    }
    this.peers.clear();
    this.meters.clear();
    for (const stream of [this.microphone, this.screen]) {
      stream?.getTracks().forEach((track) => track.stop());
    }
    void this.audioContext?.close();
    this.microphone = null;
    this.screen = null;
    this.audioContext = null;
    this.publish(IDLE);
  }

  toggleMute() {
    const muted = !this.state.muted;
    this.microphone?.getAudioTracks().forEach((track) => {
      track.enabled = !muted;
    });
    this.publish({ muted });
    this.sendState();
  }

  async toggleScreen() {
    if (this.screen) {
      for (const { connection } of this.peers.values()) {
        for (const sender of connection.getSenders()) {
          if (sender.track?.kind === "video") {
            connection.removeTrack(sender);
          }
        }
      }
      this.screen.getTracks().forEach((track) => track.stop());
      this.screen = null;
    } else {
      this.screen = await navigator.mediaDevices.getDisplayMedia({
        video: true,
      });
      const [track] = this.screen.getVideoTracks();
      // stopped from the browser's own bar
      track.onended = () => this.screen && void this.toggleScreen();
      for (const { connection } of this.peers.values()) {
        connection.addTrack(track, this.screen);
      }
    }
    this.publish({ sharing: !!this.screen });
    this.sendState();
  }

  private sendState() {
    const { muted, sharing } = this.state;
    this.socket.emit("call:state", { muted, sharing });
  }

  private connectTo(id: string): Peer {
    const existing = this.peers.get(id);
    if (existing) {
      return existing;
    }
    const connection = new RTCPeerConnection({ iceServers: this.iceServers });
    const peer: Peer = {
      connection,
      audio: null,
      screen: null,
      makingOffer: false,
      polite: this.socket.id! < id,
      ignoring: false,
    };
    this.peers.set(id, peer);

    connection.onnegotiationneeded = async () => {
      try {
        peer.makingOffer = true;
        await connection.setLocalDescription();
        this.signal(id, { description: connection.localDescription });
      } catch (error) {
        console.error(error);
      } finally {
        peer.makingOffer = false;
      }
    };
    connection.onicecandidate = ({ candidate }) =>
      candidate && this.signal(id, { candidate });
    connection.onconnectionstatechange = () => {
      if (connection.connectionState === "failed") {
        connection.restartIce();
      }
    };
    connection.ontrack = ({ track, streams: [stream] }) => {
      if (track.kind === "audio") {
        peer.audio = stream;
        this.measure(id, stream);
      } else {
        peer.screen = stream;
        stream.onremovetrack = () => {
          peer.screen = null;
          this.publish();
        };
      }
      this.publish();
    };

    for (const stream of [this.microphone, this.screen]) {
      stream
        ?.getTracks()
        .forEach((track) => connection.addTrack(track, stream));
    }
    return peer;
  }

  private signal(id: string, data: unknown) {
    this.socket.emit("call:signal", id, data);
  }

  private onPeers = (ids: string[]) => {
    ids.forEach((id) => this.connectTo(id));
  };

  private onSignal = async (
    from: string,
    data: {
      description?: RTCSessionDescriptionInit;
      candidate?: RTCIceCandidateInit;
    },
  ) => {
    if (!this.state.joined) {
      return;
    }
    const peer = this.connectTo(from);
    const { connection } = peer;
    try {
      if (data.description) {
        const collides =
          data.description.type === "offer" &&
          (peer.makingOffer || connection.signalingState !== "stable");
        peer.ignoring = collides && !peer.polite;
        if (peer.ignoring) {
          return;
        }
        await connection.setRemoteDescription(data.description);
        if (data.description.type === "offer") {
          await connection.setLocalDescription();
          this.signal(from, { description: connection.localDescription });
        }
      } else if (data.candidate) {
        await connection.addIceCandidate(data.candidate);
      }
    } catch (error) {
      if (!peer.ignoring) {
        console.error(error);
      }
    }
  };

  private onLeft = (id: string) => {
    this.peers.get(id)?.connection.close();
    this.peers.delete(id);
    this.meters.delete(id);
    this.publish();
  };

  /** the server forgot about us, and we have a new id */
  private onReconnected = () => {
    if (this.state.joined) {
      const { muted, sharing } = this.state;
      for (const id of [...this.peers.keys()]) {
        this.onLeft(id);
      }
      this.meters.clear();
      this.measure(this.socket.id!, this.microphone!);
      this.socket.emit("call:join");
      this.publish({ muted, sharing });
      this.sendState();
    }
  };

  private measure(id: string, stream: MediaStream) {
    if (this.audioContext) {
      const analyser = this.audioContext.createAnalyser();
      analyser.fftSize = 512;
      this.audioContext.createMediaStreamSource(stream).connect(analyser);
      this.meters.set(id, analyser);
    }
  }

  private updateSpeaking() {
    const samples = new Float32Array(512);
    const speaking = new Set<string>();
    for (const [id, analyser] of this.meters) {
      analyser.getFloatTimeDomainData(samples);
      const power = samples.reduce((sum, value) => sum + value * value, 0);
      if (Math.sqrt(power / samples.length) > SPEAKING_LEVEL) {
        speaking.add(id);
      }
    }
    if ([...speaking].join() !== [...this.state.speaking].join()) {
      this.publish({ speaking });
    }
  }

  destroy() {
    this.leave();
    this.socket.off("call:peers", this.onPeers);
    this.socket.off("call:signal", this.onSignal);
    this.socket.off("call:left", this.onLeft);
    this.socket.off("init", this.onReconnected);
  }
}

export const useCall = (socket: Socket | undefined) => {
  const [call, setCall] = useState<Call | null>(null);
  const [state, setState] = useState(IDLE);
  useEffect(() => {
    if (!socket) {
      return;
    }
    const next = new Call(socket, setState);
    setCall(next);
    return () => {
      next.destroy();
      setCall(null);
    };
  }, [socket]);
  return { call, state };
};

const Media = ({
  stream,
  kind,
}: {
  stream: MediaStream;
  kind: "audio" | "video";
}) => {
  const ref = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  useEffect(() => {
    ref.current!.srcObject = stream;
  }, [stream]);
  return kind === "audio" ? (
    <audio ref={ref} autoPlay />
  ) : (
    <video ref={ref} autoPlay muted playsInline />
  );
};

const PhoneIcon = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor">
    <path
      strokeWidth="1.700"
      strokeLinecap="round"
      strokeLinejoin="round"
      d="M5 4h4l2 5-2.500 1.500a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"
    />
  </svg>
);

export const CallControls = ({
  call,
  state,
  people,
}: {
  call: Call | null;
  state: CallState;
  people: Participant[];
}) => {
  const inCall = people.filter((person) => person.call).length;
  const [joining, setJoining] = useState(false);
  if (!state.joined) {
    return (
      <button
        type="button"
        className={clsx("call-join", inCall > 0 && "is-live")}
        disabled={!call || joining}
        title={inCall ? "Join the voice hangout" : "Start a voice hangout"}
        aria-label={inCall ? "Join the voice hangout" : "Start a voice hangout"}
        onClick={async () => {
          setJoining(true);
          await call!.join().catch(toastError);
          setJoining(false);
        }}
      >
        {PhoneIcon}
        {inCall > 0 && inCall}
      </button>
    );
  }
  return (
    <div className="call-controls">
      <IconButton
        label={state.muted ? "Unmute" : "Mute"}
        className={state.muted ? "is-off" : ""}
        onClick={() => call!.toggleMute()}
      >
        {state.muted ? microphoneMutedIcon : microphoneIcon}
      </IconButton>
      <IconButton
        label={state.sharing ? "Stop sharing your screen" : "Share your screen"}
        active={state.sharing}
        onClick={() =>
          call!
            .toggleScreen()
            .catch(
              (error) => error.name !== "NotAllowedError" && toastError(error),
            )
        }
      >
        {DeviceDesktopIcon}
      </IconButton>
      <IconButton
        label="Leave the hangout"
        className="is-hangup"
        onClick={() => call!.leave()}
      >
        {PhoneIcon}
      </IconButton>
    </div>
  );
};

export const CallMedia = ({
  state,
  people,
}: {
  state: CallState;
  people: Participant[];
}) => {
  const [large, setLarge] = useState(false);
  return (
    <>
      {state.audio.map(([id, stream]) => (
        <Media key={id} stream={stream} kind="audio" />
      ))}
      {state.screens.length > 0 && (
        <div className={clsx("panel screens", large && "is-large")}>
          {state.screens.map(([id, stream]) => (
            <figure key={id} onClick={() => setLarge(!large)}>
              <Media stream={stream} kind="video" />
              <figcaption>
                {people.find((person) => person.socketId === id)?.name}'s screen
              </figcaption>
            </figure>
          ))}
        </div>
      )}
    </>
  );
};

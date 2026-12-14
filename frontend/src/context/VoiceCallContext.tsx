import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  Room,
  RoomEvent,
  Track,
  ExternalE2EEKeyProvider,
  createLocalAudioTrack,
  isE2EESupported,
  type LocalAudioTrack,
} from "livekit-client";

import {
  generateVoiceCallKeyPair,
  deriveVoiceCallSharedSecret,
  computeVoiceCallSafetyCode,
  type VoiceCallKeyContext,
  type VoiceCallKeyPair,
} from "../utils/VoiceCallE2EE";

import api from "../utils/api";
import { useSocket } from "./SocketContext";

type CallStatus = "outgoing" | "incoming" | "connecting" | "active";
type ConnectionState = "connected" | "reconnecting";

interface VoiceCall {
  callId: string;
  chatId: string;
  remoteUserId: string;
  remoteName: string;
  direction: "outgoing" | "incoming";
  status: CallStatus;
}

interface LiveKitCredentials {
  token: string;
  serverUrl: string;
  roomName: string;
}

interface IncomingCallPayload {
  callId: string;
  chatId: string;
  callerId: string;
  callerName: string;
  callerPublicKey: JsonWebKey;
}

interface AcceptedCallPayload {
  callId: string;
  chatId: string;
  calleeId: string;
  status: "active";
  calleePublicKey: JsonWebKey;
}

interface AnsweredCallPayload {
  callId: string;
  chatId: string;
  status: "active";
}

interface TerminatedCallPayload {
  callId: string;
  chatId: string;
  status: "ended";
  endedBy: string;
  reason?: string;
}

interface PreparedCallResources {
  callId: string;
  keyPair: VoiceCallKeyPair;
  keyProvider: ExternalE2EEKeyProvider;
  worker: Worker;
  room: Room;
  // Set as soon as the room starts joining LiveKit (while still ringing).
  connectPromise: Promise<void> | null;
}

interface CallPreparation {
  callId: string;
  promise: Promise<void>;
}

interface VoiceCallContextValue {
  call: VoiceCall | null;
  isMuted: boolean;
  error: string | null;
  safetyCode: string | null;
  isEncryptionVerified: boolean;
  connectionState: ConnectionState;
  audioBlocked: boolean;
  startCall: (
    chatId: string,
    calleeId: string,
    calleeName: string
  ) => Promise<void>;
  acceptCall: () => Promise<void>;
  rejectCall: () => Promise<void>;
  cancelCall: () => Promise<void>;
  endCall: () => Promise<void>;
  toggleMute: () => Promise<void>;
  enableAudio: () => Promise<void>;
  clearCallError: () => void;
}

const VoiceCallContext = createContext<VoiceCallContextValue | null>(null);

// The server keeps an active call alive for 60 seconds per heartbeat.
const HEARTBEAT_INTERVAL_MS = 15_000;

// How long the other side may be missing before we end the call.
const REMOTE_LEAVE_GRACE_MS = 8_000;

// Gives the socket "ended" event time to arrive before a LiveKit
// disconnect is treated as an error.
const ROOM_DISCONNECT_GRACE_MS = 1_500;

// Unique per browser tab. The server turns it into a unique LiveKit identity
// so multiple tabs of one user never kick each other out of the room.
const createClientId = () => crypto.randomUUID();

const describeCallError = (err: any, fallback: string): string => {
  const name = err?.name;

  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access was denied. Allow microphone access in your browser settings and try again.";
  }

  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return "No microphone was found. Connect a microphone and try again.";
  }

  if (name === "NotReadableError") {
    return "Your microphone is being used by another application.";
  }

  return err?.response?.data?.message || err?.message || fallback;
};

export const VoiceCallProvider = ({ children }: { children: ReactNode }) => {
  const socket = useSocket();

  const [clientId] = useState(createClientId);

  const [call, setCall] = useState<VoiceCall | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [safetyCode, setSafetyCode] = useState<string | null>(null);
  const [isEncryptionVerified, setIsEncryptionVerified] = useState(false);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("connected");
  const [audioBlocked, setAudioBlocked] = useState(false);

  const callRef = useRef<VoiceCall | null>(null);
  const roomRef = useRef<Room | null>(null);

  const preparedCallRef = useRef<PreparedCallResources | null>(null);
  const preparationRef = useRef<CallPreparation | null>(null);

  const microphonePromiseRef = useRef<Promise<LocalAudioTrack> | null>(null);
  const microphoneTrackRef = useRef<LocalAudioTrack | null>(null);

  // Rooms are joined with autoSubscribe=false so no audio is received
  // before the call is accepted. This flips to true once it is.
  const subscriptionsEnabledRef = useRef(false);

  const remoteGoneTimerRef = useRef<number | null>(null);

  const activatingCallIdRef = useRef<string | null>(null);
  const operationRef = useRef(0);
  const startRequestRef = useRef(0);
  const pendingAcceptedRef = useRef<AcceptedCallPayload | null>(null);

  // Timing instrumentation (development only).
  const ringStartRef = useRef(0);
  const acceptStartRef = useRef<number | null>(null);

  const mark = useCallback((label: string) => {
    if (!import.meta.env.DEV) return;

    const now = performance.now();
    const sinceRing = Math.round(now - ringStartRef.current);
    const sinceAccept =
      acceptStartRef.current === null
        ? "-"
        : `${Math.round(now - acceptStartRef.current)}ms`;

    console.log(
      `[voice-timing] ${label} | since ring: ${sinceRing}ms | since accept: ${sinceAccept}`
    );
  }, []);

  const updateCall = useCallback((nextCall: VoiceCall | null) => {
    callRef.current = nextCall;
    setCall(nextCall);
  }, []);

  /**
   * Opens the microphone once per call. The track is only published
   * after the call is accepted.
   */
  const startMicrophone = useCallback((): Promise<LocalAudioTrack> => {
    if (microphonePromiseRef.current) {
      return microphonePromiseRef.current;
    }

    const promise: Promise<LocalAudioTrack> = createLocalAudioTrack({
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    }).then((track) => {
      // The call may have ended while the browser was opening the mic.
      if (microphonePromiseRef.current !== promise) {
        track.stop();
        throw new Error("Microphone request was cancelled.");
      }

      microphoneTrackRef.current = track;
      mark("microphone ready");
      return track;
    });

    // Errors are handled by whoever awaits the promise.
    promise.catch(() => { });

    microphonePromiseRef.current = promise;
    return promise;
  }, [mark]);

  const disconnectRoom = useCallback(() => {
    const prepared = preparedCallRef.current;
    const room = roomRef.current;
    const microphoneTrack = microphoneTrackRef.current;

    preparedCallRef.current = null;
    preparationRef.current = null;
    roomRef.current = null;
    microphoneTrackRef.current = null;
    microphonePromiseRef.current = null;
    subscriptionsEnabledRef.current = false;
    activatingCallIdRef.current = null;

    if (remoteGoneTimerRef.current !== null) {
      window.clearTimeout(remoteGoneTimerRef.current);
      remoteGoneTimerRef.current = null;
    }

    microphoneTrack?.stop();

    const worker = prepared?.worker;

    if (room) {
      // Let LiveKit finish disconnecting before terminating its worker.
      void Promise.resolve(room.disconnect())
        .catch((err) => {
          console.error("LiveKit disconnect error:", err);
        })
        .finally(() => {
          worker?.terminate();
        });
    } else {
      worker?.terminate();
    }

    setIsMuted(false);
    setSafetyCode(null);
    setIsEncryptionVerified(false);
    setConnectionState("connected");
    setAudioBlocked(false);
  }, []);

  const resetCall = useCallback(() => {
    // Invalidate any preparation, connection, or activation in progress.
    operationRef.current += 1;
    activatingCallIdRef.current = null;
    pendingAcceptedRef.current = null;

    disconnectRoom();
    updateCall(null);
    setError(null);
  }, [disconnectRoom, updateCall]);

  /**
   * Ends the call because of something LiveKit reported (lost connection,
   * remote left, encryption problem) and tells the server.
   */
  const terminateFromRoomEvent = useCallback(
    (callId: string, message: string) => {
      const current = callRef.current;

      if (!current || current.callId !== callId) return;

      resetCall();
      setError(message);

      void api.post("/api/voice-calls/end", { callId }).catch(() => { });
    },
    [resetCall]
  );

  /**
   * Creates the Room, E2EE key provider and worker.
   * Runs while the call is ringing.
   */
  const prepareRoom = useCallback(
    (callId: string, keyPair: VoiceCallKeyPair): PreparedCallResources => {
      const existing = preparedCallRef.current;

      if (existing?.callId === callId) {
        return existing;
      }

      const keyProvider = new ExternalE2EEKeyProvider();

      const worker = new Worker(
        new URL("livekit-client/e2ee-worker", import.meta.url),
        { type: "module" }
      );

      // adaptiveStream / dynacast are video features; audio calls don't need them.
      const room = new Room({
        encryption: {
          keyProvider,
          worker,
        },
      });

      // autoSubscribe is off before acceptance; once the call is accepted,
      // subscribe to any audio that gets published.
      room.on(RoomEvent.TrackPublished, (publication) => {
        if (
          subscriptionsEnabledRef.current &&
          publication.kind === Track.Kind.Audio
        ) {
          publication.setSubscribed(true);
        }
      });

      room.on(RoomEvent.TrackSubscribed, (track, publication, participant) => {
        if (track.kind !== Track.Kind.Audio) return;

        const current = callRef.current;

        // Only play audio from the other person in this call.
        if (
          !current ||
          !participant.identity.startsWith(`${current.remoteUserId}:`)
        ) {
          return;
        }

        // Fail closed: never play remote audio that isn't encrypted.
        if (!publication.isEncrypted) {
          terminateFromRoomEvent(
            current.callId,
            "Call ended: the other side is not using encryption."
          );
          return;
        }

        const audioElement = track.attach();

        audioElement.autoplay = true;
        audioElement.style.display = "none";

        document.body.appendChild(audioElement);

        setIsEncryptionVerified(true);
      });

      room.on(RoomEvent.TrackUnsubscribed, (track) => {
        track.detach().forEach((element) => element.remove());
      });

      // The call must end when the other person leaves for good.
      room.on(RoomEvent.ParticipantDisconnected, (participant) => {
        const current = callRef.current;

        if (!current || current.status !== "active") return;

        if (!participant.identity.startsWith(`${current.remoteUserId}:`)) {
          return;
        }

        if (remoteGoneTimerRef.current !== null) {
          window.clearTimeout(remoteGoneTimerRef.current);
        }

        // Allow a short grace period for network blips and rejoins.
        remoteGoneTimerRef.current = window.setTimeout(() => {
          remoteGoneTimerRef.current = null;

          if (preparedCallRef.current?.room !== room) return;

          const latest = callRef.current;

          if (!latest || latest.callId !== current.callId) return;

          const remoteStillPresent = Array.from(
            room.remoteParticipants.values()
          ).some((p) => p.identity.startsWith(`${latest.remoteUserId}:`));

          if (!remoteStillPresent) {
            terminateFromRoomEvent(
              latest.callId,
              "The other participant disconnected."
            );
          }
        }, REMOTE_LEAVE_GRACE_MS);
      });

      room.on(RoomEvent.Reconnecting, () => {
        if (preparedCallRef.current?.room === room) {
          setConnectionState("reconnecting");
        }
      });

      room.on(RoomEvent.Reconnected, () => {
        if (preparedCallRef.current?.room === room) {
          setConnectionState("connected");
        }
      });

      room.on(RoomEvent.Disconnected, () => {
        // Ignore disconnects we caused ourselves (disconnectRoom clears the ref first).
        if (preparedCallRef.current?.room !== room) return;

        window.setTimeout(() => {
          if (preparedCallRef.current?.room !== room) return;

          const current = callRef.current;

          if (
            current &&
            (current.status === "connecting" || current.status === "active")
          ) {
            terminateFromRoomEvent(
              current.callId,
              "The call connection was lost."
            );
          }
        }, ROOM_DISCONNECT_GRACE_MS);
      });

      // Fail closed on any encryption failure.
      room.on(RoomEvent.EncryptionError, (err: Error) => {
        console.error("Voice call encryption error:", err);

        if (preparedCallRef.current?.room !== room) return;

        const current = callRef.current;

        if (current) {
          terminateFromRoomEvent(
            current.callId,
            "Call ended because of an encryption error."
          );
        }
      });

      room.on(RoomEvent.AudioPlaybackStatusChanged, () => {
        if (preparedCallRef.current?.room === room) {
          setAudioBlocked(!room.canPlaybackAudio);
        }
      });

      const prepared: PreparedCallResources = {
        callId,
        keyPair,
        keyProvider,
        worker,
        room,
        connectPromise: null,
      };

      preparedCallRef.current = prepared;
      roomRef.current = room;

      return prepared;
    },
    [terminateFromRoomEvent]
  );

  /**
   * The outgoing call starts with a temporary client-side ID.
   * Once /start returns the real ID, re-key the prepared resources.
   */
  const rekeyPreparedCall = useCallback(
    (oldCallId: string, newCallId: string) => {
      const prepared = preparedCallRef.current;

      if (prepared?.callId === oldCallId) {
        prepared.callId = newCallId;
      }

      const preparation = preparationRef.current;

      if (preparation?.callId === oldCallId) {
        preparation.callId = newCallId;
      }
    },
    []
  );

  /**
   * Joins the LiveKit room without subscribing to anything and without
   * publishing. Called while the phone is still ringing.
   */
  const connectRoom = useCallback(
    (
      prepared: PreparedCallResources,
      credentials: LiveKitCredentials
    ): Promise<void> => {
      if (prepared.connectPromise) {
        return prepared.connectPromise;
      }

      if (
        !credentials?.token ||
        !credentials?.serverUrl ||
        !credentials?.roomName
      ) {
        throw new Error("The server returned incomplete LiveKit credentials.");
      }

      const promise = prepared.room
        .connect(credentials.serverUrl, credentials.token, {
          autoSubscribe: false,
        })
        .then(() => {
          mark("LiveKit connected (pre-connect)");
        });

      // Avoid unhandled rejections; whoever awaits the promise sees the error.
      promise.catch((err) => {
        if (preparedCallRef.current === prepared) {
          console.error("LiveKit connection failed:", err);
        }
      });

      prepared.connectPromise = promise;

      return promise;
    },
    [mark]
  );

  const enableSubscriptions = useCallback((room: Room) => {
    subscriptionsEnabledRef.current = true;

    room.remoteParticipants.forEach((participant) => {
      participant.trackPublications.forEach((publication) => {
        if (publication.kind === Track.Kind.Audio) {
          publication.setSubscribed(true);
        }
      });
    });
  }, []);

  /**
   * Called when the connection fails after the server already accepted
   * the call: tear everything down and release the server-side call.
   */
  const failConnection = useCallback(
    async (
      callId: string,
      operationId: number,
      err: any,
      fallbackMessage: string
    ) => {
      if (operationRef.current !== operationId) return;

      console.error("Voice call connection error:", err);

      disconnectRoom();
      updateCall(null);

      setError(describeCallError(err, fallbackMessage));

      try {
        await api.post("/api/voice-calls/end", { callId });
      } catch (terminationError) {
        console.error(
          "Failed to terminate call after connection error:",
          terminationError
        );
      }
    },
    [disconnectRoom, updateCall]
  );

  /**
   * Caller side: runs when the callee accepts. The room is already
   * connected, so only the key, E2EE and the microphone remain.
   */
  const activateOutgoingCall = useCallback(
    async (payload: AcceptedCallPayload) => {
      const callId = payload.callId;

      if (activatingCallIdRef.current === callId) return;

      activatingCallIdRef.current = callId;

      const operationId = ++operationRef.current;

      acceptStartRef.current = performance.now();
      mark("caller: accepted event received");

      try {
        const currentCall = callRef.current;

        if (!currentCall || currentCall.callId !== callId) {
          throw new Error("The voice call is no longer active.");
        }

        const prepared = preparedCallRef.current;

        if (
          !prepared ||
          prepared.callId !== callId ||
          !prepared.connectPromise
        ) {
          throw new Error("Voice call resources were not prepared successfully.");
        }

        updateCall({
          ...currentCall,
          remoteUserId: payload.calleeId,
          status: "connecting",
        });

        const microphonePromise = startMicrophone();

        const keyContext: VoiceCallKeyContext = {
          callId,
          callerPublicKey: prepared.keyPair.publicKey,
          calleePublicKey: payload.calleePublicKey,
        };

        const keyReady = (async () => {
          const secret = await deriveVoiceCallSharedSecret(
            prepared.keyPair.privateKey,
            payload.calleePublicKey,
            keyContext
          );

          try {
            await prepared.keyProvider.setKey(secret);
          } finally {
            new Uint8Array(secret).fill(0);
          }

          const code = await computeVoiceCallSafetyCode(keyContext);

          if (operationRef.current === operationId) {
            setSafetyCode(code);
          }
        })();

        const [, , microphoneTrack] = await Promise.all([
          keyReady,
          prepared.connectPromise,
          microphonePromise,
        ]);

        mark("caller: key + connection + microphone ready");

        if (operationRef.current !== operationId) return;

        // The key is installed; now enable E2EE for what we publish.
        await prepared.room.setE2EEEnabled(true);

        if (operationRef.current !== operationId) return;

        enableSubscriptions(prepared.room);

        await prepared.room.localParticipant.publishTrack(microphoneTrack);

        mark("caller: microphone published");

        if (operationRef.current !== operationId) return;

        void prepared.room.startAudio().catch(() => { });

        updateCall(
          callRef.current ? { ...callRef.current, status: "active" } : null
        );

        setIsMuted(false);
        setError(null);
      } catch (err) {
        await failConnection(
          callId,
          operationId,
          err,
          "Unable to connect to the voice call."
        );
      }
    },
    [enableSubscriptions, failConnection, mark, startMicrophone, updateCall]
  );

  /**
   * Callee side, runs as soon as the incoming-call event arrives:
   * generate keys, derive the secret, request credentials, and join
   * LiveKit, all while the phone is ringing.
   */
  const prepareIncomingCall = useCallback(
    (payload: IncomingCallPayload) => {
      ringStartRef.current = performance.now();
      acceptStartRef.current = null;

      mark("callee: incoming call received");

      const credentialsPromise: Promise<LiveKitCredentials> = api
        .post("/api/voice-calls/token", {
          callId: payload.callId,
          clientId,
        })
        .then((response) => {
          mark("callee: LiveKit credentials received");
          return response.data?.liveKit;
        });

      const keysPromise = (async (): Promise<PreparedCallResources | null> => {
        const keyPair = await generateVoiceCallKeyPair();

        if (callRef.current?.callId !== payload.callId) return null;

        const keyContext: VoiceCallKeyContext = {
          callId: payload.callId,
          callerPublicKey: payload.callerPublicKey,
          calleePublicKey: keyPair.publicKey,
        };

        const secret = await deriveVoiceCallSharedSecret(
          keyPair.privateKey,
          payload.callerPublicKey,
          keyContext
        );

        if (callRef.current?.callId !== payload.callId) {
          new Uint8Array(secret).fill(0);
          return null;
        }

        const prepared = prepareRoom(payload.callId, keyPair);

        try {
          await prepared.keyProvider.setKey(secret);
        } finally {
          new Uint8Array(secret).fill(0);
        }

        if (callRef.current?.callId !== payload.callId) return null;

        await prepared.room.setE2EEEnabled(true);

        const code = await computeVoiceCallSafetyCode(keyContext);

        if (callRef.current?.callId === payload.callId) {
          setSafetyCode(code);
        }

        mark("callee: keys + E2EE ready");

        return prepared;
      })();

      const preparationPromise = (async () => {
        const [credentials, prepared] = await Promise.all([
          credentialsPromise,
          keysPromise,
        ]);

        if (!prepared || callRef.current?.callId !== payload.callId) return;

        // Join LiveKit now, while the phone is still ringing.
        connectRoom(prepared, credentials);

        mark("callee: pre-connect started");
      })();

      preparationRef.current = {
        callId: payload.callId,
        promise: preparationPromise,
      };

      void preparationPromise.catch((err) => {
        if (callRef.current?.callId !== payload.callId) return;

        console.error("Incoming call preparation failed:", err);

        setError(
          err?.response?.data?.message ||
          err?.message ||
          "Unable to prepare the voice call."
        );
      });
    },
    [clientId, connectRoom, mark, prepareRoom]
  );

  const startCall = useCallback(
    async (chatId: string, calleeId: string, calleeName: string) => {
      if (callRef.current) {
        throw new Error("You are already handling a voice call.");
      }

      if (!isE2EESupported()) {
        throw new Error(
          "Your browser doesn't support encrypted voice calls. Please use an up-to-date Chrome, Edge, Firefox or Safari."
        );
      }

      const requestId = ++startRequestRef.current;
      const temporaryCallId = `pending-${requestId}`;

      pendingAcceptedRef.current = null;
      acceptStartRef.current = null;
      ringStartRef.current = performance.now();
      setError(null);

      updateCall({
        callId: temporaryCallId,
        chatId,
        remoteUserId: calleeId,
        remoteName: calleeName,
        direction: "outgoing",
        status: "outgoing",
      });

      // Open the microphone now so it is ready by the time the callee
      // answers. Nothing is published until the call is accepted.
      // If the microphone is unavailable, stop right away instead of
      // letting the callee accept a call that cannot work.
      startMicrophone().catch((micError) => {
        const current = callRef.current;

        if (startRequestRef.current !== requestId || !current) return;

        // Invalidates the in-flight /start handling, which then cancels
        // the server-side call itself if it already exists.
        startRequestRef.current += 1;

        resetCall();

        if (!current.callId.startsWith("pending-")) {
          void api
            .post("/api/voice-calls/cancel", { callId: current.callId })
            .catch(() => { });
        }

        setError(
          describeCallError(micError, "Unable to access the microphone.")
        );
      });

      try {
        const keyPair = await generateVoiceCallKeyPair();

        if (startRequestRef.current !== requestId) return;

        prepareRoom(temporaryCallId, keyPair);

        const response = await api.post("/api/voice-calls/start", {
          chatId,
          clientId,
          callerPublicKey: keyPair.publicKey,
        });

        mark("caller: /start returned");

        const startedCall = response.data?.call;
        const liveKit = response.data?.liveKit as LiveKitCredentials | undefined;

        if (!startedCall?.callId) {
          throw new Error("The server did not return a valid call ID.");
        }

        // The user cancelled while /start was processing.
        if (startRequestRef.current !== requestId) {
          try {
            await api.post("/api/voice-calls/cancel", {
              callId: startedCall.callId,
            });
          } catch (cancelError) {
            console.error(
              "Unable to cancel pending call. Attempting to end it:",
              cancelError
            );

            try {
              await api.post("/api/voice-calls/end", {
                callId: startedCall.callId,
              });
            } catch (endError) {
              console.error("Unable to terminate pending call:", endError);
            }
          }

          return;
        }

        if (!liveKit?.token || !liveKit.serverUrl || !liveKit.roomName) {
          // Release the server-side reservation before failing.
          void api
            .post("/api/voice-calls/cancel", { callId: startedCall.callId })
            .catch(() => { });

          throw new Error("The server returned incomplete LiveKit credentials.");
        }

        rekeyPreparedCall(temporaryCallId, startedCall.callId);

        // Join LiveKit while the callee's phone is ringing.
        const prepared = preparedCallRef.current;

        if (prepared) {
          connectRoom(prepared, liveKit);
        }

        const acceptedEvent = pendingAcceptedRef.current as AcceptedCallPayload | null;
        pendingAcceptedRef.current = null;

        const wasAlreadyAccepted =
          acceptedEvent?.callId === startedCall.callId;

        updateCall({
          callId: startedCall.callId,
          chatId: startedCall.chatId || chatId,
          remoteUserId: calleeId,
          remoteName: calleeName,
          direction: "outgoing",
          status: wasAlreadyAccepted ? "connecting" : "outgoing",
        });

        if (wasAlreadyAccepted && acceptedEvent) {
          void activateOutgoingCall(acceptedEvent);
        }
      } catch (err: any) {
        if (startRequestRef.current !== requestId) return;

        resetCall();

        const message = describeCallError(err, "Unable to start the voice call.");

        setError(message);
        throw new Error(message);
      }
    },
    [
      activateOutgoingCall,
      clientId,
      connectRoom,
      mark,
      prepareRoom,
      rekeyPreparedCall,
      resetCall,
      startMicrophone,
      updateCall,
    ]
  );

  const acceptCall = useCallback(async () => {
    const currentCall = callRef.current;

    if (
      !currentCall ||
      currentCall.direction !== "incoming" ||
      currentCall.status !== "incoming"
    ) {
      return;
    }

    acceptStartRef.current = performance.now();
    mark("callee: accept clicked");

    setError(null);

    updateCall({
      ...currentCall,
      status: "connecting",
    });

    const operationId = ++operationRef.current;

    // Start opening the microphone immediately (inside the click gesture).
    const microphonePromise = startMicrophone();

    // True once the server confirmed the accept. After that, any failure
    // must end the call instead of returning to the ringing screen.
    let accepted = false;

    try {
      const preparation = preparationRef.current;

      if (!preparation || preparation.callId !== currentCall.callId) {
        throw new Error("The voice call is not ready yet. Please try again.");
      }

      await preparation.promise;

      const prepared = preparedCallRef.current;

      if (
        !prepared ||
        prepared.callId !== currentCall.callId ||
        !prepared.connectPromise
      ) {
        throw new Error("Voice call resources were not prepared successfully.");
      }

      if (operationRef.current !== operationId) return;

      // The server accept, the (usually already finished) LiveKit
      // connection, and the microphone all run concurrently.
      const [acceptResult, connectResult, microphoneResult] =
        await Promise.allSettled([
          api.post("/api/voice-calls/accept", {
            callId: currentCall.callId,
            calleePublicKey: prepared.keyPair.publicKey,
          }),
          prepared.connectPromise,
          microphonePromise,
        ]);

      mark("callee: accept + connection + microphone settled");

      if (operationRef.current !== operationId) return;

      if (acceptResult.status === "rejected") {
        throw acceptResult.reason;
      }

      accepted = true;

      if (connectResult.status === "rejected") {
        throw connectResult.reason;
      }

      if (microphoneResult.status === "rejected") {
        throw microphoneResult.reason;
      }

      // The key was installed while ringing; just start receiving and sending.
      enableSubscriptions(prepared.room);

      await prepared.room.localParticipant.publishTrack(microphoneResult.value);

      mark("callee: microphone published");

      if (operationRef.current !== operationId) return;

      void prepared.room.startAudio().catch(() => { });

      updateCall(
        callRef.current ? { ...callRef.current, status: "active" } : null
      );

      setIsMuted(false);
      setError(null);
    } catch (err: any) {
      if (operationRef.current !== operationId) return;

      if (accepted) {
        await failConnection(
          currentCall.callId,
          operationId,
          err,
          "Unable to connect to the voice call."
        );

        return;
      }

      // The server did not accept: return to the ringing screen.
      microphoneTrackRef.current?.stop();
      microphoneTrackRef.current = null;
      microphonePromiseRef.current = null;

      const message = describeCallError(err, "Unable to accept the voice call.");

      if (callRef.current?.callId === currentCall.callId) {
        updateCall({
          ...currentCall,
          status: "incoming",
        });
      }

      setError(message);
      throw new Error(message);
    }
  }, [enableSubscriptions, failConnection, mark, startMicrophone, updateCall]);

  const rejectCall = useCallback(async () => {
    const currentCall = callRef.current;

    if (
      !currentCall ||
      currentCall.direction !== "incoming" ||
      currentCall.status !== "incoming"
    ) {
      return;
    }

    resetCall();

    try {
      await api.post("/api/voice-calls/reject", {
        callId: currentCall.callId,
      });
    } catch (err: any) {
      const message =
        err?.response?.data?.message || "Unable to reject the voice call.";

      setError(message);
      throw new Error(message);
    }
  }, [resetCall]);

  const cancelCall = useCallback(async () => {
    const currentCall = callRef.current;

    if (!currentCall || currentCall.direction !== "outgoing") {
      return;
    }

    if (currentCall.callId.startsWith("pending-")) {
      startRequestRef.current += 1;
      resetCall();
      return;
    }

    resetCall();

    try {
      await api.post("/api/voice-calls/cancel", {
        callId: currentCall.callId,
      });
    } catch (err: any) {
      const message =
        err?.response?.data?.message || "Unable to cancel the voice call.";

      setError(message);
      throw new Error(message);
    }
  }, [resetCall]);

  const endCall = useCallback(async () => {
    const currentCall = callRef.current;

    if (!currentCall) return;

    resetCall();

    try {
      await api.post("/api/voice-calls/end", {
        callId: currentCall.callId,
      });
    } catch (err: any) {
      const message =
        err?.response?.data?.message || "Unable to end the voice call.";

      setError(message);
      throw new Error(message);
    }
  }, [resetCall]);

  const toggleMute = useCallback(async () => {
    const room = roomRef.current;

    if (!room || callRef.current?.status !== "active") return;

    try {
      const nextMutedState = !isMuted;

      await room.localParticipant.setMicrophoneEnabled(!nextMutedState);

      setIsMuted(nextMutedState);
    } catch (err) {
      console.error("Unable to toggle microphone:", err);
      setError("Unable to change microphone state.");
    }
  }, [isMuted]);

  // Safari/iOS can block audio playback until the user taps something.
  const enableAudio = useCallback(async () => {
    const room = roomRef.current;

    if (!room) return;

    try {
      await room.startAudio();
      setAudioBlocked(!room.canPlaybackAudio);
    } catch (err) {
      console.error("Unable to start audio playback:", err);
    }
  }, []);

  const clearCallError = useCallback(() => {
    setError(null);
  }, []);

  // Keep the call alive on the server while we are connected to it.
  // If this tab dies, heartbeats stop and the server frees both users
  // within about a minute.
  useEffect(() => {
    const callId = call?.callId;
    const status = call?.status;

    if (!callId || callId.startsWith("pending-")) return;
    if (status !== "connecting" && status !== "active") return;

    let cancelled = false;

    const sendHeartbeat = async () => {
      try {
        await api.post("/api/voice-calls/heartbeat", { callId });
      } catch (err: any) {
        if (cancelled) return;

        // The call no longer exists on the server.
        if (err?.response?.status === 404) {
          terminateFromRoomEvent(callId, "The call has ended.");
        }

        // Network errors are tolerated: the server allows several missed beats.
      }
    };

    void sendHeartbeat();

    const interval = window.setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [call?.callId, call?.status, terminateFromRoomEvent]);

  // Best effort: end the call when the tab is closed or navigated away.
  // If this request is lost, the heartbeat expiry still frees the call.
  useEffect(() => {
    const handlePageHide = () => {
      const current = callRef.current;

      if (!current || current.callId.startsWith("pending-")) return;

      try {
        const baseURL =
          ((api as any).defaults?.baseURL as string | undefined) ?? "";

        void fetch(`${baseURL}/api/voice-calls/end`, {
          method: "POST",
          credentials: "include",
          keepalive: true,
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ callId: current.callId }),
        }).catch(() => { });
      } catch {
        // Ignore: best effort only.
      }
    };

    window.addEventListener("pagehide", handlePageHide);

    return () => {
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, []);

  // Listen to call events on the existing authenticated Socket.IO connection.
  useEffect(() => {
    if (!socket) return;

    const handleIncomingCall = (payload: IncomingCallPayload) => {
      if (callRef.current) return;

      // This tab can't do encrypted calls: don't ring here. Other tabs
      // (or devices) of the same user may still be able to answer.
      if (!isE2EESupported()) {
        setError(
          "A voice call arrived, but this browser doesn't support encrypted calls."
        );
        return;
      }

      updateCall({
        callId: payload.callId,
        chatId: payload.chatId,
        remoteUserId: payload.callerId,
        remoteName: payload.callerName || "Unknown caller",
        direction: "incoming",
        status: "incoming",
      });

      setError(null);

      prepareIncomingCall(payload);
    };

    const handleCallAccepted = (payload: AcceptedCallPayload) => {
      const currentCall = callRef.current;

      if (!currentCall || currentCall.direction !== "outgoing") {
        return;
      }

      // The callee accepted before the /start response returned.
      if (
        currentCall.callId.startsWith("pending-") &&
        currentCall.chatId === payload.chatId
      ) {
        pendingAcceptedRef.current = payload;
        return;
      }

      if (currentCall.callId !== payload.callId) return;

      void activateOutgoingCall(payload);
    };

    // Another tab of this user answered: stop ringing here.
    // The tab that answered is already "connecting", so it ignores this.
    const handleCallAnswered = (payload: AnsweredCallPayload) => {
      const currentCall = callRef.current;

      if (
        currentCall?.callId === payload.callId &&
        currentCall.direction === "incoming" &&
        currentCall.status === "incoming"
      ) {
        resetCall();
      }
    };

    const handleCallTerminated = (payload: TerminatedCallPayload) => {
      if (callRef.current?.callId !== payload.callId) return;

      resetCall();
    };

    // Nobody answered within the ring timeout.
    const handleCallMissed = (payload: TerminatedCallPayload) => {
      const current = callRef.current;

      if (current?.callId !== payload.callId) return;

      const wasCaller = current.direction === "outgoing";

      resetCall();

      if (wasCaller) {
        setError("No answer.");
      }
    };

    socket.on("voice:call:incoming", handleIncomingCall);
    socket.on("voice:call:accepted", handleCallAccepted);
    socket.on("voice:call:answered", handleCallAnswered);

    socket.on("voice:call:cancelled", handleCallTerminated);
    socket.on("voice:call:rejected", handleCallTerminated);
    socket.on("voice:call:ended", handleCallTerminated);
    socket.on("voice:call:missed", handleCallMissed);

    return () => {
      socket.off("voice:call:incoming", handleIncomingCall);
      socket.off("voice:call:accepted", handleCallAccepted);
      socket.off("voice:call:answered", handleCallAnswered);

      socket.off("voice:call:cancelled", handleCallTerminated);
      socket.off("voice:call:rejected", handleCallTerminated);
      socket.off("voice:call:ended", handleCallTerminated);
      socket.off("voice:call:missed", handleCallMissed);
    };
  }, [
    socket,
    activateOutgoingCall,
    prepareIncomingCall,
    resetCall,
    updateCall,
  ]);

  return (
    <VoiceCallContext.Provider
      value={{
        call,
        isMuted,
        error,
        safetyCode,
        isEncryptionVerified,
        connectionState,
        audioBlocked,
        startCall,
        acceptCall,
        rejectCall,
        cancelCall,
        endCall,
        toggleMute,
        enableAudio,
        clearCallError,
      }}
    >
      {children}
    </VoiceCallContext.Provider>
  );
};

export const useVoiceCall = () => {
  const context = useContext(VoiceCallContext);

  if (!context) {
    throw new Error("useVoiceCall must be used inside VoiceCallProvider.");
  }

  return context;
};
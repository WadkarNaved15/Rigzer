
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
} from "livekit-client";

import {
  generateVoiceCallKeyPair,
  deriveVoiceCallSharedSecret,
  type VoiceCallKeyPair,
} from "../utils/VoiceCallE2EE";

import api from "../utils/api";
import { useSocket } from "./SocketContext";

type CallStatus =
  | "outgoing"
  | "incoming"
  | "connecting"
  | "active";

interface VoiceCall {
  callId: string;
  chatId: string;
  remoteUserId: string;
  remoteName: string;
  direction: "outgoing" | "incoming";
  status: CallStatus;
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
  liveKitToken: string;
  serverUrl: string;
  roomName: string;
}

interface TerminatedCallPayload {
  callId: string;
  chatId: string;
  status: "ended";
  endedBy: string;
}

interface PreparedCallResources {
  callId: string;
  keyPair: VoiceCallKeyPair;
  keyProvider: ExternalE2EEKeyProvider;
  worker: Worker;
  room: Room;
}

interface CallPreparation {
  callId: string;
  promise: Promise<void>;
}

interface VoiceCallContextValue {
  call: VoiceCall | null;
  isMuted: boolean;
  error: string | null;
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
  clearCallError: () => void;
}

const VoiceCallContext =
  createContext<VoiceCallContextValue | null>(null);

export const VoiceCallProvider = ({
  children,
}: {
  children: ReactNode;
}) => {
  const socket = useSocket();

  const [call, setCall] = useState<VoiceCall | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const callRef = useRef<VoiceCall | null>(null);
  const roomRef = useRef<Room | null>(null);

  const e2eeKeyProviderRef =
    useRef<ExternalE2EEKeyProvider | null>(null);

  const e2eeWorkerRef =
    useRef<Worker | null>(null);

  const preparedCallRef =
    useRef<PreparedCallResources | null>(null);

  const preparationRef =
    useRef<CallPreparation | null>(null);

  const microphoneStreamRef =
    useRef<MediaStream | null>(null);

  const connectingCallIdRef =
    useRef<string | null>(null);

  const operationRef = useRef(0);
  const startRequestRef = useRef(0);

  const pendingAcceptedRef =
    useRef<AcceptedCallPayload | null>(null);

  const sharedSecretRef = useRef<{
    callId: string;
    secret: ArrayBuffer;
  } | null>(null);

  const updateCall = useCallback(
    (nextCall: VoiceCall | null) => {
      callRef.current = nextCall;
      setCall(nextCall);
    },
    []
  );

  /**
   * Creates the LiveKit Room, E2EE key provider, and worker
   * before the call is accepted.
   *
   * The caller can prepare these while ringing, then install
   * the shared ECDH secret when the callee accepts.
   */
  const prepareRoom = useCallback(
    (
      callId: string,
      keyPair: VoiceCallKeyPair
    ): PreparedCallResources => {
      const existing = preparedCallRef.current;

      if (existing?.callId === callId) {
        return existing;
      }

      const keyProvider = new ExternalE2EEKeyProvider();

      const worker = new Worker(
        new URL("livekit-client/e2ee-worker", import.meta.url),
        { type: "module" }
      );

      const room = new Room({
        adaptiveStream: true,
        dynacast: true,
        encryption: {
          keyProvider,
          worker,
        },
      });

      room.on(
        RoomEvent.TrackSubscribed,
        (track) => {
          if (track.kind !== Track.Kind.Audio) return;

          const audioElement = track.attach();

          audioElement.autoplay = true;
          audioElement.style.display = "none";

          document.body.appendChild(audioElement);
        }
      );

      room.on(
        RoomEvent.TrackUnsubscribed,
        (track) => {
          track.detach().forEach((element) => element.remove());
        }
      );

      const prepared: PreparedCallResources = {
        callId,
        keyPair,
        keyProvider,
        worker,
        room,
      };

      preparedCallRef.current = prepared;
      roomRef.current = room;
      e2eeKeyProviderRef.current = keyProvider;
      e2eeWorkerRef.current = worker;

      return prepared;
    },
    []
  );

  /**
   * The outgoing call initially uses a temporary client-side ID.
   * Once /start returns the real call ID, update the prepared
   * resources without recreating the worker or room.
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

      if (sharedSecretRef.current?.callId === oldCallId) {
        sharedSecretRef.current.callId = newCallId;
      }
    },
    []
  );

  const disconnectRoom = useCallback(() => {
    const room = roomRef.current;
    const worker = e2eeWorkerRef.current;
    const microphoneStream = microphoneStreamRef.current;

    roomRef.current = null;
    e2eeWorkerRef.current = null;
    e2eeKeyProviderRef.current = null;
    preparedCallRef.current = null;
    preparationRef.current = null;
    microphoneStreamRef.current = null;

    // Stop any microphone tracks acquired for this call.
    microphoneStream?.getTracks().forEach((track) => {
      track.stop();
    });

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
  }, []);

  const resetCall = useCallback(() => {
    // Invalidate any preparation, token, or connection still running.
    operationRef.current += 1;
    connectingCallIdRef.current = null;

    // Clear call-specific ECDH state.
    if (sharedSecretRef.current) {
      new Uint8Array(sharedSecretRef.current.secret).fill(0);
      sharedSecretRef.current = null;
    }

    pendingAcceptedRef.current = null;

    disconnectRoom();
    updateCall(null);
    setError(null);
  }, [disconnectRoom, updateCall]);

  /**
   * Completes the E2EE setup and joins LiveKit using credentials
   * supplied by /accept or voice:call:accepted.
   *
   * Microphone acquisition and room.connect run concurrently.
   */
  const connectToCall = useCallback(
    async (
      callId: string,
      credentials: {
        token: string;
        serverUrl: string;
        roomName: string;
      },
      remotePublicKey?: JsonWebKey,
      microphonePromise?: Promise<MediaStream>
    ) => {
      if (connectingCallIdRef.current === callId) return;

      connectingCallIdRef.current = callId;

      const operationId = ++operationRef.current;

      let microphoneStream: MediaStream | null = null;

      try {
        const currentCall = callRef.current;

        if (!currentCall || currentCall.callId !== callId) {
          throw new Error("The voice call is no longer active.");
        }

        if (
          !credentials.token ||
          !credentials.serverUrl ||
          !credentials.roomName
        ) {
          throw new Error(
            "The server returned incomplete LiveKit credentials."
          );
        }

        const prepared = preparedCallRef.current;

        if (!prepared || prepared.callId !== callId) {
          throw new Error(
            "Voice call resources were not prepared successfully."
          );
        }

        updateCall({
          ...currentCall,
          status: "connecting",
        });

        // The caller receives the callee's public key on acceptance.
        // The callee already derived the secret from the incoming event.
        let sharedSecret = sharedSecretRef.current?.callId === callId
          ? sharedSecretRef.current.secret
          : null;

        if (remotePublicKey) {
          sharedSecret = await deriveVoiceCallSharedSecret(
            prepared.keyPair.privateKey,
            remotePublicKey
          );

          if (operationRef.current !== operationId) {
            new Uint8Array(sharedSecret).fill(0);
            return;
          }

          sharedSecretRef.current = {
            callId,
            secret: sharedSecret,
          };
        }

        if (!sharedSecret) {
          throw new Error(
            "The voice call encryption key is not available."
          );
        }

        // Install the shared secret and enable E2EE before connecting.
        await prepared.keyProvider.setKey(sharedSecret);

        if (operationRef.current !== operationId) return;

        await prepared.room.setE2EEEnabled(true);

        if (operationRef.current !== operationId) return;

        // Start microphone capture and LiveKit connection together.
        const mediaPromise =
          microphonePromise ||
          navigator.mediaDevices.getUserMedia({
            audio: true,
          });

        const [connectionResult, microphoneResult] =
          await Promise.allSettled([
            prepared.room.connect(
              credentials.serverUrl,
              credentials.token
            ),
            mediaPromise,
          ]);

        if (connectionResult.status === "rejected") {
          throw connectionResult.reason;
        }

        if (microphoneResult.status === "rejected") {
          throw microphoneResult.reason;
        }

        const acquiredMicrophoneStream = microphoneResult.value;

        if (operationRef.current !== operationId) {
          acquiredMicrophoneStream.getTracks().forEach((track) => {
            track.stop();
          });

          void prepared.room.disconnect();
          return;
        }

        microphoneStream = acquiredMicrophoneStream;
        microphoneStreamRef.current = acquiredMicrophoneStream;

        const audioTrack = acquiredMicrophoneStream.getAudioTracks()[0];

        if (!audioTrack) {
          throw new Error("No microphone audio track was found.");
        }

        // Publish the microphone track after the room has connected.
        await prepared.room.localParticipant.publishTrack(audioTrack);

        if (operationRef.current !== operationId) {
          acquiredMicrophoneStream.getTracks().forEach((track) => {
            track.stop();
          });

          void prepared.room.disconnect();
          return;
        }

        updateCall({
          ...currentCall,
          status: "active",
        });

        setIsMuted(false);
        setError(null);
      } catch (err: any) {
        microphoneStream?.getTracks().forEach((track) => {
          track.stop();
        });

        if (operationRef.current !== operationId) return;

        connectingCallIdRef.current = null;

        console.error("Voice call connection error:", err);

        disconnectRoom();
        updateCall(null);

        setError(
          err?.response?.data?.message ||
          err?.message ||
          "Unable to connect to the voice call."
        );

        // Release the server-side call if local connection setup fails.
        try {
          await api.post("/api/voice-calls/end", { callId });
        } catch (terminationError) {
          console.error(
            "Failed to terminate call after connection error:",
            terminationError
          );
        }
      }
    },
    [disconnectRoom, updateCall]
  );

  const startCall = useCallback(
    async (
      chatId: string,
      calleeId: string,
      calleeName: string
    ) => {
      if (callRef.current) {
        throw new Error("You are already handling a voice call.");
      }

      const requestId = ++startRequestRef.current;
      const temporaryCallId = `pending-${requestId}`;

      pendingAcceptedRef.current = null;
      setError(null);

      updateCall({
        callId: temporaryCallId,
        chatId,
        remoteUserId: calleeId,
        remoteName: calleeName,
        direction: "outgoing",
        status: "outgoing",
      });

      try {
        // Generate the caller key and prepare LiveKit resources
        // before sending the ringing request.
        const keyPair = await generateVoiceCallKeyPair();

        if (startRequestRef.current !== requestId) return;

        prepareRoom(temporaryCallId, keyPair);

        const response = await api.post(
          "/api/voice-calls/start",
          {
            chatId,
            callerPublicKey: keyPair.publicKey,
          }
        );

        const startedCall = response.data?.call;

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

        rekeyPreparedCall(temporaryCallId, startedCall.callId);

        const acceptedEvent =
          pendingAcceptedRef.current as AcceptedCallPayload | null;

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
          void connectToCall(
            acceptedEvent.callId,
            {
              token: acceptedEvent.liveKitToken,
              serverUrl: acceptedEvent.serverUrl,
              roomName: acceptedEvent.roomName,
            },
            acceptedEvent.calleePublicKey
          );
        }
      } catch (err: any) {
        if (startRequestRef.current !== requestId) return;

        resetCall();

        const message =
          err?.response?.data?.message ||
          err?.message ||
          "Unable to start the voice call.";

        setError(message);
        throw new Error(message);
      }
    },
    [connectToCall, prepareRoom, rekeyPreparedCall, resetCall, updateCall]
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

    setError(null);

    updateCall({
      ...currentCall,
      status: "connecting",
    });

    // Request microphone permission immediately from the Accept action.
    // This runs while the accept request and any remaining preparation
    // are being completed.
    const microphonePromise = navigator.mediaDevices.getUserMedia({
      audio: true,
    });

    try {
      const preparation = preparationRef.current;

      if (
        preparation?.callId === currentCall.callId
      ) {
        await preparation.promise;
      }

      if (callRef.current?.callId !== currentCall.callId) {
        microphonePromise
          .then((stream) => {
            stream.getTracks().forEach((track) => track.stop());
          })
          .catch(() => { });

        return;
      }

      const response = await api.post(
        "/api/voice-calls/accept",
        {
          callId: currentCall.callId,
          calleePublicKey:
            preparedCallRef.current?.keyPair.publicKey,
        }
      );

      const {
        token,
        serverUrl,
        roomName,
        callerPublicKey,
      } = response.data || {};

      if (!token || !serverUrl || !roomName || !callerPublicKey) {
        throw new Error(
          "The server returned incomplete call acceptance data."
        );
      }

      await connectToCall(
        currentCall.callId,
        {
          token,
          serverUrl,
          roomName,
        },
        undefined,
        microphonePromise
      );
    } catch (err: any) {
      // Stop a microphone stream if it became available after failure.
      microphonePromise
        .then((stream) => {
          if (microphoneStreamRef.current !== stream) {
            stream.getTracks().forEach((track) => track.stop());
          }
        })
        .catch(() => { });

      const message =
        err?.response?.data?.message ||
        err?.message ||
        "Unable to accept the voice call.";

      if (callRef.current?.callId === currentCall.callId) {
        updateCall({
          ...currentCall,
          status: "incoming",
        });
      }

      setError(message);
      throw new Error(message);
    }
  }, [connectToCall, updateCall]);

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
        err?.response?.data?.message ||
        "Unable to reject the voice call.";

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
        err?.response?.data?.message ||
        "Unable to cancel the voice call.";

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
        err?.response?.data?.message ||
        "Unable to end the voice call.";

      setError(message);
      throw new Error(message);
    }
  }, [resetCall]);

  const toggleMute = useCallback(async () => {
    const room = roomRef.current;

    if (!room || callRef.current?.status !== "active") return;

    try {
      const nextMutedState = !isMuted;

      await room.localParticipant.setMicrophoneEnabled(
        !nextMutedState
      );

      setIsMuted(nextMutedState);
    } catch (err) {
      console.error("Unable to toggle microphone:", err);
      setError("Unable to change microphone state.");
    }
  }, [isMuted]);

  const clearCallError = useCallback(() => {
    setError(null);
  }, []);

  /**
   * Prepares the callee's ECDH key and LiveKit room as soon as
   * the incoming call event arrives, while the call is ringing.
   */
  const prepareIncomingCall = useCallback(
    (payload: IncomingCallPayload) => {
      const preparationPromise = (async () => {
        const keyPair = await generateVoiceCallKeyPair();

        if (callRef.current?.callId !== payload.callId) return;

        const sharedSecret = await deriveVoiceCallSharedSecret(
          keyPair.privateKey,
          payload.callerPublicKey
        );

        if (callRef.current?.callId !== payload.callId) {
          new Uint8Array(sharedSecret).fill(0);
          return;
        }

        const prepared = prepareRoom(payload.callId, keyPair);

        await prepared.keyProvider.setKey(sharedSecret);

        if (callRef.current?.callId !== payload.callId) {
          new Uint8Array(sharedSecret).fill(0);
          return;
        }

        sharedSecretRef.current = {
          callId: payload.callId,
          secret: sharedSecret,
        };
      })();

      preparationRef.current = {
        callId: payload.callId,
        promise: preparationPromise,
      };

      void preparationPromise.catch((err) => {
        if (callRef.current?.callId !== payload.callId) return;

        console.error("Incoming call preparation failed:", err);
        setError(
          err?.message ||
          "Unable to prepare voice call encryption."
        );
      });
    },
    [prepareRoom]
  );

  // Listen to call events on the existing authenticated Socket.IO connection.
  useEffect(() => {
    if (!socket) return;

    const handleIncomingCall = (
      payload: IncomingCallPayload
    ) => {
      if (callRef.current) return;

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

    const handleCallAccepted = (
      payload: AcceptedCallPayload
    ) => {
      const currentCall = callRef.current;

      if (
        !currentCall ||
        currentCall.direction !== "outgoing"
      ) {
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

      updateCall({
        ...currentCall,
        remoteUserId: payload.calleeId,
        status: "connecting",
      });

      void connectToCall(
        payload.callId,
        {
          token: payload.liveKitToken,
          serverUrl: payload.serverUrl,
          roomName: payload.roomName,
        },
        payload.calleePublicKey
      );
    };

    const handleCallTerminated = (
      payload: TerminatedCallPayload
    ) => {
      if (callRef.current?.callId !== payload.callId) return;

      resetCall();
    };

    socket.on("voice:call:incoming", handleIncomingCall);
    socket.on("voice:call:accepted", handleCallAccepted);

    socket.on("voice:call:cancelled", handleCallTerminated);
    socket.on("voice:call:rejected", handleCallTerminated);
    socket.on("voice:call:ended", handleCallTerminated);

    return () => {
      socket.off("voice:call:incoming", handleIncomingCall);
      socket.off("voice:call:accepted", handleCallAccepted);

      socket.off("voice:call:cancelled", handleCallTerminated);
      socket.off("voice:call:rejected", handleCallTerminated);
      socket.off("voice:call:ended", handleCallTerminated);
    };
  }, [
    socket,
    connectToCall,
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
        startCall,
        acceptCall,
        rejectCall,
        cancelCall,
        endCall,
        toggleMute,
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
    throw new Error(
      "useVoiceCall must be used inside VoiceCallProvider."
    );
  }

  return context;
};

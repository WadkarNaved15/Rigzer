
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
} from "livekit-client";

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
}

interface AcceptedCallPayload {
  callId: string;
  chatId: string;
  calleeId: string;
  status: "active";
}

interface TerminatedCallPayload {
  callId: string;
  chatId: string;
  status: "ended";
  endedBy: string;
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
  const operationRef = useRef(0);

  const startRequestRef = useRef(0);
  const pendingAcceptedRef = useRef<AcceptedCallPayload | null>(null);

  const updateCall = useCallback((nextCall: VoiceCall | null) => {
    callRef.current = nextCall;
    setCall(nextCall);
  }, []);

  const disconnectRoom = useCallback(() => {
    const room = roomRef.current;
    roomRef.current = null;

    if (room) {
      room.disconnect();
    }

    setIsMuted(false);
  }, []);

  const resetCall = useCallback(() => {
    // Invalidate any token/connect operation still in progress.
    operationRef.current += 1;

    disconnectRoom();
    updateCall(null);
    setError(null);
  }, [disconnectRoom, updateCall]);

  const connectToCall = useCallback(
    async (callId: string) => {
      const operationId = ++operationRef.current;

      try {
        updateCall(
          callRef.current
            ? { ...callRef.current, status: "connecting" }
            : null
        );

        const response = await api.post(
          "/api/voice-calls/token",
          { callId }
        );

        const { token, serverUrl, roomName } = response.data;

        if (!token || !serverUrl || !roomName) {
          throw new Error("The server returned incomplete LiveKit credentials.");
        }

        // Ignore a response belonging to a call that has already ended.
        if (operationRef.current !== operationId) return;

        const room = new Room({
          adaptiveStream: true,
          dynacast: true,
        });

        roomRef.current = room;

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

        await room.connect(serverUrl, token);

        if (operationRef.current !== operationId) {
          room.disconnect();
          return;
        }

        await room.localParticipant.setMicrophoneEnabled(true);

        if (operationRef.current !== operationId) {
          room.disconnect();
          return;
        }

        updateCall(
          callRef.current
            ? { ...callRef.current, status: "active" }
            : null
        );

        setIsMuted(false);
        setError(null);
      } catch (err: any) {
        if (operationRef.current !== operationId) return;

        console.error("Voice call connection error:", err);

        disconnectRoom();
        updateCall(null);

        setError(
          err?.response?.data?.message ||
          err?.message ||
          "Unable to connect to the voice call."
        );

        // Release the server-side call reservation if connection setup fails.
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

      pendingAcceptedRef.current = null;
      setError(null);

      // Show the outgoing call immediately.
      updateCall({
        callId: `pending-${requestId}`,
        chatId,
        remoteUserId: calleeId,
        remoteName: calleeName,
        direction: "outgoing",
        status: "outgoing",
      });

      try {
        const response = await api.post(
          "/api/voice-calls/start",
          { chatId }
        );

        const startedCall = response.data?.call;

        if (!startedCall?.callId) {
          throw new Error("The server did not return a valid call ID.");
        }

        // The user cancelled while the request was still processing.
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

        // Check whether the recipient accepted before this response arrived.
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

        // Continue connecting if the acceptance event arrived early.
        if (wasAlreadyAccepted) {
          void connectToCall(startedCall.callId);
        }
      } catch (err: any) {
        // Don't show an error if this request was already cancelled.
        if (startRequestRef.current !== requestId) return;

        updateCall(null);

        const message =
          err?.response?.data?.message ||
          err?.message ||
          "Unable to start the voice call.";

        setError(message);
        throw new Error(message);
      }
    },
    [connectToCall, updateCall]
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

    // Immediately update the UI while the server processes acceptance.
    updateCall({
      ...currentCall,
      status: "connecting",
    });

    try {
      await api.post("/api/voice-calls/accept", {
        callId: currentCall.callId,
      });

      // Start the actual LiveKit connection after server confirmation.
      await connectToCall(currentCall.callId);
    } catch (err: any) {
      const message =
        err?.response?.data?.message ||
        err?.message ||
        "Unable to accept the voice call.";

      // Restore the incoming state if acceptance failed.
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

    // Remove the incoming-call overlay immediately.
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

    // Handle cancellation while the start request is still pending.
    if (currentCall.callId.startsWith("pending-")) {
      startRequestRef.current += 1;
      resetCall();
      return;
    }

    // Remove the outgoing overlay immediately.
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

    try {
      await api.post("/api/voice-calls/end", {
        callId: currentCall.callId,
      });

      resetCall();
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

      // The recipient accepted before the start API returned its call ID.
      if (
        currentCall.callId.startsWith("pending-") &&
        currentCall.chatId === payload.chatId
      ) {
        pendingAcceptedRef.current = payload;
        return;
      }

      if (currentCall.callId !== payload.callId) {
        return;
      }

      updateCall({
        ...currentCall,
        remoteUserId: payload.calleeId,
        status: "connecting",
      });

      void connectToCall(payload.callId);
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
  }, [socket, connectToCall, resetCall, updateCall]);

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

import { useEffect, useState } from "react";
import {
  Lock,
  Mic,
  MicOff,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneOff,
  ShieldCheck,
  Volume2,
  X,
} from "lucide-react";
import { useVoiceCall } from "../../context/VoiceCallContext";

const formatDuration = (totalSeconds: number) => {
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
};

const VoiceCallOverlay = () => {
  const {
    call,
    isMuted,
    error,
    safetyCode,
    isEncryptionVerified,
    connectionState,
    audioBlocked,
    acceptCall,
    rejectCall,
    cancelCall,
    endCall,
    toggleMute,
    enableAudio,
    clearCallError,
  } = useVoiceCall();

  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [showSafetyCode, setShowSafetyCode] = useState(false);

  useEffect(() => {
    if (call?.status !== "active") {
      setElapsedSeconds(0);
      return;
    }

    const interval = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    return () => clearInterval(interval);
  }, [call?.status, call?.direction]);

  // Collapse the safety code panel whenever a different call starts.
  useEffect(() => {
    setShowSafetyCode(false);
  }, [call?.callId]);

  if (!call && !error) return null;

  const handleAction = async (action: () => Promise<void>) => {
    try {
      await action();
    } catch (err) {
      console.error("Voice call action failed:", err);
    }
  };

  if (!call) {
    return (
      <div
        role="alert"
        className="fixed top-5 right-5 left-5 sm:left-auto sm:max-w-sm z-[100001] flex items-center justify-between gap-3 px-4 py-3 rounded-xl border border-red-500/30 bg-[#191216]/95 text-red-200 text-sm shadow-2xl backdrop-blur-md"
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="h-2 w-2 shrink-0 rounded-full bg-red-400" />
          <span className="break-words">{error}</span>
        </div>
        <button
          type="button"
          onClick={clearCallError}
          aria-label="Dismiss error"
          className="p-1 rounded-md text-red-300/80 hover:text-white hover:bg-white/10 transition-colors shrink-0"
        >
          <X size={16} />
        </button>
      </div>
    );
  }

  const isIncoming = call.direction === "incoming";
  const isOutgoing = call.direction === "outgoing";
  const isConnecting = call.status === "connecting";
  const isActive = call.status === "active";
  const isReconnecting = isActive && connectionState === "reconnecting";

  let statusText = "Incoming voice call";
  if (isOutgoing) statusText = "Calling...";
  if (isConnecting) statusText = "Connecting...";
  if (isActive) statusText = "Voice call connected";
  if (isReconnecting) statusText = "Reconnecting...";

  const descriptionText = error
    ? error
    : isConnecting
      ? "Setting up secure audio..."
      : isActive
        ? isReconnecting
          ? "Trying to restore the connection..."
          : isMuted
            ? "Microphone muted"
            : "Connected"
        : isIncoming
          ? "Incoming audio call"
          : "Ringing...";

  return (
    <div
      role="dialog"
      aria-label="Voice call"
      className="fixed inset-0 z-[100000] flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm"
    >
      <div
        className="relative w-full max-w-sm overflow-hidden rounded-2xl border border-white/15 text-white shadow-[0_20px_60px_rgba(0,0,0,0.65)]"
        style={{
          backgroundImage:
            "radial-gradient(150% 150% at 0% 0%, #000000 0%, #000000 20%, #141b2e 100%)",
        }}
      >
        {/* Top bar matching traditional call UI */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-white/10 bg-white/[0.02]">
          <div className="flex items-center gap-2 text-xs font-medium text-white/75">
            <span
              className={`h-2 w-2 rounded-full ${isReconnecting
                  ? "bg-amber-400 animate-pulse"
                  : isActive
                    ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]"
                    : isConnecting
                      ? "bg-amber-400 animate-pulse"
                      : isIncoming
                        ? "bg-sky-400 animate-pulse"
                        : "bg-amber-400 animate-pulse"
                }`}
            />
            <span>{statusText}</span>
          </div>

          {isActive && (
            <span className="font-mono text-xs tabular-nums text-emerald-300/90 bg-emerald-500/10 border border-emerald-400/20 px-2 py-0.5 rounded-full">
              {formatDuration(elapsedSeconds)}
            </span>
          )}
        </div>

        {/* Caller identity */}
        <div className="flex flex-col items-center text-center px-6 pt-8 pb-6">
          <div className="relative mb-5">
            {!isActive && (
              <span
                className={`absolute -inset-2 rounded-full animate-ping opacity-20 ${isIncoming && !isConnecting ? "bg-sky-400" : "bg-[#3D7A6E]"
                  }`}
              />
            )}
            <div className="relative flex h-24 w-24 items-center justify-center rounded-full bg-[#3D7A6E] text-3xl font-semibold text-white ring-4 ring-white/10 shadow-lg">
              {(call.remoteName || "U").charAt(0).toUpperCase()}
            </div>
            <span
              className={`absolute bottom-0.5 right-0.5 flex h-7 w-7 items-center justify-center rounded-full border-2 border-[#141b2e] ${isActive
                  ? "bg-emerald-500 text-white"
                  : isIncoming && !isConnecting
                    ? "bg-sky-500 text-white"
                    : "bg-white/15 text-white/85"
                }`}
            >
              {isIncoming && !isConnecting && !isActive ? (
                <PhoneIncoming size={14} />
              ) : isActive ? (
                <PhoneCall size={14} />
              ) : (
                <Phone size={14} />
              )}
            </span>
          </div>

          <h3 className="text-xl font-semibold tracking-tight text-white">
            {call.remoteName}
          </h3>

          <p
            className={`mt-1.5 text-sm leading-relaxed ${error ? "text-red-300" : "text-white/65"
              }`}
          >
            {descriptionText}
          </p>

          {error && (
            <button
              type="button"
              onClick={clearCallError}
              className="mt-2.5 inline-flex items-center gap-1 text-xs font-medium text-white/70 hover:text-white underline underline-offset-4 transition-colors"
            >
              Dismiss error
            </button>
          )}

          {/* Encryption status: the lock only appears once encrypted audio is confirmed */}
          {isActive && (
            <div className="mt-4 flex flex-col items-center gap-2 w-full">
              {isEncryptionVerified ? (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-300 bg-emerald-500/10 border border-emerald-400/20 px-2.5 py-1 rounded-full">
                  <Lock size={12} />
                    Encryption active
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-300 bg-amber-500/10 border border-amber-400/20 px-2.5 py-1 rounded-full">
                  <Lock size={12} />
                  Verifying encryption...
                </span>
              )}

              {safetyCode && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowSafetyCode((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-xs text-white/60 hover:text-white underline underline-offset-4 transition-colors"
                  >
                    <ShieldCheck size={12} />
                    {showSafetyCode ? "Hide security code" : "Verify security code"}
                  </button>

                  {showSafetyCode && (
                    <div className="w-full rounded-xl border border-white/10 bg-white/[0.04] px-3 py-3 text-center">
                      <p className="font-mono text-sm tracking-wider tabular-nums text-white">
                        {safetyCode}
                      </p>
                      <p className="mt-2 text-[11px] leading-snug text-white/55">
                        Read this aloud and ask {call.remoteName} to read theirs.
                        If the codes match, no one can be listening in on this call.
                        If they differ, hang up.
                      </p>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {isActive && audioBlocked && (
            <button
              type="button"
              onClick={() => void enableAudio()}
              className="mt-4 inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-white/10 hover:bg-white/15 border border-white/15 text-sm font-medium text-white transition-colors"
            >
              <Volume2 size={16} />
              Tap to enable audio
            </button>
          )}
        </div>

        {/* Call controls */}
        <div className="px-6 pb-7 pt-2">
          {isIncoming && !isConnecting && !isActive && (
            <div className="flex items-center justify-center gap-6">
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleAction(rejectCall)}
                  aria-label="Decline call"
                  className="flex h-14 w-14 items-center justify-center rounded-full bg-red-500 hover:bg-red-600 active:scale-95 text-white shadow-lg shadow-red-950/50 transition-all cursor-pointer"
                >
                  <PhoneOff size={22} />
                </button>
                <span className="text-xs text-white/70">Decline</span>
              </div>

              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleAction(acceptCall)}
                  aria-label="Accept call"
                  className="flex h-14 w-14 items-center justify-center rounded-full bg-[#3D7A6E] hover:bg-[#498f81] active:scale-95 text-white shadow-lg shadow-emerald-950/50 transition-all cursor-pointer"
                >
                  <Phone size={22} />
                </button>
                <span className="text-xs text-white/70">Accept</span>
              </div>
            </div>
          )}

          {isOutgoing && !isConnecting && !isActive && (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleAction(cancelCall)}
                aria-label="Cancel call"
                className="flex h-14 w-14 items-center justify-center rounded-full bg-red-500 hover:bg-red-600 active:scale-95 text-white shadow-lg shadow-red-950/50 transition-all cursor-pointer"
              >
                <PhoneOff size={22} />
              </button>
              <span className="text-xs text-white/70">Cancel call</span>
            </div>
          )}

          {isConnecting && (
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => void handleAction(endCall)}
                aria-label="Cancel connecting"
                className="flex h-14 w-14 items-center justify-center rounded-full bg-red-500 hover:bg-red-600 active:scale-95 text-white shadow-lg shadow-red-950/50 transition-all cursor-pointer"
              >
                <PhoneOff size={22} />
              </button>
              <span className="text-xs text-white/70">Cancel</span>
            </div>
          )}

          {isActive && (
            <div className="flex items-center justify-center gap-6">
              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleAction(toggleMute)}
                  aria-label={isMuted ? "Unmute microphone" : "Mute microphone"}
                  className={`flex h-14 w-14 items-center justify-center rounded-full active:scale-95 transition-all cursor-pointer ${isMuted
                      ? "bg-amber-500/20 text-amber-300 border border-amber-400/40 hover:bg-amber-500/30"
                      : "bg-white/10 text-white border border-white/15 hover:bg-white/15"
                    }`}
                >
                  {isMuted ? <MicOff size={22} /> : <Mic size={22} />}
                </button>
                <span className="text-xs text-white/70">
                  {isMuted ? "Unmute" : "Mute"}
                </span>
              </div>

              <div className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleAction(endCall)}
                  aria-label="End call"
                  className="flex h-14 w-14 items-center justify-center rounded-full bg-red-500 hover:bg-red-600 active:scale-95 text-white shadow-lg shadow-red-950/50 transition-all cursor-pointer"
                >
                  <PhoneOff size={22} />
                </button>
                <span className="text-xs text-white/70">End call</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default VoiceCallOverlay;
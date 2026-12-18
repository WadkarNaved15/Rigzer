import { useEffect, useRef, useState } from "react";
import {
  GripVertical,
  Lock,
  Maximize2,
  Mic,
  MicOff,
  Minimize2,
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
  const [isMinimized, setIsMinimized] = useState(false);

  // Dragging state & refs
  const containerRef = useRef<HTMLDivElement | null>(null);
  const dragStateRef = useRef<{
    dragging: boolean;
    offsetX: number;
    offsetY: number;
  }>({ dragging: false, offsetX: 0, offsetY: 0 });
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [isDragging, setIsDragging] = useState(false);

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
    setIsMinimized(false);
    setPosition(null);
  }, [call?.callId]);

  // Keep the overlay inside the viewport when minimized/expanded or window resizes
  useEffect(() => {
    const clampToViewport = () => {
      if (!position || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const maxX = Math.max(8, window.innerWidth - rect.width - 8);
      const maxY = Math.max(8, window.innerHeight - rect.height - 8);
      const nextX = Math.min(Math.max(8, position.x), maxX);
      const nextY = Math.min(Math.max(8, position.y), maxY);
      if (nextX !== position.x || nextY !== position.y) {
        setPosition({ x: nextX, y: nextY });
      }
    };

    clampToViewport();
    window.addEventListener("resize", clampToViewport);
    return () => window.removeEventListener("resize", clampToViewport);
  }, [isMinimized, position]);

  // Global pointer listeners for smooth dragging
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (!dragStateRef.current.dragging || !containerRef.current) return;
      const rect = containerRef.current.getBoundingClientRect();
      const maxX = Math.max(8, window.innerWidth - rect.width - 8);
      const maxY = Math.max(8, window.innerHeight - rect.height - 8);

      const nextX = Math.min(
        Math.max(8, e.clientX - dragStateRef.current.offsetX),
        maxX
      );
      const nextY = Math.min(
        Math.max(8, e.clientY - dragStateRef.current.offsetY),
        maxY
      );

      setPosition({ x: nextX, y: nextY });
    };

    const handlePointerUp = () => {
      if (dragStateRef.current.dragging) {
        dragStateRef.current.dragging = false;
        setIsDragging(false);
      }
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, []);

  const handleDragStart = (e: React.PointerEvent) => {
    // Don't start dragging if clicking an interactive button
    if ((e.target as HTMLElement).closest("button")) return;
    if (!containerRef.current) return;

    const rect = containerRef.current.getBoundingClientRect();
    dragStateRef.current = {
      dragging: true,
      offsetX: e.clientX - rect.left,
      offsetY: e.clientY - rect.top,
    };
    setPosition({ x: rect.left, y: rect.top });
    setIsDragging(true);
  };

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

  const statusDotClass = isReconnecting
    ? "bg-amber-400 animate-pulse"
    : isActive
      ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.75)]"
      : isConnecting
        ? "bg-amber-400 animate-pulse"
        : isIncoming
          ? "bg-sky-400 animate-pulse"
          : "bg-amber-400 animate-pulse";

  const positionStyle: React.CSSProperties = position
    ? { left: `${position.x}px`, top: `${position.y}px` }
    : isMinimized
      ? { bottom: "1.25rem", right: "1.25rem" }
      : { top: "50%", left: "50%", transform: "translate(-50%, -50%)" };

  const cardBackgroundStyle: React.CSSProperties = {
    backgroundImage:
      "radial-gradient(150% 150% at 0% 0%, #000000 0%, #000000 20%, #141b2e 100%)",
  };

  // Minimized horizontal floating bar
  if (isMinimized) {
    return (
      <div
        ref={containerRef}
        role="dialog"
        aria-label="Voice call minimized"
        onPointerDown={handleDragStart}
        style={{ ...positionStyle, ...cardBackgroundStyle }}
        className={`fixed z-[100000] flex items-center gap-3 px-3 py-2.5 rounded-full border border-white/15 text-white shadow-[0_12px_36px_rgba(0,0,0,0.6)] backdrop-blur-md select-none touch-none max-w-[calc(100vw-1rem)] ${
          isDragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >

        {/* Avatar with status dot */}
        <div className="relative shrink-0">
          <div className="flex h-9 w-9 items-center justify-center rounded-full bg-[#3D7A6E] text-sm font-semibold text-white ring-2 ring-white/10">
            {(call.remoteName || "U").charAt(0).toUpperCase()}
          </div>
          <span
            className={`absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-[#141b2e] ${statusDotClass}`}
          />
        </div>

        {/* Name & status / timer */}
        <div className="min-w-0 max-w-[140px] sm:max-w-[180px]">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-sm font-semibold leading-tight text-white">
              {call.remoteName}
            </span>
            {isActive && isEncryptionVerified && (
              <Lock size={11} className="text-emerald-400 shrink-0" />
            )}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] leading-tight text-white/65">
            {isActive ? (
              <span className="font-mono tabular-nums text-emerald-300/90">
                {formatDuration(elapsedSeconds)}
              </span>
            ) : (
              <span className="truncate">{statusText}</span>
            )}
            {isActive && isReconnecting && (
              <span className="text-amber-300 truncate">• Reconnecting</span>
            )}
            {isActive && isMuted && !isReconnecting && (
              <span className="text-amber-300 truncate">• Muted</span>
            )}
          </div>
        </div>

        {/* Necessary controls */}
        <div className="flex items-center gap-1.5 shrink-0 pl-1">
          {isActive && audioBlocked && (
            <button
              type="button"
              onClick={() => void enableAudio()}
              aria-label="Enable audio"
              title="Tap to enable audio"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 text-amber-300 border border-white/15 transition-colors cursor-pointer"
            >
              <Volume2 size={16} />
            </button>
          )}

          {isIncoming && !isConnecting && !isActive && (
            <>
              <button
                type="button"
                onClick={() => void handleAction(rejectCall)}
                aria-label="Decline call"
                title="Decline"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-red-500 hover:bg-red-600 active:scale-95 text-white transition-all cursor-pointer"
              >
                <PhoneOff size={16} />
              </button>
              <button
                type="button"
                onClick={() => void handleAction(acceptCall)}
                aria-label="Accept call"
                title="Accept"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-[#3D7A6E] hover:bg-[#498f81] active:scale-95 text-white transition-all cursor-pointer"
              >
                <Phone size={16} />
              </button>
            </>
          )}

          {isOutgoing && !isConnecting && !isActive && (
            <button
              type="button"
              onClick={() => void handleAction(cancelCall)}
              aria-label="Cancel call"
              title="Cancel call"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-red-500 hover:bg-red-600 active:scale-95 text-white transition-all cursor-pointer"
            >
              <PhoneOff size={16} />
            </button>
          )}

          {isConnecting && (
            <button
              type="button"
              onClick={() => void handleAction(endCall)}
              aria-label="Cancel connecting"
              title="Cancel"
              className="flex h-9 w-9 items-center justify-center rounded-full bg-red-500 hover:bg-red-600 active:scale-95 text-white transition-all cursor-pointer"
            >
              <PhoneOff size={16} />
            </button>
          )}

          {isActive && (
            <>
              <button
                type="button"
                onClick={() => void handleAction(toggleMute)}
                aria-label={isMuted ? "Unmute microphone" : "Mute microphone"}
                title={isMuted ? "Unmute" : "Mute"}
                className={`flex h-9 w-9 items-center justify-center rounded-full active:scale-95 transition-all cursor-pointer ${
                  isMuted
                    ? "bg-amber-500/20 text-amber-300 border border-amber-400/40 hover:bg-amber-500/30"
                    : "bg-white/10 text-white border border-white/15 hover:bg-white/15"
                }`}
              >
                {isMuted ? <MicOff size={16} /> : <Mic size={16} />}
              </button>
              <button
                type="button"
                onClick={() => void handleAction(endCall)}
                aria-label="End call"
                title="End call"
                className="flex h-9 w-9 items-center justify-center rounded-full bg-red-500 hover:bg-red-600 active:scale-95 text-white transition-all cursor-pointer"
              >
                <PhoneOff size={16} />
              </button>
            </>
          )}

          {/* Expand button */}
          <button
            type="button"
            onClick={() => setIsMinimized(false)}
            aria-label="Expand voice call"
            title="Expand"
            className="flex h-8 w-8 items-center justify-center rounded-full text-white/70 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Maximize2 size={15} />
          </button>
        </div>
      </div>
    );
  }

  // Expanded draggable call card
  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Voice call"
      style={{ ...positionStyle, ...cardBackgroundStyle }}
      className="fixed z-[100000] w-[calc(100vw-2rem)] max-w-sm overflow-hidden rounded-2xl border border-white/15 text-white shadow-[0_20px_60px_rgba(0,0,0,0.65)]"
    >
      {/* Top draggable header bar */}
      <div
        onPointerDown={handleDragStart}
        className={`flex items-center justify-between px-4 py-3 border-b border-white/10 bg-white/[0.02] select-none touch-none ${
          isDragging ? "cursor-grabbing" : "cursor-grab"
        }`}
      >
        <div className="flex items-center gap-2 text-xs font-medium text-white/75">
          <GripVertical size={14} className="text-white/40 -ml-1" />
          <span className={`h-2 w-2 rounded-full ${statusDotClass}`} />
          <span>{statusText}</span>
        </div>

        <div className="flex items-center gap-2">
          {isActive && (
            <span className="font-mono text-xs tabular-nums text-emerald-300/90 bg-emerald-500/10 border border-emerald-400/20 px-2 py-0.5 rounded-full">
              {formatDuration(elapsedSeconds)}
            </span>
          )}
          <button
            type="button"
            onClick={() => setIsMinimized(true)}
            aria-label="Minimize voice call"
            title="Minimize to bar"
            className="flex h-7 w-7 items-center justify-center rounded-md text-white/70 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <Minimize2 size={15} />
          </button>
        </div>
      </div>

      {/* Caller identity */}
      <div className="flex flex-col items-center text-center px-6 pt-8 pb-6">
        <div className="relative mb-5">
          {!isActive && (
            <span
              className={`absolute -inset-2 rounded-full animate-ping opacity-20 ${
                isIncoming && !isConnecting ? "bg-sky-400" : "bg-[#3D7A6E]"
              }`}
            />
          )}
          <div className="relative flex h-24 w-24 items-center justify-center rounded-full bg-[#3D7A6E] text-3xl font-semibold text-white ring-4 ring-white/10 shadow-lg">
            {(call.remoteName || "U").charAt(0).toUpperCase()}
          </div>
          <span
            className={`absolute bottom-0.5 right-0.5 flex h-7 w-7 items-center justify-center rounded-full border-2 border-[#141b2e] ${
              isActive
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
          className={`mt-1.5 text-sm leading-relaxed ${
            error ? "text-red-300" : "text-white/65"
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
                className={`flex h-14 w-14 items-center justify-center rounded-full active:scale-95 transition-all cursor-pointer ${
                  isMuted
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
  );
};

export default VoiceCallOverlay;
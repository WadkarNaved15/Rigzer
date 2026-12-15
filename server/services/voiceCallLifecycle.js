import {
    claimExpiredRingingCallIds,
    terminateVoiceCall,
} from "./voiceCallService.js";
import { deleteLiveKitRoom } from "./livekitService.js";
import { recordCallMessage } from "./voiceCallHistoryService.js";

const SWEEP_INTERVAL_MS = 2000;

let timer = null;
let sweeping = false;

/**
 * Ends calls that nobody answered.
 *
 * Every app instance runs this loop. The claim step is atomic in Redis,
 * so each timed-out call is handled by exactly one instance, and the
 * Socket.IO Redis adapter delivers the events to the right sockets.
 */
export const startVoiceCallLifecycle = (io) => {
    if (timer) return;

    const sweep = async () => {
        if (sweeping) return;

        sweeping = true;

        try {
            const callIds = await claimExpiredRingingCallIds(20);

            for (const callId of callIds) {
                // Returns null if the call was answered or cancelled in the meantime.
                const call = await terminateVoiceCall(
                    callId,
                    "system",
                    "timeout"
                );

                if (!call) continue;

                io.to(`user-${call.callerId}`)
                    .to(`user-${call.calleeId}`)
                    .emit("voice:call:missed", {
                        callId: call.callId,
                        chatId: call.chatId,
                        status: "ended",
                        reason: "timeout",
                        endedBy: "system",
                    });

                // Add the "missed call" entry to the chat.
                void recordCallMessage({
                    io,
                    call,
                    action: "timeout",
                    actorId: "system",
                });

                deleteLiveKitRoom(call.roomName).catch((error) => {
                    console.error(
                        `Failed to delete LiveKit room ${call.roomName}:`,
                        error
                    );
                });

                console.log(`[voice] call ${call.callId} timed out while ringing`);
            }
        } catch (error) {
            console.error("Voice call lifecycle sweep failed:", error);
        } finally {
            sweeping = false;
        }
    };

    timer = setInterval(sweep, SWEEP_INTERVAL_MS);
    timer.unref?.();
};

export const stopVoiceCallLifecycle = () => {
    if (timer) {
        clearInterval(timer);
        timer = null;
    }
};
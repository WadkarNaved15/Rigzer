import Message from "../models/Message.js";
import redisClient from "../config/redis.js";
import { sendEventToQueue } from "../utils/sendEventToQueue.js";

// The recipient never got to answer these, so they count as unread.
const UNSEEN_OUTCOMES = new Set(["missed", "cancelled"]);
const MISSED_CALL_NOTIFICATIONS_ENABLED =
    process.env.MISSED_CALL_NOTIFICATIONS === "true";

/**
 * Decides how a finished call is described in the chat.
 *
 * `call.status` is the state the call was in at the moment it ended:
 * "active" means it was answered, "ringing" means it never was.
 */
export const resolveCallOutcome = (call, action, actorId) => {
    if (action === "timeout") return "missed";
    if (action === "reject") return "declined";
    if (action === "cancel") return "cancelled";

    // action === "end"
    if (call.status === "active") return "completed";

    // Ended while still ringing: caller hung up, or recipient declined.
    return String(actorId) === String(call.callerId)
        ? "cancelled"
        : "declined";
};

/**
 * Writes the call history entry to MongoDB and pushes it to the chat.
 *
 * Never throws: a failure to log history must not break call handling.
 * Safe to call more than once for the same call (the unique index
 * on call.callId turns a repeat into a no-op).
 */
export const recordCallMessage = async ({ io, call, action, actorId }) => {
    try {
        const outcome = resolveCallOutcome(call, action, actorId);

        const endedAt = new Date();
        const startedAt = call.createdAt ? new Date(call.createdAt) : null;
        const answeredAt = call.acceptedAt ? new Date(call.acceptedAt) : null;

        const durationSeconds =
            outcome === "completed" && answeredAt
                ? Math.max(0, Math.round((endedAt - answeredAt) / 1000))
                : 0;

        const seen = !UNSEEN_OUTCOMES.has(outcome);

        let message;

        try {
            message = await Message.create({
                chatId: call.chatId,
                senderId: call.callerId,
                receiverId: call.calleeId,
                messageType: "call",
                text: "",
                call: {
                    callId: call.callId,
                    outcome,
                    durationSeconds,
                    startedAt,
                    answeredAt,
                    endedAt,
                },
                seen,
                seenAt: seen ? endedAt : null,
            });
        } catch (error) {
            // Duplicate key: this call was already recorded.
            if (error?.code === 11000) return null;

            throw error;
        }

        const chatId = String(call.chatId);

        // The cached first page no longer matches MongoDB.
        await redisClient.del(`chat:messages:${chatId}`).catch((error) => {
            console.error("Redis cache invalidation error (call history):", error);
        });

        if (io) {
            // Delivered to everyone who currently has this chat open.
            io.to(chatId).emit("receive-message", {
                ...message.toObject(),
                tempId: null,
            });

            // Missed and cancelled calls raise the recipient's unread badge.
            if (!seen) {
                io.to(`user-${call.calleeId}`).emit("new-unread-message", {
                    senderId: String(call.callerId),
                    chatId,
                });
            }
        }

        // Create an app notification for genuinely unanswered calls.
        // Queue failures must never interfere with voice call handling.
        if (outcome === "missed" && MISSED_CALL_NOTIFICATIONS_ENABLED) {
            try {
                await sendEventToQueue({
                    type: "MISSED_CALL",
                    actorId: String(call.callerId),
                    recipientId: String(call.calleeId),
                    chatId,
                    createdAt: new Date(),
                });
            } catch (error) {
                console.error("Missed call notification queue error:", error);
            }
        }

        return message;
    } catch (error) {
        console.error("Failed to record voice call in chat history:", error);
        return null;
    }
};
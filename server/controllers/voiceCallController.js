
import mongoose from "mongoose";
import { randomUUID } from "crypto";
import {
    createLiveKitToken,
    createLiveKitRoom,
    deleteLiveKitRoom,
} from "../services/livekitService.js";
import Chat from "../models/Chat.js";
import {
    reserveVoiceCall,
    getVoiceCall,
    acceptVoiceCall,
    terminateVoiceCall
} from "../services/voiceCallService.js";
import { validateVoiceCallPublicKey } from "../utils/voiceCallKeys.js";

/**
 * Starts a voice call for an accepted chat.
 * The caller identity comes from authenticated middleware.
 * The recipient is derived from the chat participants.
 */
export const startVoiceCall = async (req, res) => {
    try {
        const { chatId, callerPublicKey } = req.body;
        const callerId = String(req.user.id);

        if (!chatId || !mongoose.isValidObjectId(chatId)) {
            return res.status(400).json({
                success: false,
                message: "A valid chat ID is required.",
            });
        }

        const validatedCallerPublicKey =
            validateVoiceCallPublicKey(callerPublicKey);

        if (!validatedCallerPublicKey) {
            return res.status(400).json({
                success: false,
                message: "A valid caller public key is required.",
            });
        }

        const chat = await Chat.findById(chatId)
            .select("participants status")
            .lean();

        if (!chat) {
            return res.status(404).json({
                success: false,
                message: "Chat not found.",
            });
        }

        if (chat.status !== "accepted") {
            return res.status(403).json({
                success: false,
                message: "Voice calls are only available for accepted chats.",
            });
        }

        const participants = chat.participants.map(String);

        if (!participants.includes(callerId)) {
            return res.status(403).json({
                success: false,
                message: "You are not a participant in this chat.",
            });
        }

        if (participants.length !== 2) {
            return res.status(400).json({
                success: false,
                message: "Voice calls require a two-person chat.",
            });
        }

        const calleeId = participants.find(
            (id) => id !== callerId
        );

        if (!calleeId) {
            return res.status(400).json({
                success: false,
                message: "Unable to identify the recipient.",
            });
        }

        const callId = randomUUID();
        const roomName = `rigzer-voice-${callId}`;

        const call = await reserveVoiceCall({
            callId,
            callerId,
            calleeId,
            chatId: String(chat._id),
            roomName,
            callerPublicKey: validatedCallerPublicKey,
        });

        if (!call) {
            return res.status(409).json({
                success: false,
                message: "You or the recipient is already in another call.",
            });
        }

        // Create the LiveKit room while the call is ringing.
        try {
            await createLiveKitRoom(roomName);
        } catch (roomError) {
            console.error("Failed to create LiveKit room:", roomError);

            await terminateVoiceCall(callId, callerId, "cancel");

            return res.status(503).json({
                success: false,
                message: "Unable to prepare the voice call. Please try again.",
            });
        }

        try {
            const io = req.app.get("io");

            if (!io) {
                throw new Error("Socket.IO server is unavailable.");
            }

            io.to(`user-${calleeId}`).emit("voice:call:incoming", {
                callId: call.callId,
                chatId: call.chatId,
                callerId: call.callerId,
                callerName: req.user.displayName || req.user.username,
                callerPublicKey: call.callerPublicKey,
            });

        } catch (socketError) {
            await terminateVoiceCall(call.callId, callerId, "cancel");

            try {
                await deleteLiveKitRoom(roomName);
            } catch (cleanupError) {
                console.error("Failed to clean up LiveKit room:", cleanupError);
            }

            throw socketError;
        }

        return res.status(201).json({
            success: true,
            message: "Voice call initiated.",
            call: {
                callId: call.callId,
                chatId: call.chatId,
                calleeId: call.calleeId,
                status: call.status,
            },
        });

    } catch (error) {
        console.error("Start voice call error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to start voice call.",
        });
    }
};


/**
 * Accepts an incoming call and returns the callee's LiveKit token.
 */
export const acceptIncomingVoiceCall = async (req, res) => {
    try {
        const { callId, calleePublicKey } = req.body;
        const userId = String(req.user.id);

        if (!callId) {
            return res.status(400).json({
                success: false,
                message: "Call ID is required.",
            });
        }

        const validatedCalleePublicKey =
            validateVoiceCallPublicKey(calleePublicKey);

        if (!validatedCalleePublicKey) {
            return res.status(400).json({
                success: false,
                message: "A valid callee public key is required.",
            });
        }

        const call = await getVoiceCall(callId);

        if (!call) {
            return res.status(404).json({
                success: false,
                message: "Call not found or has already ended.",
            });
        }

        if (String(call.calleeId) !== userId) {
            return res.status(403).json({
                success: false,
                message: "You are not authorized to accept this call.",
            });
        }

        const chat = await Chat.findById(call.chatId)
            .select("participants status")
            .lean();

        if (
            !chat ||
            chat.status !== "accepted" ||
            !chat.participants.some(
                (id) => String(id) === String(call.callerId)
            ) ||
            !chat.participants.some(
                (id) => String(id) === String(call.calleeId)
            )
        ) {
            return res.status(403).json({
                success: false,
                message: "This chat is not authorized for voice calling.",
            });
        }

        // Atomically transition the call from ringing to active.
        const acceptedCall = await acceptVoiceCall(
            call,
            userId,
            validatedCalleePublicKey
        );

        if (!acceptedCall) {
            return res.status(409).json({
                success: false,
                message: "This call is no longer available to accept.",
            });
        }

        // Generate both participant tokens as part of the acceptance flow.
        let calleeToken;
        let callerToken;

        try {
            [calleeToken, callerToken] = await Promise.all([
                createLiveKitToken(userId, call.roomName),
                createLiveKitToken(call.callerId, call.roomName),
            ]);
        } catch (tokenError) {
            console.error("Failed to generate LiveKit tokens:", tokenError);

            const terminatedCall = await terminateVoiceCall(
                callId,
                userId,
                "end"
            );

            try {
                await deleteLiveKitRoom(call.roomName);
            } catch (cleanupError) {
                console.error("Failed to clean up LiveKit room:", cleanupError);
            }

            if (terminatedCall) {
                const io = req.app.get("io");

                if (io) {
                    io.to(`user-${call.callerId}`).emit(
                        "voice:call:ended",
                        {
                            callId,
                            chatId: call.chatId,
                            status: "ended",
                            endedBy: userId,
                        }
                    );
                }
            }

            return res.status(503).json({
                success: false,
                message: "Unable to prepare the voice call. Please try again.",
            });
        }

        // Verify that the call is still active before notifying the caller.
        const currentCall = await getVoiceCall(callId);

        if (!currentCall || currentCall.status !== "active") {
            try {
                await deleteLiveKitRoom(call.roomName);
            } catch (cleanupError) {
                console.error(
                    "Failed to clean up room after concurrent call termination:",
                    cleanupError
                );
            }

            return res.status(409).json({
                success: false,
                message: "The call ended before it could be connected.",
            });
        }

        const io = req.app.get("io");

        if (io) {
            io.to(`user-${call.callerId}`).emit(
                "voice:call:accepted",
                {
                    callId,
                    chatId: call.chatId,
                    calleeId: userId,
                    status: "active",
                    calleePublicKey: acceptedCall.calleePublicKey,
                    liveKitToken: callerToken,
                    serverUrl: process.env.LIVEKIT_URL,
                    roomName: call.roomName,
                }
            );
        }

        return res.status(200).json({
            success: true,
            message: "Voice call accepted.",
            callId,
            roomName: call.roomName,
            token: calleeToken,
            serverUrl: process.env.LIVEKIT_URL,
            callerPublicKey: acceptedCall.callerPublicKey,
        });

    } catch (error) {
        console.error("Accept voice call error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to accept voice call.",
        });
    }
};


const handleVoiceCallTermination = async (req, res, action) => {
    try {
        const { callId } = req.body;
        const userId = String(req.user.id);

        if (!callId) {
            return res.status(400).json({
                success: false,
                message: "Call ID is required.",
            });
        }

        const call = await getVoiceCall(callId);

        if (!call) {
            return res.status(404).json({
                success: false,
                message: "Call not found or has already ended.",
            });
        }

        const terminatedCall = await terminateVoiceCall(
            callId,
            userId,
            action
        );

        if (!terminatedCall) {
            return res.status(409).json({
                success: false,
                message: "This call cannot be terminated using this action.",
            });
        }

        const otherUserId =
            userId === terminatedCall.callerId
                ? terminatedCall.calleeId
                : terminatedCall.callerId;

        const io = req.app.get("io");

        const eventNames = {
            cancel: "voice:call:cancelled",
            reject: "voice:call:rejected",
            end: "voice:call:ended",
        };

        if (io) {
            io.to(`user-${otherUserId}`).emit(eventNames[action], {
                callId: terminatedCall.callId,
                chatId: terminatedCall.chatId,
                status: "ended",
                endedBy: userId,
            });
        }

        // Rooms now exist during ringing, so clean up for every termination.
        // Cleanup is intentionally non-blocking for the HTTP response.
        deleteLiveKitRoom(terminatedCall.roomName).catch((error) => {
            console.error(
                `Failed to delete LiveKit room ${terminatedCall.roomName}:`,
                error
            );
        });

        const messages = {
            cancel: "Voice call cancelled.",
            reject: "Voice call rejected.",
            end: "Voice call ended.",
        };

        return res.status(200).json({
            success: true,
            message: messages[action],
            callId: terminatedCall.callId,
        });

    } catch (error) {
        console.error(`${action} voice call error:`, error);

        return res.status(500).json({
            success: false,
            message: "Unable to update voice call.",
        });
    }
};


export const rejectIncomingVoiceCall = (req, res) =>
    handleVoiceCallTermination(req, res, "reject");

export const cancelOutgoingVoiceCall = (req, res) =>
    handleVoiceCallTermination(req, res, "cancel");

export const endVoiceCall = (req, res) =>
    handleVoiceCallTermination(req, res, "end");


/**
 * Fallback endpoint for reconnecting participants.
 */
export const getVoiceCallToken = async (req, res) => {
    try {
        const { callId } = req.body;
        const userId = String(req.user.id);

        if (!callId) {
            return res.status(400).json({
                success: false,
                message: "Call ID is required.",
            });
        }

        const call = await getVoiceCall(callId);

        if (!call) {
            return res.status(404).json({
                success: false,
                message: "Call not found or has expired.",
            });
        }

        if (
            userId !== call.callerId &&
            userId !== call.calleeId
        ) {
            return res.status(403).json({
                success: false,
                message: "You are not a participant in this call.",
            });
        }

        if (call.status !== "active") {
            return res.status(409).json({
                success: false,
                message: "The call has not been accepted or is no longer active.",
            });
        }

        const chat = await Chat.findById(call.chatId)
            .select("participants status")
            .lean();

        if (!chat || chat.status !== "accepted") {
            return res.status(403).json({
                success: false,
                message: "This chat is no longer available for calling.",
            });
        }

        const participants = chat.participants.map(String);

        if (
            !participants.includes(call.callerId) ||
            !participants.includes(call.calleeId) ||
            !participants.includes(userId)
        ) {
            return res.status(403).json({
                success: false,
                message: "Call participants do not match this chat.",
            });
        }

        const token = await createLiveKitToken(
            userId,
            call.roomName
        );

        return res.status(200).json({
            success: true,
            token,
            serverUrl: process.env.LIVEKIT_URL,
            roomName: call.roomName,
        });

    } catch (error) {
        console.error("Get LiveKit token error:", error);

        return res.status(500).json({
            success: false,
            message: "Unable to generate LiveKit access token.",
        });
    }
};

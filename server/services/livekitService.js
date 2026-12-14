import {
    AccessToken,
    RoomServiceClient,
} from "livekit-server-sdk";

const LIVEKIT_API_KEY = process.env.LIVEKIT_API_KEY;
const LIVEKIT_API_SECRET = process.env.LIVEKIT_API_SECRET;
const LIVEKIT_SERVER_URL = process.env.LIVEKIT_SERVER_URL;

if (
    !LIVEKIT_API_KEY ||
    !LIVEKIT_API_SECRET ||
    !LIVEKIT_SERVER_URL
) {
    throw new Error(
        "LiveKit server URL or API credentials are missing from environment variables."
    );
}

const roomService = new RoomServiceClient(
    LIVEKIT_SERVER_URL,
    LIVEKIT_API_KEY,
    LIVEKIT_API_SECRET
);

/**
 * Generates a LiveKit access token for one participant.
 *
 * Tokens are issued while the call is still ringing, and clients join the
 * room immediately, so the TTL is longer than the ringing window.
 */
export const createLiveKitToken = async (identity, roomName) => {
    const token = new AccessToken(
        LIVEKIT_API_KEY,
        LIVEKIT_API_SECRET,
        {
            identity: String(identity),
            ttl: "5m",
        }
    );

    token.addGrant({
        roomJoin: true,
        room: roomName,
        roomCreate: false,
        canPublish: true,
        canSubscribe: true,
        canPublishData: false,
    });

    return await token.toJwt();
};

/**
 * Deletes a LiveKit room and disconnects its participants.
 */
export const deleteLiveKitRoom = async (roomName) => {
    if (!roomName) {
        throw new Error("Room name is required to delete a LiveKit room.");
    }

    try {
        await roomService.deleteRoom(roomName);
    } catch (error) {
        // A room that has already been deleted is not a cleanup failure.
        if (
            error?.status === 404 ||
            error?.code === "not_found"
        ) {
            return;
        }

        throw error;
    }
};

/**
 * Creates the room when the call starts.
 *
 * Every open tab of the callee joins while ringing (each with its own
 * identity), so the room must allow more than two participants.
 * Only the two call participants ever receive tokens.
 */
export const createLiveKitRoom = async (roomName) => {
    if (!roomName) {
        throw new Error("Room name is required to create a LiveKit room.");
    }

    return await roomService.createRoom({
        name: roomName,
        emptyTimeout: 120,
        maxParticipants: 6,
    });
};
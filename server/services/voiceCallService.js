
import redisClient from "../config/redis.js";

const RINGING_TTL_SECONDS = 60;
const ACTIVE_CALL_TTL_SECONDS = 4 * 60 * 60;

const reserveCallScript = `
    local callerCall = redis.call("GET", KEYS[1])
    local calleeCall = redis.call("GET", KEYS[2])

    if callerCall or calleeCall then
        return 0
    end

    redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[3])
    redis.call("SET", KEYS[2], ARGV[1], "EX", ARGV[3])
    redis.call("SET", KEYS[3], ARGV[2], "EX", ARGV[3])

    return 1
`;


const terminateCallScript = `
    local callData = redis.call("GET", KEYS[1])

    if not callData then
        return nil
    end

    local call = cjson.decode(callData)
    local action = ARGV[1]
    local userId = ARGV[2]

    if call.callerId ~= userId and call.calleeId ~= userId then
        return nil
    end

    if action == "cancel" then
        if call.callerId ~= userId or call.status ~= "ringing" then
            return nil
        end
    elseif action == "reject" then
        if call.calleeId ~= userId or call.status ~= "ringing" then
            return nil
        end
    elseif action == "end" then
        if call.status ~= "active" and call.status ~= "ringing" then
            return nil
        end
    else
        return nil
    end

    if redis.call("GET", KEYS[2]) == call.callId then
        redis.call("DEL", KEYS[2])
    end

    if redis.call("GET", KEYS[3]) == call.callId then
        redis.call("DEL", KEYS[3])
    end

    redis.call("DEL", KEYS[1])

    return callData
`;


const acceptCallScript = `
    local callData = redis.call("GET", KEYS[1])

    if not callData then
        return 0
    end

    local call = cjson.decode(callData)

    if call.status ~= "ringing" then
        return 0
    end

    if call.calleeId ~= ARGV[1] then
        return 0
    end

    if redis.call("GET", KEYS[2]) ~= ARGV[2] then
        return 0
    end

    if redis.call("GET", KEYS[3]) ~= ARGV[2] then
        return 0
    end

    redis.call("SET", KEYS[1], ARGV[3], "EX", ARGV[4])
    redis.call("EXPIRE", KEYS[2], ARGV[4])
    redis.call("EXPIRE", KEYS[3], ARGV[4])

    return 1
`;


const callKey = (callId) => `voice:call:${callId}`;
const userCallKey = (userId) => `voice:user:${userId}`;

/**
 * Atomically reserves both participants for a new voice call.
 * Returns the call object if successful, or null if either user is busy.
 */

export const reserveVoiceCall = async ({
    callId,
    callerId,
    calleeId,
    chatId,
    roomName,
    callerPublicKey,
}) => {
    callerId = String(callerId);
    calleeId = String(calleeId);

    if (callerId === calleeId) {
        throw new Error("A user cannot call themselves.");
    }

    const call = {
        callId,
        callerId,
        calleeId,
        chatId: String(chatId),
        roomName,
        callerPublicKey,
        status: "ringing",
        createdAt: new Date().toISOString(),
    };

    const result = await redisClient.eval(reserveCallScript, {
        keys: [
            userCallKey(callerId),
            userCallKey(calleeId),
            callKey(callId),
        ],
        arguments: [
            callId,
            JSON.stringify(call),
            String(RINGING_TTL_SECONDS),
        ],
    });

    return Number(result) === 1 ? call : null;
};


/**
 * Retrieves a call by its ID.
 */
export const getVoiceCall = async (callId) => {
    const data = await redisClient.get(callKey(callId));

    if (!data) return null;

    try {
        return JSON.parse(data);
    } catch {
        return null;
    }
};

/**
 * Retrieves the active call associated with a user.
 */
export const getUserActiveVoiceCall = async (userId) => {
    const activeCallId = await redisClient.get(userCallKey(userId));

    if (!activeCallId) return null;

    return await getVoiceCall(activeCallId);
};


/**
 * Terminates a call after validating the participant and action.
 *
 * Actions:
 * - cancel: only the caller, while ringing
 * - reject: only the recipient, while ringing
 * - end: either participant, while ringing or active
 *
 * Returns the terminated call, or null if the action is invalid.
 */

export const terminateVoiceCall = async (callId, userId, action) => {
    const call = await getVoiceCall(callId);

    if (!call) return null;

    const result = await redisClient.eval(terminateCallScript, {
        keys: [
            callKey(callId),
            userCallKey(call.callerId),
            userCallKey(call.calleeId),
        ],
        arguments: [
            String(action),
            String(userId),
        ],
    });

    if (!result) return null;

    try {
        return JSON.parse(result);
    } catch {
        return null;
    }
};

/**
 * Accepts a ringing call and extends its Redis expiry.
 * Only the intended recipient can accept it.
 */

export const acceptVoiceCall = async (call, userId, calleePublicKey) => {
    const updatedCall = {
        ...call,
        status: "active",
        calleePublicKey,
        acceptedAt: new Date().toISOString(),
    };

    const result = await redisClient.eval(acceptCallScript, {
        keys: [
            callKey(call.callId),
            userCallKey(call.callerId),
            userCallKey(call.calleeId),
        ],
        arguments: [
            String(userId),
            String(call.callId),
            JSON.stringify(updatedCall),
            String(ACTIVE_CALL_TTL_SECONDS),
        ],
    });

    return Number(result) === 1 ? updatedCall : null;
};


import redisClient from "../config/redis.js";

// How long the callee's phone rings before the call is marked as missed.
const RING_TIMEOUT_SECONDS = 45;

// Redis keeps a ringing call a bit longer than the ring timeout so the
// lifecycle sweeper can still read it when it fires.
const RINGING_TTL_SECONDS = 75;

// Active calls expire quickly unless a participant keeps sending heartbeats,
// so a crashed tab can never keep users "busy" for more than about a minute.
const ACTIVE_CALL_TTL_SECONDS = 60;

// Call-start limits.
const START_WINDOW_SECONDS = 10 * 60;
const MAX_STARTS_PER_USER = 10;
const MAX_STARTS_PER_PAIR = 5;

// After a rejected or unanswered call, the same caller must wait before
// ringing the same person again.
const REDIAL_COOLDOWN_SECONDS = 20;

const RING_DEADLINES_KEY = "voice:ring-deadlines";

/**
 * KEYS: caller user key, callee user key, call key, ring deadlines
 * ARGV: callId, call JSON, ttl seconds, ring timeout in milliseconds
 *
 * The deadline uses Redis TIME so clock skew between app servers
 * can never make a call time out early or late.
 */
const reserveCallScript = `
    local callerCall = redis.call("GET", KEYS[1])
    local calleeCall = redis.call("GET", KEYS[2])

    if callerCall or calleeCall then
        return 0
    end

    local t = redis.call("TIME")
    local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
    local deadline = now + tonumber(ARGV[4])

    redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[3])
    redis.call("SET", KEYS[2], ARGV[1], "EX", ARGV[3])
    redis.call("SET", KEYS[3], ARGV[2], "EX", ARGV[3])
    redis.call("ZADD", KEYS[4], string.format("%.0f", deadline), ARGV[1])

    return 1
`;

/**
 * KEYS: call key, caller user key, callee user key, ring deadlines
 * ARGV: action, userId
 *
 * "timeout" is issued only by the server-side sweeper and is valid
 * only while the call is still ringing.
 */
const terminateCallScript = `
    local callData = redis.call("GET", KEYS[1])

    if not callData then
        return nil
    end

    local call = cjson.decode(callData)
    local action = ARGV[1]
    local userId = ARGV[2]

    if action == "timeout" then
        if call.status ~= "ringing" then
            return nil
        end
    else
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
    end

    if redis.call("GET", KEYS[2]) == call.callId then
        redis.call("DEL", KEYS[2])
    end

    if redis.call("GET", KEYS[3]) == call.callId then
        redis.call("DEL", KEYS[3])
    end

    redis.call("ZREM", KEYS[4], call.callId)
    redis.call("DEL", KEYS[1])

    return callData
`;

/**
 * KEYS: call key, caller user key, callee user key, ring deadlines
 * ARGV: userId, callId, updated call JSON, ttl seconds
 */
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
    redis.call("ZREM", KEYS[4], call.callId)

    return 1
`;

/**
 * KEYS: call key, caller user key, callee user key
 * ARGV: userId, ttl seconds
 *
 * Returns 0 (unknown call / not a participant), 1 (ringing), 2 (active, TTL refreshed).
 */
const heartbeatScript = `
    local callData = redis.call("GET", KEYS[1])

    if not callData then
        return 0
    end

    local call = cjson.decode(callData)

    if call.callerId ~= ARGV[1] and call.calleeId ~= ARGV[1] then
        return 0
    end

    if call.status ~= "active" then
        return 1
    end

    redis.call("EXPIRE", KEYS[1], ARGV[2])

    if redis.call("GET", KEYS[2]) == call.callId then
        redis.call("EXPIRE", KEYS[2], ARGV[2])
    end

    if redis.call("GET", KEYS[3]) == call.callId then
        redis.call("EXPIRE", KEYS[3], ARGV[2])
    end

    return 2
`;

/**
 * KEYS: ring deadlines
 * ARGV: max number of calls to claim
 *
 * Atomically claims calls whose ring deadline has passed.
 * Only one app instance can claim a given call.
 */
const claimExpiredScript = `
    local t = redis.call("TIME")
    local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
    local ids = redis.call("ZRANGEBYSCORE", KEYS[1], "-inf", string.format("%.0f", now), "LIMIT", 0, ARGV[1])

    for _, id in ipairs(ids) do
        redis.call("ZREM", KEYS[1], id)
    end

    return ids
`;

/**
 * KEYS: counter key
 * ARGV: window seconds
 */
const quotaScript = `
    local count = redis.call("INCR", KEYS[1])

    if count == 1 then
        redis.call("EXPIRE", KEYS[1], ARGV[1])
    end

    return { count, redis.call("TTL", KEYS[1]) }
`;

const callKey = (callId) => `voice:call:${callId}`;
const userCallKey = (userId) => `voice:user:${userId}`;
const cooldownKey = (callerId, calleeId) =>
    `voice:cooldown:${callerId}:${calleeId}`;
const userQuotaKey = (callerId) => `voice:rl:user:${callerId}`;
const pairQuotaKey = (callerId, calleeId) =>
    `voice:rl:pair:${callerId}:${calleeId}`;

/**
 * Checks and consumes the caller's call-start quota.
 *
 * Returns { allowed: true } or
 * { allowed: false, retryAfterSeconds, reason }.
 */
export const consumeCallStartQuota = async (callerId, calleeId) => {
    callerId = String(callerId);
    calleeId = String(calleeId);

    const cooldownTtl = await redisClient.ttl(
        cooldownKey(callerId, calleeId)
    );

    if (cooldownTtl > 0) {
        return {
            allowed: false,
            retryAfterSeconds: cooldownTtl,
            reason: "cooldown",
        };
    }

    const [userCount, userTtl] = (
        await redisClient.eval(quotaScript, {
            keys: [userQuotaKey(callerId)],
            arguments: [String(START_WINDOW_SECONDS)],
        })
    ).map(Number);

    if (userCount > MAX_STARTS_PER_USER) {
        return {
            allowed: false,
            retryAfterSeconds: Math.max(userTtl, 1),
            reason: "user_limit",
        };
    }

    const [pairCount, pairTtl] = (
        await redisClient.eval(quotaScript, {
            keys: [pairQuotaKey(callerId, calleeId)],
            arguments: [String(START_WINDOW_SECONDS)],
        })
    ).map(Number);

    if (pairCount > MAX_STARTS_PER_PAIR) {
        return {
            allowed: false,
            retryAfterSeconds: Math.max(pairTtl, 1),
            reason: "pair_limit",
        };
    }

    return { allowed: true };
};

const setRedialCooldown = async (callerId, calleeId) => {
    try {
        await redisClient.set(cooldownKey(callerId, calleeId), "1", {
            EX: REDIAL_COOLDOWN_SECONDS,
        });
    } catch (error) {
        console.error("Failed to set voice call redial cooldown:", error);
    }
};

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
            RING_DEADLINES_KEY,
        ],
        arguments: [
            callId,
            JSON.stringify(call),
            String(RINGING_TTL_SECONDS),
            String(RING_TIMEOUT_SECONDS * 1000),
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
 * - cancel:  only the caller, while ringing
 * - reject:  only the recipient, while ringing
 * - end:     either participant, while ringing or active
 * - timeout: server only (pass "system" as userId), while ringing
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
            RING_DEADLINES_KEY,
        ],
        arguments: [String(action), String(userId)],
    });

    if (!result) return null;

    let terminatedCall;

    try {
        terminatedCall = JSON.parse(result);
    } catch {
        return null;
    }

    if (action === "reject" || action === "timeout") {
        await setRedialCooldown(
            terminatedCall.callerId,
            terminatedCall.calleeId
        );
    }

    return terminatedCall;
};

/**
 * Accepts a ringing call and shortens its expiry to the heartbeat window.
 * Only the intended recipient can accept it.
 *
 * Takes the already-fetched call to avoid a second Redis read.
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
            RING_DEADLINES_KEY,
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

/**
 * Heartbeat from a call participant.
 * Returns null (unknown call / not a participant), "ringing" or "active".
 */
export const refreshVoiceCall = async (callId, userId) => {
    const call = await getVoiceCall(callId);

    if (!call) return null;

    const result = Number(
        await redisClient.eval(heartbeatScript, {
            keys: [
                callKey(callId),
                userCallKey(call.callerId),
                userCallKey(call.calleeId),
            ],
            arguments: [String(userId), String(ACTIVE_CALL_TTL_SECONDS)],
        })
    );

    if (result === 2) return "active";
    if (result === 1) return "ringing";

    return null;
};

/**
 * Claims calls whose ring timeout has passed.
 * Each call ID is returned to exactly one caller across all app instances.
 */
export const claimExpiredRingingCallIds = async (limit = 20) => {
    const ids = await redisClient.eval(claimExpiredScript, {
        keys: [RING_DEADLINES_KEY],
        arguments: [String(limit)],
    });

    return Array.isArray(ids) ? ids.map(String) : [];
};
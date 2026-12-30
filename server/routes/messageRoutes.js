import express from "express";
import Message from "../models/Message.js";
import Chat from "../models/Chat.js";
import AllPost from "../models/Allposts.js";
import verifyToken from "../middlewares/authMiddleware.js";
import mongoose from "mongoose";
import redisClient from "../config/redis.js";
import { encryptMessageText, decryptMessageDoc } from "../utils/messageCrypto.js";

const router = express.Router();
const CHAT_CACHE_LIMIT = 30;

// ====================================================
// HELPER: Verify user is a valid participant in chat
// ====================================================
async function verifyChatParticipant(chatId, userId) {
  if (!mongoose.isValidObjectId(chatId)) return null;

  return Chat.findOne({
    _id: chatId,
    participants: userId,
    status: { $ne: "declined" },
  })
    .select("_id participants status requestedBy")
    .lean();
}

// ====================================================
// HELPER: Check if user is allowed to send in chat
// ====================================================
function canUserSendInChat(chat, userId) {
  if (!chat || !["pending", "accepted"].includes(chat.status)) {
    return { allowed: false, message: "Chat is not available" };
  }

  if (
    chat.status === "pending" &&
    chat.requestedBy?.toString() !== userId.toString()
  ) {
    return {
      allowed: false,
      message: "Accept the chat request before replying",
    };
  }

  return { allowed: true };
}

// ====================================================
// POST /api/messages/ — Send a message
// ====================================================
router.post("/", verifyToken, async (req, res) => {
  try {
    const senderId = req.user.id;
    const { chatId, text } = req.body;

    const chat = await verifyChatParticipant(chatId, senderId);
    if (!chat) {
      return res.status(403).json({ message: "Unauthorized access to chat" });
    }

    const permission = canUserSendInChat(chat, senderId);
    if (!permission.allowed) {
      return res.status(403).json({ message: permission.message });
    }

    const receiverId = chat.participants
      .map((id) => id.toString())
      .find((id) => id !== senderId.toString());

    if (!receiverId) {
      return res.status(400).json({ message: "Invalid chat participants" });
    }

    const normalizedText = typeof text === "string" ? text.trim() : "";
    if (!normalizedText) {
      return res.status(400).json({ message: "Message cannot be empty" });
    }

    const encrypted = encryptMessageText(normalizedText);

    const message = await Message.create({
      chatId: chat._id,
      senderId,
      receiverId,
      text: encrypted.text,
      encryption: encrypted.encryption,
      seen: false,
    });

    await redisClient.del(`chat:messages:${chat._id}`).catch((err) => {
      console.error("Redis cache invalidation error:", err);
    });

    return res.status(201).json(decryptMessageDoc(message.toObject()));
  } catch (err) {
    console.error("Send message error:", err);
    return res.status(500).json({ message: "Failed to send message" });
  }
});

// ====================================================
// GET /api/messages/unread-counts
// ====================================================
router.get("/unread-counts", verifyToken, async (req, res) => {
  try {
    const userId = new mongoose.Types.ObjectId(req.user.id);

    const unread = await Message.aggregate([
      {
        $match: {
          receiverId: userId,
          seen: false,
        },
      },
      {
        $group: {
          _id: {
            chatId: "$chatId",
            senderId: "$senderId",
          },
          count: { $sum: 1 },
        },
      },
      {
        $lookup: {
          from: "chats",
          localField: "_id.chatId",
          foreignField: "_id",
          as: "chat",
        },
      },
      {
        $unwind: "$chat",
      },
      {
        $match: {
          "chat.status": { $ne: "declined" },
        },
      },
      {
        $group: {
          _id: "$_id.senderId",
          count: {
            $sum: "$count",
          },
        },
      },
    ]);

    return res.json(unread);
  } catch (err) {
    console.error("Unread count error:", err);
    return res.status(500).json({
      message: "Failed to fetch unread counts",
    });
  }
});

// ====================================================
// PUT /api/messages/seen/:chatId — Mark messages seen
// ====================================================

router.put("/seen/:chatId", verifyToken, async (req, res) => {
  try {
    const userId = req.user.id;
    const { chatId } = req.params;

    // 1. Verify authenticated user belongs to this chat.
    const chat = await verifyChatParticipant(chatId, userId);

    if (!chat) {
      return res.status(403).json({
        message: "Unauthorized access to chat",
      });
    }

    // 2. Resolve the other participant from the database.
    const otherParticipantId = chat.participants
      .map((id) => id.toString())
      .find((id) => id !== userId.toString());

    if (!otherParticipantId) {
      return res.status(400).json({
        message: "Invalid chat participants",
      });
    }

    // 3. Find the newest unread message actually addressed to this user.
    const latestUnreadMessage = await Message.findOne({
      chatId,
      receiverId: userId,
      senderId: otherParticipantId,
      seen: false,
      messageType: { $ne: "call" },
    })
      .sort({ createdAt: -1, _id: -1 })
      .select("_id createdAt")
      .lean();

    // Idempotent: nothing to update or notify.
    if (!latestUnreadMessage) {
      return res.json({
        success: true,
        modifiedCount: 0,
      });
    }

    const seenAt = new Date();

    // 4. Mark incoming messages up to the identified cursor as seen.
    // The cursor prevents a concurrently arriving newer message from
    // being incorrectly included in this read operation.
    const result = await Message.updateMany(
      {
        chatId,
        receiverId: userId,
        senderId: otherParticipantId,
        seen: false,
        messageType: { $ne: "call" },
        $or: [
          {
            createdAt: { $lt: latestUnreadMessage.createdAt },
          },
          {
            createdAt: latestUnreadMessage.createdAt,
            _id: { $lte: latestUnreadMessage._id },
          },
        ],
      },
      {
        $set: {
          seen: true,
          seenAt,
        },
      }
    );

    // 5. Notify the sender only when records actually changed.
    if (result.modifiedCount > 0) {
      // Invalidate cached messages so future fetches retrieve updated read receipts.
      await redisClient.del(`chat:messages:${chat._id}`).catch((err) => {
        console.error("[READ RECEIPTS] Redis cache invalidation error:", err);
      });

      const io = req.app.get("io");

      if (io) {
        io.to(`user-${otherParticipantId}`).emit("messages-seen", {
          chatId: chat._id.toString(),
          readerId: userId.toString(),
          throughMessageId: latestUnreadMessage._id.toString(),
          throughCreatedAt: latestUnreadMessage.createdAt,
          seenAt: seenAt.toISOString(),
        });
      } else {
        console.error(
          "[READ RECEIPTS] Socket.IO instance unavailable"
        );
      }
    }

    return res.json({
      success: true,
      modifiedCount: result.modifiedCount,
    });
  } catch (err) {
    console.error("Mark seen error:", err);

    return res.status(500).json({
      message: "Failed to mark messages as seen",
    });
  }
});


// ====================================================
// GET /api/messages/:chatId — Paginated chat history
// ====================================================
router.get("/:chatId", verifyToken, async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.id;

    // Security: verify user is a participant before touching Redis or MongoDB
    const chat = await verifyChatParticipant(chatId, userId);
    if (!chat) {
      return res.status(403).json({ message: "Unauthorized access to chat" });
    }

    const limit = Math.min(
      Math.max(parseInt(req.query.limit, 10) || CHAT_CACHE_LIMIT, 1),
      50
    );

    const before = req.query.before;
    const cacheKey = `chat:messages:${chatId}`;

    // ====================================================
    // FIRST PAGE -> Try Redis Cache (stored encrypted)
    // ====================================================
    if (!before && limit === CHAT_CACHE_LIMIT) {
      const totalMessages = await redisClient.lLen(cacheKey);

      if (totalMessages > 0) {
        const start = Math.max(0, totalMessages - (CHAT_CACHE_LIMIT + 1));
        const end = totalMessages - 1;

        const cached = await redisClient.lRange(cacheKey, start, end);

        if (cached.length > 0) {
          const hasMore = cached.length > CHAT_CACHE_LIMIT;

          if (hasMore) {
            cached.shift();
          }

          const messages = cached.map((msg) =>
            decryptMessageDoc(JSON.parse(msg))
          );

          const oldest = messages[0];
          const nextCursor = oldest
            ? Buffer.from(
              JSON.stringify({
                createdAt: oldest.createdAt,
                _id: oldest._id,
              })
            ).toString("base64")
            : null;

          return res.json({
            messages,
            hasMore,
            nextCursor,
          });
        }
      }
    }

    // ====================================================
    // MongoDB Query
    // ====================================================
    const query = { chatId };

    if (before) {
      let cursor;

      try {
        cursor = JSON.parse(Buffer.from(before, "base64").toString("utf8"));
      } catch {
        return res.status(400).json({ message: "Invalid cursor" });
      }

      const cursorDate = new Date(cursor.createdAt);
      if (
        Number.isNaN(cursorDate.getTime()) ||
        !mongoose.isValidObjectId(cursor._id)
      ) {
        return res.status(400).json({ message: "Invalid cursor values" });
      }

      query.$or = [
        {
          createdAt: { $lt: cursorDate },
        },
        {
          createdAt: cursorDate,
          _id: { $lt: new mongoose.Types.ObjectId(cursor._id) },
        },
      ];
    }

    const messages = await Message.find(query)
      .select(
        "senderId receiverId text encryption mediaUrl mediaKey mediaType messageType sharedPostId call replyTo seen seenAt createdAt"
      )
      .sort({
        createdAt: -1,
        _id: -1,
      })
      .limit(limit + 1)
      .lean();

    // Keep encrypted documents for Redis cache
    const cacheMessages = [...messages];

    const hasMore = messages.length > limit;
    if (hasMore) {
      messages.pop();
    }

    messages.reverse();

    const oldest = messages[0];
    const nextCursor = oldest
      ? Buffer.from(
        JSON.stringify({
          createdAt: oldest.createdAt,
          _id: oldest._id,
        })
      ).toString("base64")
      : null;

    // ====================================================
    // Refresh Redis Cache (ONLY first page, stored encrypted)
    // ====================================================
    if (!before && limit === CHAT_CACHE_LIMIT && cacheMessages.length > 0) {
      const pipeline = redisClient.multi();
      pipeline.del(cacheKey);

      for (const message of cacheMessages.reverse()) {
        pipeline.rPush(cacheKey, JSON.stringify(message));
      }
      pipeline.expire(cacheKey, 60 * 60 * 6);

      await pipeline.exec();
    }

    return res.json({
      messages: messages.map(decryptMessageDoc),
      hasMore,
      nextCursor,
    });
  } catch (err) {
    console.error("Fetch messages error:", err);
    return res.status(500).json({
      message: "Failed to fetch messages",
    });
  }
});

// ====================================================
// POST /api/messages/share-post — Share a post in chat
// ====================================================
router.post("/share-post", verifyToken, async (req, res) => {
  try {
    const senderId = req.user.id;
    const { chatId, postId } = req.body;

    if (!mongoose.isValidObjectId(postId)) {
      return res.status(400).json({ message: "Invalid post ID" });
    }

    const chat = await verifyChatParticipant(chatId, senderId);
    if (!chat) {
      return res.status(403).json({ message: "Unauthorized access to chat" });
    }

    const permission = canUserSendInChat(chat, senderId);
    if (!permission.allowed) {
      return res.status(403).json({ message: permission.message });
    }

    const post = await AllPost.findById(postId).select("_id").lean();
    if (!post) {
      return res.status(404).json({ message: "Post not found" });
    }

    const receiverId = chat.participants
      .map((id) => id.toString())
      .find((id) => id !== senderId.toString());

    if (!receiverId) {
      return res.status(400).json({ message: "Invalid chat participants" });
    }

    const message = await Message.create({
      chatId: chat._id,
      senderId,
      receiverId,
      messageType: "post",
      sharedPostId: post._id,
    });

    await redisClient.del(`chat:messages:${chat._id}`).catch((err) => {
      console.error("Redis cache invalidation error:", err);
    });

    return res.status(201).json(message);
  } catch (err) {
    console.error("Share post error:", err);
    return res.status(500).json({ error: "Failed to share post" });
  }
});

export default router;
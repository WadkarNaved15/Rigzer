import express from "express";
import mongoose from "mongoose";
import dotenv from "dotenv";
import cors from "cors";
import cookieParser from "cookie-parser";
import session from "express-session";
import { RedisStore } from "connect-redis";
import dns from "dns";
import passport from "passport";
import "./passportConfig.js";
import http from "http";
import { DeleteObjectCommand } from "@aws-sdk/client-s3";
import s3 from "./s3.js";
import { Server } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import { createClient } from "redis";
import GameSession from "./models/GameSession.js";
import fetch from "node-fetch";
import { releaseInstance } from "./services/instanceAllocator.js";
import { sessionStreams } from "./services/sessionStream.js";
import { initializeSessionPubSub } from "./services/sessionPubSub.js";
import { initGeoService } from "./services/geoService.js";
import {
  startVoiceCallLifecycle,
  stopVoiceCallLifecycle,
} from "./services/voiceCallLifecycle.js";
import { sendEventToQueue } from "./utils/sendEventToQueue.js";
import {
  encryptMessageText,
  buildEncryptedReplyPreview,
  decryptMessageDoc,
} from "./utils/messageCrypto.js";
import { initMessageEncryption } from "./utils/messageKeyManager.js";
import cacheService from "./services/cacheService.js";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import jwt from "jsonwebtoken";
import crypto from "crypto";

// ✅ Import your existing Redis client
import redisClient from "./config/redis.js";
import startCleanupWorker from "./services/sessionCleanupWorker.js";

// ROUTES
import User from "./models/User.js";
import Session from "./models/Session.js";
import AllPost from "./models/Allposts.js";
import modelUploadRouter from "./routes/compression.js";
import internalNotificationRoutes from "./routes/internalNotification.js";
import chatMediaUpload from "./routes/chatMediaUpload.js";
import deviceMiddleware from "./middlewares/deviceMiddleware.js";
import ArticleRoutes from "./routes/articlesRoutes.js";
import allPostRoutes from "./routes/allPosts.js";
import gameStatus from "./routes/gameStatus.js";
import authRoutes from "./routes/auth.js";
import adRoutes from "./routes/adRoutes.js";
import prerollAdRoutes from "./routes/prerollAd.js";
import postRoutes from "./routes/postRoutes.js";
import pocketFetchRoutes from "./routes/pocketRoutes.js";
import uploadRoutes from "./routes/uploadRoutes.js";
import meRoutes from "./routes/me.js";
import chatRoutes from "./routes/chatRoutes.js";
import Chat from "./models/Chat.js";
import chatRequestRoutes from "./routes/chatRequestRoutes.js";
import messageRoutes from "./routes/messageRoutes.js";
import feedBackRoutes from "./routes/feedback.js";
import homeFeedbackRoutes from "./routes/feedbackRoutes.js";
import gameFeedbackRoutes from "./routes/gameFeedbackRoutes.js";
import streamFeedbackRoutes from "./routes/streamFeedback.js";
import commentRoutes from "./routes/comment.js";
import gameRoutes from "./routes/gameRoutes.js";
import interactionRoutes from "./routes/interactions.js";
import gameZip from "./routes/game.js";
import devlogsRoutes from "./routes/devlogs.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import likesRoutes from "./routes/likes.js";
import userRoutes from "./routes/userRoutes.js";
import voiceCallRoutes from "./routes/voiceCallRoutes.js";
import metadataRoutes from "./routes/metadata.js";
import gameFetch from "./routes/gameFetch.js";
import recommendationRoutes from "./routes/recommendation.js";
import wishListRoutes from "./routes/wishListRoutes.js";
import Message from "./models/Message.js";
import searchRoutes from "./routes/searchRoutes.js";
import followRoutes from "./routes/followRoutes.js";
import canvasRoutes from "./routes/canvasRoutes.js";
import sessionRoutes from "./routes/sessions.js";
import internalRoutes from "./routes/internal.js";
import pocketRoutes from "./routes/pocket.js";
import creatorAnalyticsRoutes from "./routes/CreatorAnalytics.js";
import analyticsRoutes from "./routes/analytics.js";
import gamePostRoutes from "./routes/gamePosts.js";

import streamProxyRouter, { handleWsUpgrade } from "./routes/streamProxy.js";
import adminCreditsRoutes from "./routes/adminCredits.js";
import adminSessionRouter from "./routes/adminSessionMonitoring.js";
import adminIntelligenceRouter from "./routes/adminIntelligence.js";
import AdminSponsoredGamesRouter from "./routes/adminSponsoredGames.js";

import RazorpayWebhookRouter from "./routes/razorpayWebhook.js";

import adminRouter from "./routes/admin.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const LOG_DIR = path.join(__dirname, "logs");

fs.mkdirSync(LOG_DIR, { recursive: true });

// Async, buffered logging. The previous appendFileSync call blocked the
// whole event loop (sockets, HTTP, calls) on every log line.
const MAX_LOG_BUFFER_BYTES = 8 * 1024 * 1024;

let currentLogDate = null;
let logStream = null;

function getLogStream() {
  const date = new Date().toISOString().slice(0, 10);

  if (date !== currentLogDate) {
    const previousStream = logStream;

    currentLogDate = date;
    logStream = fs.createWriteStream(
      path.join(LOG_DIR, `backend-${date}.log`),
      { flags: "a" }
    );

    logStream.on("error", (error) => {
      process.stderr.write(`[LOGGER ERROR] ${error.message}\n`);
    });

    previousStream?.end();
  }

  return logStream;
}

function formatLogArgument(arg) {
  if (typeof arg === "string") {
    return arg;
  }

  if (arg instanceof Error) {
    return arg.stack || arg.message;
  }

  try {
    return JSON.stringify(arg, null, 2);
  } catch {
    return String(arg);
  }
}

function writeToLogFile(level, args) {
  try {
    const stream = getLogStream();

    // If the disk can't keep up, drop lines instead of growing memory forever.
    if (stream.writableLength > MAX_LOG_BUFFER_BYTES) {
      return;
    }

    const timestamp = new Date().toISOString();
    const message = args.map(formatLogArgument).join(" ");
    const instanceId = process.env.INSTANCE_ID || "unknown-instance";

    stream.write(
      `[${timestamp}] [${level}] [instance=${instanceId}] ${message}\n`
    );
  } catch (error) {
    process.stderr.write(`[LOGGER ERROR] ${error.message}\n`);
  }
}

const originalConsoleLog = console.log;
const originalConsoleWarn = console.warn;
const originalConsoleError = console.error;

console.log = (...args) => {
  originalConsoleLog(...args);
  writeToLogFile("INFO", args);
};

console.warn = (...args) => {
  originalConsoleWarn(...args);
  writeToLogFile("WARN", args);
};

console.error = (...args) => {
  originalConsoleError(...args);
  writeToLogFile("ERROR", args);
};

console.log(`File logging initialized: ${LOG_DIR}`);

const app = express();
const PORT = process.env.PORT || 5000;

// ============================================
// REDIS CLIENT SETUP
// ============================================
const redisIoPubClient = createClient({
  username: "default",
  password: process.env.REDIS_PASSWORD,
  socket: {
    host: process.env.REDIS_HOST,
    port: process.env.REDIS_PORT,
    tls: false,
  },
});

const redisIoSubClient = createClient({
  username: "default",
  password: process.env.REDIS_PASSWORD,
  socket: {
    host: process.env.REDIS_HOST,
    port: process.env.REDIS_PORT,
    tls: false,
  },
});

redisIoPubClient.on("error", (err) =>
  console.error("❌ Redis IO Pub Client Error:", err)
);
redisIoSubClient.on("error", (err) =>
  console.error("❌ Redis IO Sub Client Error:", err)
);

// ============================================
// SOCKET RATE LIMITER (Redis-backed)
// ============================================
const MAX_PLAINTEXT_MESSAGE_LENGTH = 3500;

async function checkSocketRateLimit(userId, action, maxRequests, windowSeconds) {
  try {
    const key = `ratelimit:socket:${action}:${userId}`;
    const count = await redisClient.incr(key);

    if (count === 1) {
      await redisClient.expire(key, windowSeconds);
    }

    return count <= maxRequests;
  } catch (err) {
    console.error("Socket rate limit check failed:", err);
    // Fail open so chat stays usable if Redis has a transient hiccup
    return true;
  }
}

// ============================================
// MIDDLEWARE
// ============================================

app.use(async (req, res, next) => {
  const host = req.headers.host?.split(":")[0].toLowerCase();

  const streamDomain = process.env.STREAM_DOMAIN?.toLowerCase();

  if (!streamDomain) {
    console.error("[STREAM] STREAM_DOMAIN is not configured");
    return next();
  }

  const suffix = `.${streamDomain}`;

  // Not a stream subdomain
  if (!host?.endsWith(suffix)) {
    return next();
  }

  // Extract token
  const token = host.slice(0, -suffix.length);

  // Make sure only one subdomain exists
  if (!token || token.includes(".")) {
    return res.sendStatus(404);
  }

  try {
    const stream = await cacheService.get(`stream:${token}`);

    if (!stream) {
      console.log(`[STREAM] Invalid token: ${token}`);
      return res.redirect(302, process.env.FRONTEND_URL);
    }

    const session = await GameSession.findById(stream.sessionId)
      .select("status")
      .lean();

    if (
      !session ||
      !["allocation_ready", "starting", "running"].includes(session.status)
    ) {
      console.log(`[STREAM] Invalid session for token ${token}`);

      return res.redirect(302, process.env.FRONTEND_URL);
    }

    return streamProxyRouter(req, res, next);
  } catch (err) {
    console.error("[STREAM] Validation error:", err);

    return res.redirect(302, process.env.FRONTEND_URL);
  }
});

// EXPRESS CORS
const isProduction = process.env.NODE_ENV === "production";

const corsWhitelist = isProduction
  ? [
    "https://www.rigzer.com",
    "https://rigzer.com",
    "https://stream.rigzer.com",
    /^https:\/\/.*\.stream\.rigzer\.com$/,
    process.env.FRONTEND_URL,
  ].filter(Boolean)
  : [
    "http://localhost:5173",
    "https://localhost:5173",

    // Your development frontend
    process.env.FRONTEND_URL,

    // Dev stream domain
    "https://dev-stream.rigzer.com",
    /^https:\/\/.*\.dev-stream\.rigzer\.com$/,
  ].filter(Boolean);

function isAllowedOrigin(origin) {
  if (!origin) return false;

  return corsWhitelist.some((entry) => {
    if (typeof entry === "string") {
      return entry === origin;
    }

    return entry.test(origin);
  });
}

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) {
        return callback(null, true);
      }

      const allowed = corsWhitelist.some((entry) => {
        if (typeof entry === "string") {
          return entry === origin;
        }

        return entry.test(origin);
      });

      if (allowed) {
        return callback(null, true);
      }

      console.warn(
        `[CORS] Blocked origin: ${origin} | Environment: ${process.env.NODE_ENV}`
      );

      return callback(new Error("Not allowed by CORS"));
    },

    credentials: true,
  })
);

app.use("/api/webhooks", RazorpayWebhookRouter);

app.set("trust proxy", 1);
app.use(express.json({ limit: "200mb" }));
app.use(express.urlencoded({ extended: true, limit: "200mb" }));

app.use(cookieParser());
app.use(deviceMiddleware);

// ============================================
// EXPRESS SESSION STORE (Redis-backed)
// ============================================
const redisStore = new RedisStore({ client: redisClient });

app.use(
  session({
    store: redisStore,
    secret: process.env.JWT_SECRET,
    resave: false,
    saveUninitialized: true,
    cookie: {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      maxAge: 24 * 60 * 60 * 1000,
      sameSite: "lax",
    },
  })
);

app.use(passport.initialize());
app.use(passport.session());

// ============================================
// ROUTES
// ============================================
app.use("/api/auth", authRoutes);
app.use("/api/likes", likesRoutes);
app.use("/api/posts", postRoutes);
app.use("/api/users", userRoutes);
app.use("/api/devlogs", devlogsRoutes);
app.use("/api/follow", followRoutes);
app.use("/api/chat", chatRoutes);
app.use("/api/chat-requests", chatRequestRoutes);
app.use("/api/voice-calls", voiceCallRoutes);
app.use("/api/articles", ArticleRoutes);
app.use("/api/allposts", allPostRoutes);
app.use("/api/messages", messageRoutes);
app.use("/api/me", meRoutes);
app.use("/api/game", gameStatus);
app.use("/uploads", express.static("uploads"));
app.use("/api/ads", adRoutes);
app.use("/api/prerollads", prerollAdRoutes);
app.use("/api/upload", uploadRoutes);
app.use("/api/media/upload", chatMediaUpload);
app.use("/api/wishlist", wishListRoutes);
app.use("/api/gameRoutes", gameRoutes);
app.use("/api/fetchpockets", pocketFetchRoutes);
app.use("/api/feedback", feedBackRoutes);
app.use("/api/v1/feedback", homeFeedbackRoutes);
app.use("/api/game-feedback", gameFeedbackRoutes);
app.use("/api/stream-feedback", streamFeedbackRoutes);
app.use("/api/recommend", recommendationRoutes);
app.use("/api/compression", modelUploadRouter);
app.use("/api/gameupload", gameZip);
app.use("/api/notifications", notificationRoutes);
app.use("/api/games", gameFetch);
app.use("/api/metadata", metadataRoutes);
app.use("/api/comments", commentRoutes);
app.use("/api/search", searchRoutes);
app.use("/api/canvas", canvasRoutes);
app.use("/api/sessions", sessionRoutes);
app.use("/api/internal", internalRoutes);
app.use("/api/pockets", pocketRoutes);
app.use("/api/creatorAnalytics", creatorAnalyticsRoutes);
app.use("/api/analytics", analyticsRoutes);
app.use("/api/gamePosts", gamePostRoutes);

// Admin routes (protected by your isAdmin middleware)
app.use("/api/admin", adminRouter);
app.use("/api/admin/credits", adminCreditsRoutes);
app.use("/api/admin/sessionMonitoring", adminSessionRouter);
app.use("/api/admin/intelligence", adminIntelligenceRouter);
app.use("/api/admin/sponsored-games", AdminSponsoredGamesRouter);

app.get("/health", async (req, res) => {
  const mongoHealthy = mongoose.connection.readyState === 1;
  let redisHealthy = false;

  try {
    await redisClient.ping();
    redisHealthy = true;
  } catch (err) {
    console.error("Redis health check failed:", err);
  }

  if (!mongoHealthy || !redisHealthy) {
    return res.status(500).json({
      status: "unhealthy",
      mongo: mongoHealthy ? "healthy" : "unhealthy",
      redis: redisHealthy ? "healthy" : "unhealthy",
    });
  }

  res.status(200).json({
    status: "healthy",
    mongo: "healthy",
    redis: "healthy",
  });
});

app.get("/stream-speed-test", (req, res) => {
  try {
    const bytes = Math.min(
      parseInt(req.query.bytes || "1048576", 10),
      5 * 1024 * 1024
    );

    const payload = Buffer.alloc(bytes, "a");

    res.set({
      "Content-Type": "application/octet-stream",
      "Content-Length": payload.length,
      "Cache-Control": "no-store, no-cache, must-revalidate, proxy-revalidate",
      Pragma: "no-cache",
      Expires: "0",
    });

    return res.status(200).send(payload);
  } catch (err) {
    console.error("stream-speed-test error:", err);
    return res.status(500).json({ message: "Speed test failed" });
  }
});

// ============================================
// HTTP SERVER & SOCKET.IO
// ============================================
const server = http.createServer(app);

server.on("upgrade", (req, socket, head) => {
  const host = req.headers.host?.split(":")[0].toLowerCase();

  const streamDomain = process.env.STREAM_DOMAIN?.toLowerCase();

  if (streamDomain && host?.endsWith(`.${streamDomain}`)) {
    handleWsUpgrade(req, socket, head);
  }
});

// SOCKET.IO (Real-Time Chat) with Redis Adapter
const io = new Server(server, {
  cors: {
    origin: corsWhitelist,
    credentials: true,
  },
});

app.set("io", io);

// ============================================
// SOCKET.IO AUTHENTICATION
// ============================================

function parseCookies(cookieHeader = "") {
  const cookies = {};

  for (const part of cookieHeader.split(";")) {
    const separatorIndex = part.indexOf("=");

    if (separatorIndex === -1) continue;

    const name = part.slice(0, separatorIndex).trim();
    const value = part.slice(separatorIndex + 1).trim();

    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }

  return cookies;
}

io.use(async (socket, next) => {
  try {
    const origin = socket.handshake.headers.origin;

    if (!isAllowedOrigin(origin)) {
      return next(new Error("Origin not allowed"));
    }

    const cookies = parseCookies(socket.handshake.headers.cookie || "");

    const token = cookies.token;
    const deviceId = cookies.device_id;

    if (!token || !deviceId) {
      return next(new Error("Authentication required"));
    }

    let decoded;

    try {
      decoded = jwt.verify(token, process.env.ACCESS_TOKEN_SECRET);
    } catch {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    }

    if (!decoded?.id || !mongoose.isValidObjectId(decoded.id)) {
      return next(new Error("Invalid authentication token"));
    }

    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");

    const session = await Session.findOne({
      tokenHash,
      deviceId,
      userId: decoded.id,
    });

    if (!session) {
      return next(new Error("Session expired"));
    }

    const user = await User.findById(decoded.id)
      .select("_id username avatar")
      .lean();

    if (!user) {
      return next(new Error("User not found"));
    }

    socket.data.userId = user._id.toString();

    Session.updateOne(
      { _id: session._id },
      { $set: { lastUsed: new Date() } }
    ).catch((err) => {
      console.error("Socket session update failed:", err);
    });

    next();
  } catch (err) {
    console.error("Socket authentication failed:", err.message);
    next(new Error("Authentication failed"));
  }
});

// Attach Redis adapter to Socket.IO
io.adapter(createAdapter(redisIoPubClient, redisIoSubClient));

app.use("/api/internal-notify", internalNotificationRoutes(io));

// ============================================
// SOCKET.IO EVENT HANDLERS
// ============================================
io.on("connection", (socket) => {
  const userId = socket.data.userId;

  socket.join(`user-${userId}`);

  const registerPresence = async () => {
    try {
      await redisClient.sAdd("online-users", userId);

      const onlineUsers = await redisClient.sMembers("online-users");

      io.emit("user-online", userId);
      socket.emit("online-users", onlineUsers);
    } catch (err) {
      console.error("Error adding user to presence:", err);
    }
  };

  registerPresence();

  // ============================================
  // SECURE CHAT ROOM JOIN
  // ============================================

  socket.on("join_chat", async (chatId, ack) => {
    try {
      if (!mongoose.isValidObjectId(chatId)) {
        return ack?.({
          success: false,
          message: "Invalid chat ID",
        });
      }

      const chat = await Chat.findOne({
        _id: chatId,
        participants: userId,
      })
        .select("_id status")
        .lean();

      if (!chat || chat.status === "declined") {
        return ack?.({
          success: false,
          message: "You are not authorized to join this chat",
        });
      }

      socket.join(chat._id.toString());

      ack?.({
        success: true,
        chatId: chat._id.toString(),
      });
    } catch (err) {
      console.error("join_chat error:", err);

      ack?.({
        success: false,
        message: "Unable to join chat",
      });
    }
  });

  socket.on("leave_chat", (chatId) => {
    if (!mongoose.isValidObjectId(chatId)) return;

    socket.leave(chatId.toString());
  });


  // ============================================
  // SECURE TYPING INDICATORS
  // ============================================

  const getTypingRecipient = async (chatId) => {
    if (
      typeof chatId !== "string" ||
      !mongoose.isValidObjectId(chatId)
    ) {
      return null;
    }

    const chat = await Chat.findOne({
      _id: chatId,
      participants: userId,
    })
      .select("_id participants status")
      .lean();

    if (!chat || chat.status === "declined") {
      return null;
    }

    const participantIds = chat.participants.map((id) =>
      id.toString()
    );

    if (!participantIds.includes(userId)) {
      return null;
    }

    const recipientId = participantIds.find(
      (id) => id !== userId
    );

    if (!recipientId) {
      return null;
    }

    return {
      chatId: chat._id.toString(),
      recipientId,
    };
  };

  socket.on("chat:typing", async (data) => {
    try {
      if (!data || typeof data !== "object") return;

      const withinLimit = await checkSocketRateLimit(
        userId,
        "chat_typing",
        15,
        10
      );

      if (!withinLimit) return;

      const target = await getTypingRecipient(data.chatId);

      if (!target) return;

      io.to(`user-${target.recipientId}`).emit(
        "chat:user-typing",
        {
          chatId: target.chatId,
          userId,
        }
      );
    } catch (err) {
      console.error("Chat typing event error:", err);
    }
  });

  socket.on("chat:stop-typing", async (data) => {
    try {
      if (!data || typeof data !== "object") return;

      const withinLimit = await checkSocketRateLimit(
        userId,
        "chat_stop_typing",
        20,
        10
      );

      if (!withinLimit) return;

      const target = await getTypingRecipient(data.chatId);

      if (!target) return;

      io.to(`user-${target.recipientId}`).emit(
        "chat:user-stop-typing",
        {
          chatId: target.chatId,
          userId,
        }
      );
    } catch (err) {
      console.error("Chat stop-typing event error:", err);
    }
  });


  // ============================================
  // SECURE POST SHARING
  // ============================================

  socket.on("send_post", async (data, ack) => {
    const userId = socket.data.userId;

    const respond = (result) => {
      if (typeof ack === "function") {
        ack(result);
      }
    };

    try {
      const withinLimit = await checkSocketRateLimit(
        userId,
        "send_post",
        15,
        10
      );

      if (!withinLimit) {
        return respond({
          success: false,
          message: "You are sharing posts too quickly. Please slow down.",
        });
      }

      if (!data || typeof data !== "object") {
        return respond({
          success: false,
          message: "Invalid request",
        });
      }

      const {
        chatId,
        receiverId: requestedReceiverId,
        postId,
        tempId,
      } = data;

      if (!mongoose.isValidObjectId(postId)) {
        return respond({
          success: false,
          message: "Invalid post",
        });
      }

      const post = await AllPost.findById(postId)
        .select("_id user type")
        .lean();

      if (!post) {
        return respond({
          success: false,
          message: "Post not found",
        });
      }

      let chat;
      let isNewChat = false;

      if (chatId) {
        if (!mongoose.isValidObjectId(chatId)) {
          return respond({
            success: false,
            message: "Invalid chat ID",
          });
        }

        chat = await Chat.findOne({
          _id: chatId,
          participants: userId,
        }).lean();

        if (!chat) {
          return respond({
            success: false,
            message: "Chat not found or unauthorized",
          });
        }
      } else {
        if (
          !mongoose.isValidObjectId(requestedReceiverId) ||
          requestedReceiverId === userId
        ) {
          return respond({
            success: false,
            message: "Invalid receiver",
          });
        }

        const participants = [userId, requestedReceiverId].sort();
        const chatKey = participants.join("_");

        chat = await Chat.findOne({ chatKey }).lean();

        if (!chat) {
          try {
            chat = await Chat.create({
              participants,
              chatKey,
              requestedBy: userId,
              status: "pending",
            });

            isNewChat = true;
          } catch (err) {
            if (err.code !== 11000) {
              throw err;
            }

            chat = await Chat.findOne({ chatKey }).lean();
          }
        }
      }

      if (!chat) {
        return respond({
          success: false,
          message: "Unable to find or create chat",
        });
      }

      const participantIds = chat.participants.map((id) => id.toString());

      if (!participantIds.includes(userId)) {
        return respond({
          success: false,
          message: "Unauthorized chat access",
        });
      }

      if (chat.status === "declined") {
        return respond({
          success: false,
          message: "This chat request was declined",
        });
      }

      if (
        chat.status === "pending" &&
        chat.requestedBy?.toString() !== userId
      ) {
        return respond({
          success: false,
          message: "Accept the chat request before replying",
        });
      }

      if (!["pending", "accepted"].includes(chat.status)) {
        return respond({
          success: false,
          message: "Chat is not available",
        });
      }

      const finalReceiverId = participantIds.find((id) => id !== userId);

      if (!finalReceiverId) {
        return respond({
          success: false,
          message: "Invalid chat participants",
        });
      }

      const finalChatId = chat._id.toString();

      const message = await Message.create({
        chatId: finalChatId,
        senderId: userId,
        receiverId: finalReceiverId,
        messageType: "post",
        sharedPostId: post._id,
      });

      if (isNewChat) {
        try {
          await sendEventToQueue({
            type: "CHAT_REQUEST",
            actorId: userId,
            recipientId: finalReceiverId,
            chatId: finalChatId,
            createdAt: new Date(),
          });
        } catch (err) {
          console.error("Post share chat request queue error:", err);
        }

        const sender = await User.findById(userId)
          .select("_id username avatar")
          .lean();

        if (sender) {
          io.to(`user-${finalReceiverId}`).emit("new-chat-request", {
            chatId: finalChatId,
            status: chat.status,
            requestedBy: userId,
            user: {
              id: sender._id,
              name: sender.username,
              avatar: sender.avatar || "",
            },
          });
        }
      }

      const messageData = {
        _id: message._id,
        tempId,
        chatId: finalChatId,
        senderId: userId,
        receiverId: finalReceiverId,
        messageType: "post",
        sharedPostId: post._id,
        createdAt: message.createdAt,
      };

      try {
        const cacheKey = `chat:messages:${finalChatId}`;
        const pipeline = redisClient.multi();

        pipeline.rPush(cacheKey, JSON.stringify(messageData));
        pipeline.lTrim(cacheKey, -31, -1);
        pipeline.expire(cacheKey, 60 * 60 * 6);

        await pipeline.exec();
      } catch (err) {
        console.error("Post share Redis cache update failed:", err);
      }

      io.to(finalChatId).emit("receive-message", messageData);

      try {
        const receiverOnline = await redisClient.sIsMember(
          "online-users",
          finalReceiverId
        );

        if (receiverOnline) {
          io.to(`user-${finalReceiverId}`).emit("new-unread-message", {
            senderId: userId,
            chatId: finalChatId,
          });
        }
      } catch (err) {
        console.error("Post share unread notification error:", err);
      }

      respond({
        success: true,
        chatId: finalChatId,
        messageId: message._id,
      });
    } catch (err) {
      console.error("send_post error:", err);

      respond({
        success: false,
        message: "Failed to share post",
      });
    }
  });

  // ============================================
  // NORMAL MESSAGE (Encrypted at rest + Rate limited)
  // ============================================

  socket.on("send-message", async (msg, ack) => {
    const userId = socket.data.userId;

    const respond = (data) => {
      if (typeof ack === "function") ack(data);
    };

    try {
      const withinLimit = await checkSocketRateLimit(
        userId,
        "send_message",
        20,
        10
      );

      if (!withinLimit) {
        return respond({
          success: false,
          message: "You are sending messages too quickly. Please slow down.",
        });
      }

      if (!msg || typeof msg !== "object") {
        return respond({
          success: false,
          message: "Invalid message",
        });
      }

      const {
        chatId,
        receiverId: requestedReceiverId,
        text,
        mediaUrl,
        mediaKey,
        mediaType,
        replyTo,
        tempId,
      } = msg;

      const normalizedText = typeof text === "string" ? text.trim() : "";

      if (!normalizedText && !mediaUrl) {
        return respond({
          success: false,
          message: "Message cannot be empty",
        });
      }

      if (normalizedText.length > MAX_PLAINTEXT_MESSAGE_LENGTH) {
        return respond({
          success: false,
          message: `Message cannot exceed ${MAX_PLAINTEXT_MESSAGE_LENGTH} characters`,
        });
      }

      let chat;
      let isNewChat = false;

      // ============================================
      // FIND OR CREATE CHAT
      // ============================================

      if (chatId) {
        if (!mongoose.isValidObjectId(chatId)) {
          return respond({
            success: false,
            message: "Invalid chat ID",
          });
        }

        chat = await Chat.findOne({
          _id: chatId,
          participants: userId,
        }).lean();

        if (!chat) {
          return respond({
            success: false,
            message: "Chat not found or unauthorized",
          });
        }
      } else {
        if (
          !mongoose.isValidObjectId(requestedReceiverId) ||
          requestedReceiverId === userId
        ) {
          return respond({
            success: false,
            message: "Invalid receiver",
          });
        }

        const participants = [userId, requestedReceiverId].sort();
        const chatKey = participants.join("_");

        chat = await Chat.findOne({ chatKey }).lean();

        if (!chat) {
          try {
            chat = await Chat.create({
              participants,
              chatKey,
              requestedBy: userId,
              status: "pending",
            });

            isNewChat = true;
          } catch (err) {
            if (err.code !== 11000) throw err;

            chat = await Chat.findOne({ chatKey }).lean();
          }
        }
      }

      if (!chat) {
        return respond({
          success: false,
          message: "Unable to find or create chat",
        });
      }

      // ============================================
      // VALIDATE CHAT STATUS AND PARTICIPANTS
      // ============================================

      const participantIds = chat.participants.map((id) => id.toString());

      if (!participantIds.includes(userId)) {
        return respond({
          success: false,
          message: "Unauthorized chat access",
        });
      }

      if (chat.status === "declined") {
        return respond({
          success: false,
          message: "This chat request was declined",
        });
      }

      if (
        chat.status === "pending" &&
        chat.requestedBy.toString() !== userId
      ) {
        return respond({
          success: false,
          message: "Accept the chat request before replying",
        });
      }

      if (!["pending", "accepted"].includes(chat.status)) {
        return respond({
          success: false,
          message: "Chat is not available",
        });
      }

      const receiverId = participantIds.find((id) => id !== userId);

      if (!receiverId) {
        return respond({
          success: false,
          message: "Invalid chat participants",
        });
      }

      const finalChatId = chat._id.toString();

      socket.join(finalChatId);

      // ============================================
      // VALIDATE MEDIA FIELDS
      // ============================================

      if (mediaUrl || mediaKey) {
        if (
          typeof mediaUrl !== "string" ||
          typeof mediaKey !== "string" ||
          !mediaUrl ||
          !mediaKey
        ) {
          return respond({
            success: false,
            message: "Invalid media attachment",
          });
        }

        const validImage = mediaKey.startsWith("media/images/");
        const validVideo = mediaKey.startsWith("media/videos/");

        if (!validImage && !validVideo) {
          return respond({
            success: false,
            message: "Invalid media key",
          });
        }

        const expectedMediaType = validImage ? "image" : "video";

        if (mediaType !== expectedMediaType) {
          return respond({
            success: false,
            message: "Invalid media type",
          });
        }

        const expectedUrl = `${process.env.GAMES_STORAGE_PRIVATE_CLOUDFRONT}/${mediaKey}`;

        if (mediaUrl !== expectedUrl) {
          return respond({
            success: false,
            message: "Invalid media URL",
          });
        }
      }

      // ============================================
      // VALIDATE REPLY
      // ============================================

      let resolvedReplyTo = null;

      if (replyTo?.messageId) {
        if (!mongoose.isValidObjectId(replyTo.messageId)) {
          return respond({
            success: false,
            message: "Invalid reply target",
          });
        }

        const repliedMessage = await Message.findOne({
          _id: replyTo.messageId,
          chatId: finalChatId,
        })
          .select("_id senderId text encryption messageType mediaType mediaUrl")
          .lean();

        if (!repliedMessage) {
          return respond({
            success: false,
            message: "Reply target not found",
          });
        }

        if (repliedMessage.messageType === "call") {
          return respond({
            success: false,
            message: "Call entries can't be replied to",
          });
        }

        // The preview is derived server-side from the replied-to message:
        // decrypted through the shared path (legacy or versioned) and
        // re-encrypted with the active key and a fresh IV.
        const replyPreview = buildEncryptedReplyPreview(repliedMessage);

        resolvedReplyTo = {
          messageId: repliedMessage._id,
          senderId: repliedMessage.senderId,
          text: replyPreview.text,
          encryption: replyPreview.encryption,
          messageType: repliedMessage.messageType || "text",
          mediaType: repliedMessage.mediaType || null,
          mediaUrl: repliedMessage.mediaUrl || null,
        };
      }

      // ============================================
      // SAVE ENCRYPTED MESSAGE
      // ============================================

      const encrypted = normalizedText
        ? encryptMessageText(normalizedText)
        : null;

      const message = await Message.create({
        chatId: finalChatId,
        senderId: userId,
        receiverId,
        text: encrypted?.text,
        encryption: encrypted?.encryption,
        mediaUrl: mediaUrl || undefined,
        mediaKey: mediaKey || undefined,
        mediaType: mediaType || null,
        messageType: mediaUrl ? "media" : "text",
        replyTo: resolvedReplyTo,
      });

      // ============================================
      // NEW CHAT REQUEST NOTIFICATION
      // ============================================

      if (isNewChat) {
        try {
          await sendEventToQueue({
            type: "CHAT_REQUEST",
            actorId: userId,
            recipientId: receiverId,
            chatId: finalChatId,
            createdAt: new Date(),
          });
        } catch (err) {
          console.error("Chat request queue error:", err);
        }

        const sender = await User.findById(userId)
          .select("_id username avatar")
          .lean();

        if (sender) {
          io.to(`user-${receiverId}`).emit("new-chat-request", {
            chatId: finalChatId,
            status: chat.status,
            requestedBy: userId,
            user: {
              id: sender._id,
              name: sender.username,
              avatar: sender.avatar || "",
            },
          });
        }
      }

      // ============================================
      // CACHE ENCRYPTED IN REDIS, EMIT DECRYPTED TO CLIENTS
      // ============================================

      // Same encrypted representation that MongoDB stores, including the
      // encryption metadata. Redis never holds plaintext.
      const storedMessage = message.toObject();

      const encryptedMessageData = {
        _id: message._id,
        tempId,
        chatId: finalChatId,
        senderId: userId,
        receiverId,
        text: storedMessage.text || "",
        encryption: storedMessage.encryption || null,
        mediaUrl: message.mediaUrl || null,
        mediaKey: message.mediaKey || null,
        mediaType: message.mediaType || null,
        messageType: message.messageType,
        replyTo: storedMessage.replyTo || null,
        createdAt: message.createdAt,
      };

      try {
        const cacheKey = `chat:messages:${finalChatId}`;
        const pipeline = redisClient.multi();

        pipeline.rPush(cacheKey, JSON.stringify(encryptedMessageData));
        pipeline.lTrim(cacheKey, -31, -1);
        pipeline.expire(cacheKey, 60 * 60 * 6);

        await pipeline.exec();
      } catch (err) {
        console.error("Redis chat cache update failed:", err);
      }

      const outgoingMessage = {
        ...decryptMessageDoc(encryptedMessageData),
        tempId: tempId || null,
      };


      io.to(finalChatId).emit("receive-message", outgoingMessage);

      // ============================================
      // UNREAD NOTIFICATION
      // ============================================

      const receiverOnline = await redisClient.sIsMember(
        "online-users",
        receiverId
      );

      if (receiverOnline) {
        io.to(`user-${receiverId}`).emit("new-unread-message", {
          senderId: userId,
          chatId: finalChatId,
        });
      }

      respond({
        success: true,
        chatId: finalChatId,
        messageId: message._id,
      });
    } catch (err) {
      console.error("send-message error:", err);

      respond({
        success: false,
        message: "Failed to send message",
      });
    }
  });

  // Deletion of message
  socket.on("delete-message", async ({ messageId }) => {
    try {
      if (!mongoose.isValidObjectId(messageId)) return;
      const message = await Message.findById(messageId);

      if (!message) return;

      // Call history entries are system records, not user messages.
      if (message.messageType === "call") return;

      // Security: only sender can delete
      if (message.senderId.toString() !== socket.data.userId) {
        console.log("Unauthorized delete attempt");
        return;
      }

      // Delete media from S3
      if (message.mediaKey) {
        await s3.send(
          new DeleteObjectCommand({
            Bucket: process.env.AWS_BUCKET_NAME,
            Key: message.mediaKey,
          })
        );
      }

      const chatId = message.chatId;

      await Message.findByIdAndDelete(messageId);

      // Invalidate Redis cache for this chat
      await redisClient.del(`chat:messages:${chatId}`);

      io.to(chatId.toString()).emit("message-deleted", {
        messageId,
        chatId,
      });

    } catch (err) {
      console.error("Delete message error:", err);
    }
  });

  // Disconnect
  socket.on("disconnect", async () => {
    const userId = socket.data.userId;
    if (!userId) return;

    try {
      const sockets = await io.in(`user-${userId}`).fetchSockets();

      if (sockets.length === 0) {
        await redisClient.sRem("online-users", userId);
        io.emit("user-offline", userId);
      }
    } catch (err) {
      console.error("Error on disconnect:", err);
    }

    console.log("Socket disconnected:", socket.id);
  });
});

// ============================================
// STARTUP & INITIALIZATION
// ============================================
(async () => {
  try {
    // Validate every message-encryption key before accepting traffic.
    // A missing/invalid active key aborts startup (caught below).
    const encryptionSummary = initMessageEncryption();
    console.log(
      `✅ Message encryption initialized (active key version ${encryptionSummary.activeKeyVersion}, ` +
      `key versions loaded: ${encryptionSummary.keyVersions.join(", ")}, ` +
      `legacy key ${encryptionSummary.legacyKeyConfigured ? "configured" : "NOT configured"})`
    );

    console.log("Ensuring Redis clients are connected...");

    if (!redisClient.isOpen) {
      console.log("Connecting main Redis client...");
    }

    if (!redisIoPubClient.isOpen) {
      await redisIoPubClient.connect();
      console.log("✅ Redis IO Pub Client connected");
    }

    if (!redisIoSubClient.isOpen) {
      await redisIoSubClient.connect();
      console.log("✅ Redis IO Sub Client connected");
    }

    dns.setServers(["1.1.1.1", "8.8.8.8"]);

    console.log("Connecting to MongoDB...");
    await mongoose.connect(process.env.MONGO_URI, {
      maxPoolSize: 20,
      minPoolSize: 5,
      serverSelectionTimeoutMS: 3000,
      socketTimeoutMS: 20000,
    });
    console.log("✅ MongoDB Connected");

    await initGeoService();

    await initializeSessionPubSub();
    console.log("✅ Session PubSub initialized");

    startCleanupWorker();

    server.listen(PORT, () => {
      console.log(
        `[Backend ${process.env.INSTANCE_ID || "default"}] 🚀 Server running on port ${PORT}`
      );
    });

    startVoiceCallLifecycle(io);

    process.on("SIGTERM", async () => {
      console.log("SIGTERM received, shutting down gracefully...");
      stopVoiceCallLifecycle();
      server.close();
      await mongoose.disconnect();
      await Promise.all([
        redisClient.quit(),
        redisIoPubClient.quit(),
        redisIoSubClient.quit(),
      ]).catch(() => { });
      process.exit(0);
    });
  } catch (err) {
    console.error("Startup failed:", err);
    process.exit(1);
  }
})();
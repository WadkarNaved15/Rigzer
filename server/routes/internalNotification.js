import express from "express";
import crypto from "crypto";
import mongoose from "mongoose";
import Notification from "../models/Notifications.js";

const router = express.Router();

// Constant-time comparison so the secret can't be guessed byte by byte.
const secretsMatch = (provided, expected) => {
  if (
    typeof provided !== "string" ||
    typeof expected !== "string" ||
    !expected
  ) {
    return false;
  }

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);

  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

export default function internalNotificationRoutes(io) {
  router.post("/notify-realtime", async (req, res) => {
    // Never log the secret (or anything derived from it).
    if (
      !secretsMatch(
        req.headers["x-internal-secret"],
        process.env.INTERNAL_SECRET
      )
    ) {
      return res.status(403).json({ error: "Forbidden" });
    }

    try {
      const { notificationId } = req.body;

      if (!mongoose.isValidObjectId(notificationId)) {
        return res.status(400).json({ error: "Invalid notification ID" });
      }

      // ✅ Fetch full populated notification
      const fullNotification = await Notification.findById(notificationId)
        .populate("actorsPreview", "username avatar")
        .populate("postId", "description assets")
        .populate("chatId", "_id");

      if (!fullNotification) {
        return res.status(404).json({ error: "Notification not found" });
      }

      // Use the recipient stored on the notification itself,
      // not whatever the request body claims.
      const recipientId = String(fullNotification.recipientId);

      io.to(`user-${recipientId}`).emit("new-notification", fullNotification);

      console.log(`🔥 Notification emitted to user-${recipientId}`);

      return res.json({ success: true });
    } catch (err) {
      console.error("Socket Notify Error:", err);

      return res.status(500).json({
        success: false,
        error: "Failed to push notification",
      });
    }
  });

  return router;
}
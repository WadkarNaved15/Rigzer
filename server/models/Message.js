import mongoose from "mongoose";

// Explicit encryption metadata. A record is encrypted if and only if this
// sub-document exists; `text` is never inspected to decide that.
//
//   algorithm  - cipher used ("AES-256-GCM")
//   keyVersion - exact key (MESSAGE_ENCRYPTION_KEY_V<n>) used to encrypt
//   version    - encryption envelope format version
//   iv         - base64, 12 random bytes, unique per encryption
//   authTag    - base64, 16-byte GCM authentication tag
//
// Legacy messages have no `encryption` field. `default: undefined` keeps it
// absent (instead of an empty object) on legacy documents.
const encryptionSchema = new mongoose.Schema(
  {
    algorithm: {
      type: String,
      enum: ["AES-256-GCM"],
      required: true,
    },
    keyVersion: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: "keyVersion must be an integer",
      },
    },
    version: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: "version must be an integer",
      },
    },
    iv: { type: String, required: true },
    authTag: { type: String, required: true },
  },
  { _id: false }
);

// Voice call history entry. Only present when messageType === "call".
//
//   outcome:
//     completed - the call was answered, then ended
//     missed    - nobody answered before the ring timeout
//     cancelled - the caller hung up while it was still ringing
//     declined  - the recipient rejected the call
//
// senderId is always the caller and receiverId the recipient, so each
// client can work out "incoming" or "outgoing" from senderId alone.
const callSchema = new mongoose.Schema(
  {
    callId: { type: String, required: true },
    outcome: {
      type: String,
      enum: ["completed", "missed", "cancelled", "declined"],
      required: true,
    },
    durationSeconds: { type: Number, default: 0, min: 0 },
    startedAt: { type: Date, default: null },
    answeredAt: { type: Date, default: null },
    endedAt: { type: Date, default: null },
  },
  { _id: false }
);

const messageSchema = new mongoose.Schema(
  {
    chatId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Chat",
      required: true,
    },

    senderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    receiverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    // normal text: ciphertext (base64) when `encryption` is present,
    // otherwise legacy plaintext / legacy `enc:v1:` string
    text: { type: String, default: "" },

    // encryption metadata for `text` (absent on legacy and empty-text messages)
    encryption: { type: encryptionSchema, default: undefined },

    // media
    mediaUrl: { type: String, default: null },
    mediaKey: {
      type: String,
      default: null,
    },
    mediaType: { type: String, enum: ["image", "video", null], default: null },

    // 🔥 post sharing / call history
    messageType: {
      type: String,
      enum: ["text", "media", "post", "call"],
      default: "text",
    },

    sharedPostId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Post",
      default: null,
    },

    // voice call history (messageType === "call")
    call: { type: callSchema, default: undefined },

    // reply message
    replyTo: {
      messageId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Message",
        default: null,
      },

      senderId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },

      // reply preview: ciphertext when `replyTo.encryption` is present,
      // otherwise legacy plaintext / legacy `enc:v1:` string
      text: {
        type: String,
        default: null,
        maxlength: 5000,
      },

      // encryption metadata for `replyTo.text`
      encryption: { type: encryptionSchema, default: undefined },

      messageType: {
        type: String,
        enum: ["text", "media", "post", null],
        default: null,
      },

      mediaType: {
        type: String,
        enum: ["image", "video", null],
        default: null,
      },

      mediaUrl: {
        type: String,
        default: null,
      },
    },
    seen: {
      type: Boolean,
      default: false,
    },
    seenAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true }
);

messageSchema.index({
  chatId: 1,
  createdAt: -1,
  _id: -1,
});

messageSchema.index({
  receiverId: 1,
  seen: 1,
});

messageSchema.index({
  receiverId: 1,
  chatId: 1,
  seen: 1,
});

messageSchema.index({
  senderId: 1,
  receiverId: 1,
});

// One history entry per call, even if two requests race to record it.
// Partial, so regular messages (which have no call) are not indexed.
messageSchema.index(
  { "call.callId": 1 },
  {
    unique: true,
    partialFilterExpression: { "call.callId": { $type: "string" } },
  }
);

const Message = mongoose.model("Message", messageSchema);
export default Message;
export type CallOutcome = "completed" | "missed" | "cancelled" | "declined";

export type MessageType = "text" | "media" | "post" | "call";

export type MediaType = "image" | "video" | null;

export interface CallInfo {
  callId: string;
  outcome: CallOutcome;
  durationSeconds: number;
  startedAt?: string | null;
  answeredAt?: string | null;
  endedAt?: string | null;
}

export interface ChatUser {
  id: string;
  name: string;
  avatar: string;
  unreadCount: number;
  status?: string;
  lastSeen?: string;
  chatStatus?: string;
}

export interface ReplyTo {
  messageId: string;
  senderId: string;
  text: string | null;
  messageType: MessageType;
  mediaType: MediaType;
  mediaUrl?: string | null;
}

export interface Message {
  _id?: string;
  id?: string;
  clientId?: string;
  tempId?: string | number;

  chatId: string | null;

  senderId: string;
  receiverId: string;

  text: string;

  mediaUrl?: string | null;
  mediaKey?: string | null;
  mediaType?: MediaType;

  messageType: MessageType;
  call?: CallInfo | null;

  sharedPostId?: string | null;

  replyTo?: ReplyTo | null;

  seen?: boolean;
  seenAt?: string | null;

  createdAt: string | Date;
}

export type ChatId = string;

export interface MediaViewerState {
  url: string;
  type: "image" | "video";
}
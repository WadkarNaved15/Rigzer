import React, { useEffect, useRef } from "react";
import SharedPostMessage from "../Home/SharedPostMessage";
import { Message, MediaViewerState } from "./types";
import {
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
} from "lucide-react";

interface MessageBubbleProps {
  msg: Message;
  currentUser: string | undefined;
  activeUserName?: string;
  isMenuOpen: boolean;
  onToggleMenu: (id: string) => void;
  onDelete: (messageId: string) => void;
  onReply: (message: Message) => void;
  onReplyPreviewClick: (messageId: string) => void;
  onMediaClick: (media: MediaViewerState) => void;
}

const formatCallDuration = (totalSeconds: number) => {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = String(seconds % 60).padStart(2, "0");

  return hours > 0
    ? `${hours}:${String(mins).padStart(2, "0")}:${secs}`
    : `${mins}:${secs}`;
};

const CallMessage: React.FC<{ msg: Message; isOutgoing: boolean }> = ({
  msg,
  isOutgoing,
}) => {
  const outcome = msg.call?.outcome;

  let label = "Voice call";
  let detail: string | null = null;
  let Icon = Phone;
  let isAlert = false;

  switch (outcome) {
    case "completed":
      label = isOutgoing ? "Outgoing voice call" : "Incoming voice call";
      detail = formatCallDuration(msg.call?.durationSeconds ?? 0);
      Icon = isOutgoing ? PhoneOutgoing : PhoneIncoming;
      break;

    case "missed":
      label = isOutgoing ? "No answer" : "Missed voice call";
      Icon = PhoneMissed;
      isAlert = !isOutgoing;
      break;

    case "cancelled":
      label = isOutgoing ? "Cancelled call" : "Missed voice call";
      Icon = isOutgoing ? PhoneOff : PhoneMissed;
      isAlert = !isOutgoing;
      break;

    case "declined":
      label = isOutgoing ? "Call declined" : "Declined voice call";
      Icon = PhoneOff;
      break;
  }

  return (
    <div className="flex justify-center py-1">
      <div
        className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs ${isAlert
          ? "border-red-400/30 bg-red-500/10 text-red-300"
          : "border-white/10 bg-white/5 text-white/70"
          }`}
      >
        <Icon size={14} className="shrink-0" />
        <span className="font-medium">{label}</span>
        {detail && <span className="text-white/50">· {detail}</span>}
        <span className="text-white/40">
          {new Date(msg.createdAt).toLocaleString(undefined, {
            timeStyle: "short",
          })}
        </span>
      </div>
    </div>
  );
};

const MessageBubble: React.FC<MessageBubbleProps> = ({
  msg,
  currentUser,
  activeUserName,
  isMenuOpen,
  onToggleMenu,
  onDelete,
  onReply,
  onReplyPreviewClick,
  onMediaClick,
}) => {
  const isOwnMessage = msg.senderId === currentUser;
  const isMedia = msg.mediaType === "image" || msg.mediaType === "video";

  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (
        isMenuOpen &&
        menuRef.current &&
        !menuRef.current.contains(event.target as Node)
      ) {
        onToggleMenu((msg._id || msg.tempId) as string);
      }
    };

    if (isMenuOpen) {
      document.addEventListener("mousedown", handleClickOutside);
    }

    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [isMenuOpen, onToggleMenu, msg]);

  if (msg.messageType === "call" && msg.call) {
    return <CallMessage msg={msg} isOutgoing={isOwnMessage} />;
  }

  return (
    <div className={`flex ${isOwnMessage ? "justify-end" : "justify-start"}`}>
      <div className="relative group max-w-[85vw] sm:max-w-md md:max-w-lg lg:max-w-xl">
        {(msg._id || msg.tempId) && (
          <div className="absolute top-1 right-1 z-30" ref={menuRef}>
            <button
              onClick={() => onToggleMenu((msg._id || msg.tempId) as string)}
              className="
                opacity-0 group-hover:opacity-100 focus:opacity-100
                transition-opacity duration-200
                text-white/70 hover:text-white
                p-1 rounded-full
              "
              aria-label="Message options"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="w-4 h-4"
                fill="currentColor"
                viewBox="0 0 20 20"
              >
                <circle cx="10" cy="4" r="1.5" />
                <circle cx="10" cy="10" r="1.5" />
                <circle cx="10" cy="16" r="1.5" />
              </svg>
            </button>

            {isMenuOpen && (
              <div
                className={`
                  absolute top-full mt-1 w-40 z-50
                  rounded-lg bg-white dark:bg-gray-900
                  border border-gray-200 dark:border-gray-700
                  shadow-xl overflow-hidden
                  ${isOwnMessage ? "right-0" : "left-0 sm:right-auto"}
                `}
              >
                {/* Reply */}
                <button
                  type="button"
                  onClick={() => {
                    onReply(msg);
                    onToggleMenu((msg._id || msg.tempId) as string);
                  }}
                  className="
                    w-full text-left px-4 py-2
                    text-sm text-gray-700 dark:text-gray-200
                    hover:bg-gray-100 dark:hover:bg-gray-800
                    transition-colors
                  "
                >
                  Reply
                </button>

                {/* Delete — only own messages */}
                {isOwnMessage && msg._id && (
                  <button
                    type="button"
                    onClick={() => onDelete(msg._id as string)}
                    className="
                      w-full text-left px-4 py-2
                      text-sm text-red-500
                      hover:bg-red-50 dark:hover:bg-red-900/20
                      transition-colors
                    "
                  >
                    Delete Message
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        <div
          className={`text-sm flex flex-col ${isMedia
            ? ""
            : `py-2.5 px-4 shadow-sm backdrop-blur-md ${isOwnMessage
              ? "bg-white/10 border border-white/10 text-white rounded-2xl rounded-tr-sm"
              : "bg-gray-800/50 border border-gray-700/50 text-gray-100 rounded-2xl rounded-tl-sm"
            }`
            }`}
        >
          {msg.replyTo && (
            <button
              type="button"
              onClick={() => {
                if (!msg.replyTo?.messageId) return;

                onReplyPreviewClick(msg.replyTo.messageId);
              }}
              className="
                w-full
                mb-2
                text-left
                rounded-lg
                border-l-2
                border-white/40
                bg-black/10
                dark:bg-black/20
                px-3
                py-2
                overflow-hidden
                cursor-pointer
                hover:bg-black/20
                dark:hover:bg-black/30
                transition-colors
                focus:outline-none
                focus-visible:ring-2
                focus-visible:ring-white/30
              "
              aria-label="Jump to replied message"
            >
              <p className="text-[11px] font-semibold text-white/70 mb-0.5">
                {msg.replyTo.senderId === currentUser
                  ? "You"
                  : activeUserName || "Reply"}
              </p>

              {msg.replyTo.mediaType === "image" && (
                msg.replyTo.mediaUrl ? (
                  <div className="flex items-center gap-2 min-w-0">
                    <img
                      src={msg.replyTo.mediaUrl}
                      alt="Replied image"
                      crossOrigin="anonymous"
                      className="w-12 h-12 rounded-md object-cover shrink-0 bg-black"
                    />

                    <p className="text-xs text-gray-300 truncate">
                      Photo
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-gray-300 truncate">
                    📷 Photo
                  </p>
                )
              )}

              {msg.replyTo.mediaType === "video" && (
                msg.replyTo.mediaUrl ? (
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="relative w-12 h-12 shrink-0 overflow-hidden rounded-md bg-black">
                      <video
                        src={msg.replyTo.mediaUrl}
                        crossOrigin="anonymous"
                        preload="metadata"
                        muted
                        className="
                        w-full h-full
                        object-cover
                        pointer-events-none
                      "
                      />

                      <div className="absolute inset-0 flex items-center justify-center bg-black/20">
                        <span className="text-white text-sm">
                          ▶
                        </span>
                      </div>
                    </div>

                    <p className="text-xs text-gray-300 truncate">
                      Video
                    </p>
                  </div>
                ) : (
                  <p className="text-xs text-gray-300 truncate">
                    🎥 Video
                  </p>
                )
              )}

              {msg.replyTo.messageType === "post" && (
                <p className="text-xs text-gray-300 truncate">Shared post</p>
              )}

              {msg.replyTo.text && (
                <p className="text-xs text-gray-300 whitespace-pre-wrap break-words [overflow-wrap:anywhere] line-clamp-3">
                  {msg.replyTo.text}
                </p>
              )}

              {!msg.replyTo.text &&
                !msg.replyTo.mediaType &&
                msg.replyTo.messageType !== "post" && (
                  <p className="text-xs text-gray-400 italic">Message</p>
                )}
            </button>
          )}

          {msg.mediaType === "image" && (
            <div
              className="cursor-pointer overflow-hidden rounded-2xl bg-black/5 dark:bg-black mb-1 w-fit"
              onClick={() =>
                onMediaClick({
                  url: msg.mediaUrl || "",
                  type: "image",
                })
              }
            >
              <img
                src={msg.mediaUrl || undefined}
                crossOrigin="anonymous"
                alt="media"
                loading="lazy"
                className="
                  w-auto h-auto
                  min-w-[200px] max-w-[400px] sm:max-w-[440px]
                  max-h-[320px] object-contain
                  hover:scale-[1.02] transition-transform block
                "
              />
            </div>
          )}

          {msg.mediaType === "video" && (
            <div className="overflow-hidden rounded-2xl bg-black mb-1 w-fit">
              <video
                src={msg.mediaUrl || undefined}
                crossOrigin="anonymous"
                controls
                preload="metadata"
                className="
                  w-auto h-auto
                  min-w-[200px] max-w-[400px] sm:max-w-[440px]
                  max-h-[320px] object-contain block
                "
              />
            </div>
          )}

          {msg.text && (
            <p
              className={`whitespace-pre-wrap break-words [overflow-wrap:anywhere] pr-6`}
            >
              {msg.text}
            </p>
          )}

          {msg.messageType === "post" && (
            <SharedPostMessage
              postId={msg.sharedPostId}
              onOpenPost={(postId: string) => {
                window.open(
                  `/post/${postId}`,
                  "_blank",
                  "noopener,noreferrer"
                );
              }}
            />
          )}


          <div
            className={`flex items-center gap-1 text-[10px] mt-1 self-end leading-none ${isMedia
                ? "text-gray-400"
                : isOwnMessage
                  ? "text-gray-300"
                  : "text-gray-500"
              }`}
          >
            <span>
              {new Date(msg.createdAt).toLocaleString(undefined, {
                timeStyle: "short",
              })}
            </span>

            {isOwnMessage && msg._id && msg.messageType !== "call" && (
              msg.seen ? (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="15"
                  height="12"
                  viewBox="0 0 18 12"
                  fill="none"
                  aria-label="Seen"
                >
                  <path
                    d="M1 6L4.5 9.5L11 2"
                    stroke="#53C8F5"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <path
                    d="M7 6L10.5 9.5L17 2"
                    stroke="#53C8F5"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              ) : (
                <svg
                  xmlns="http://www.w3.org/2000/svg"
                  width="13"
                  height="12"
                  viewBox="0 0 18 12"
                  fill="none"
                  aria-label="Sent"
                >
                  <path
                    d="M2 6L6 10L16 2"
                    stroke="currentColor"
                    strokeWidth="1.7"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )
            )}
          </div>

        </div>
      </div>
    </div>
  );
};

export default MessageBubble;
import React from "react";
import {
  Plus,
  Star,
  Calendar,
  Folder,
  Download,
  Settings,
  Maximize2,
  Square,
  X,
  RotateCcw,
} from "lucide-react";
import Logo from "../../assets/Icon.svg?react";

export type RailTab = "new" | "chats" | "saved" | "schedule" | "files";

export interface ChatHeaderProps {
  isMinimized: boolean;
  isMaximized: boolean;
  usersCount: number;
  onRestore: () => void;
  /** Button shown in the minimized state — mirrors original behavior of reopening the modal. */
  onMinimizedActionClick: () => void;
  onToggleMaximize: () => void;
  onClose: () => void;
  /** Optional rail controls (safe defaults keep existing behavior intact). */
  activeTab?: RailTab;
  onSelectTab?: (tab: RailTab) => void;
  currentUserAvatar?: string;
  currentUserName?: string;
  onExportClick?: () => void;
  onSettingsClick?: () => void;
}

const ChatLeftRail: React.FC<ChatHeaderProps> = ({
  isMinimized,
  isMaximized,
  usersCount,
  onRestore,
  onMinimizedActionClick,
  onToggleMaximize,
  onClose,
  activeTab = "chats",
  onSelectTab,
  currentUserAvatar,
  currentUserName = "You",
  onExportClick,
  onSettingsClick,
}) => {
  const isLightRail = !isMaximized;

  const railSurface = isLightRail
    ? "bg-[#0B0C10] text-zinc-300 border-0"
    : "bg-[#0B0C10] text-zinc-200 border-0";

  const iconBtnBase =
    "w-9 h-9 rounded-full flex items-center justify-center transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]";

  const idleIconBtn = isLightRail
    ? "text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/10"
    : "text-white/75 hover:text-white hover:bg-white/15";

  const activeCircleBtn =
    "bg-[#2563EB] text-white shadow-sm hover:bg-[#1D4ED8]";

  const handleTab = (tab: RailTab) => {
    if (isMinimized) {
      onMinimizedActionClick();
    }
    onSelectTab?.(tab);
  };

  return (
    <aside
      aria-label="Chat navigation rail"
      className={`w-14 shrink-0 h-full flex flex-col items-center justify-between py-3 select-none ${railSurface}`}
    >
      {/* Top group: reference stack + window/header actions */}
      <div className="flex flex-col items-center gap-2">
        <button
          type="button"
          onClick={() => handleTab("new")}
          title="New chat (placeholder)"
          aria-label="New chat"
          className={`${iconBtnBase} ${activeTab === "new" ? activeCircleBtn : idleIconBtn}`}
        >
          <Plus size={18} />
        </button>

        <button
          type="button"
          onClick={() => handleTab("chats")}
          title={`Messages (${usersCount} contacts)`}
          aria-label="Messages"
          aria-current={activeTab === "chats" ? "page" : undefined}
          className={`${iconBtnBase} ${activeTab === "chats" ? activeCircleBtn : idleIconBtn}`}
        >
          <Logo className="h-5 w-5 text-current" />
        </button>

        <button
          type="button"
          onClick={() => handleTab("saved")}
          title="Saved (placeholder)"
          aria-label="Saved"
          className={`${iconBtnBase} ${activeTab === "saved" ? activeCircleBtn : idleIconBtn}`}
        >
          <Star size={17} />
        </button>

        <button
          type="button"
          onClick={() => handleTab("schedule")}
          title="Schedule (placeholder)"
          aria-label="Schedule"
          className={`${iconBtnBase} ${activeTab === "schedule" ? activeCircleBtn : idleIconBtn}`}
        >
          <Calendar size={17} />
        </button>

        <button
          type="button"
          onClick={() => handleTab("files")}
          title="Files (placeholder)"
          aria-label="Files"
          className={`${iconBtnBase} ${activeTab === "files" ? activeCircleBtn : idleIconBtn}`}
        >
          <Folder size={17} />
        </button>
      </div>

      {/* Bottom group: reference utilities + preserved header actions */}
      <div className="flex flex-col items-center gap-1.5">
        <button
          type="button"
          onClick={onExportClick}
          title="Export (placeholder)"
          aria-label="Export"
          className={`${iconBtnBase} ${idleIconBtn}`}
        >
          <Download size={17} />
        </button>

        <button
          type="button"
          onClick={onSettingsClick}
          title="Settings (placeholder)"
          aria-label="Settings"
          className={`${iconBtnBase} ${idleIconBtn}`}
        >
          <Settings size={17} />
        </button>

        {isMinimized && (
          <button
            type="button"
            onClick={onRestore}
            title="Restore chat"
            aria-label="Restore chat"
            className={`${iconBtnBase} ${idleIconBtn}`}
          >
            <RotateCcw size={16} />
          </button>
        )}

        <button
          type="button"
          onClick={isMinimized ? onMinimizedActionClick : onToggleMaximize}
          title={isMinimized ? "Open chat" : isMaximized ? "Exit full screen" : "Maximize chat"}
          aria-label={isMinimized ? "Open chat" : isMaximized ? "Exit full screen" : "Maximize chat"}
          className={`${iconBtnBase} ${idleIconBtn}`}
        >
          {isMaximized ? <Square size={15} /> : <Maximize2 size={15} />}
        </button>

        <button
          type="button"
          onClick={onClose}
          title="Close chat"
          aria-label="Close chat"
          className={`${iconBtnBase} ${idleIconBtn}`}
        >
          <X size={17} />
        </button>

        <div
          title={currentUserName}
          className="mt-1 w-8 h-8 rounded-full overflow-hidden ring-1 ring-white/15 bg-[#469D84]/20 flex items-center justify-center"
        >
          {currentUserAvatar ? (
            <img
              src={currentUserAvatar}
              alt={currentUserName}
              className="w-full h-full object-cover"
              onError={(e) => {
                e.currentTarget.style.display = "none";
              }}
            />
          ) : (
            <span className="text-[11px] font-semibold text-[#469D84]">
              {currentUserName.slice(0, 1).toUpperCase()}
            </span>
          )}
        </div>
      </div>
    </aside>
  );
};

export default ChatLeftRail;
import React from "react";
import { Search, MessageCircle } from "lucide-react";
import { ChatUser } from "./types";

interface UsersListPanelProps {
  isMaximized: boolean;
  /** True only for the sidebar shown alongside an open chat in maximized mode. */
  isSidebarVariant: boolean;
  activeChat?: string | null;
  loading: boolean;
  filteredUsers: ChatUser[];
  searchTerm: string;
  onSearchChange: (value: string) => void;
  onUserClick: (userId: string) => void;
  unreadCounts: Record<string, number>;
  onlineUsers: string[];
}

const UsersListPanel: React.FC<UsersListPanelProps> = ({
  isMaximized,
  isSidebarVariant,
  activeChat,
  loading,
  filteredUsers,
  searchTerm,
  onSearchChange,
  onUserClick,
  unreadCounts,
  onlineUsers,
}) => {
  return (
    <div className="flex flex-col flex-1 min-h-0 bg-[#0B0C10] text-zinc-100">
      {/* Header + Search (blended, no divider border) */}
      <div className="pt-4 pb-3 px-3 flex-shrink-0">
        {isMaximized && (
          <div className="flex items-center justify-between mb-3 px-1">
            <h2 className="text-base font-semibold tracking-tight text-white">
              Chat Results
            </h2>
          </div>
        )}

        <div className="relative">
          <Search
            size={16}
            className="absolute left-3.5 top-1/2 -translate-y-1/2 z-10 pointer-events-none text-zinc-400"
          />
          <input
            type="text"
            placeholder="Search conversations..."
            value={searchTerm}
            onChange={(e) => onSearchChange(e.target.value)}
            className="w-full pl-9 pr-3.5 py-2 rounded-full text-sm bg-white/[0.06] text-white placeholder-zinc-400 focus:outline-none focus:bg-white/[0.09] focus:ring-2 focus:ring-[#2563EB]/40 transition-colors"
          />
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto px-2 pb-3 space-y-1">
        {!isSidebarVariant && loading ? (
          <div className="flex flex-col items-center justify-center h-full py-12">
            <div className="w-8 h-8 border-4 border-white/15 border-t-white/80 rounded-full animate-spin mb-3" />
            <p className="text-zinc-400 text-sm">Loading users...</p>
          </div>
        ) : !isSidebarVariant && filteredUsers.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full py-16 px-6 text-center">
            <div className="text-zinc-600 mb-4">
              <MessageCircle size={48} />
            </div>

            <h3 className="font-medium text-lg mb-2 text-white">
              {searchTerm ? "No matching users" : "No users yet"}
            </h3>

            <p className="text-zinc-400 text-sm max-w-[220px]">
              {searchTerm
                ? `No users found matching "${searchTerm}"`
                : "You haven't chatted with anyone yet. Start a conversation!"}
            </p>

            {searchTerm && (
              <button
                type="button"
                onClick={() => onSearchChange("")}
                className="mt-4 text-sm text-[#60A5FA] hover:text-[#93C5FD] underline"
              >
                Clear search
              </button>
            )}
          </div>
        ) : (
          filteredUsers.map((u) => {
            const isSelected = isSidebarVariant && activeChat === u.id;

            return (
              <div
                key={u.id}
                onClick={() => onUserClick(u.id)}
                className={`flex items-center py-2.5 px-3 rounded-2xl cursor-pointer transition-colors ${
                  isSelected
                    ? "bg-white/[0.12]"
                    : "hover:bg-white/[0.06]"
                }`}
              >
                <div className="relative shrink-0">
                  <div className="relative w-10 h-10">
                    <img
                      src={u.avatar ? u.avatar : "/default_avatar.png"}
                      alt={u.name}
                      className="w-10 h-10 rounded-full object-cover"
                      onError={(e) => {
                        const img = e.currentTarget;
                        img.onerror = null;
                        img.src = "/default_avatar.png";
                      }}
                    />
                  </div>
                  {!isSidebarVariant && onlineUsers.includes(u.id) && (
                    <div className="absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-[#0B0C10] bg-emerald-400" />
                  )}
                </div>

                <div className="ml-3 flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-zinc-100 font-semibold text-sm truncate">
                      {u.name}
                    </h4>

                    {(unreadCounts[u.id] ?? 0) > 0 &&
                      (!isSidebarVariant || activeChat !== u.id) && (
                        <div className="text-xs rounded-full h-5 min-w-[20px] px-1.5 flex items-center justify-center shrink-0 bg-[#2563EB] text-white">
                          {unreadCounts[u.id]}
                        </div>
                      )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};

export default UsersListPanel;
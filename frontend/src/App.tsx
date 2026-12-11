import { BrowserRouter as Router } from "react-router-dom";
import { GoogleOAuthProvider } from "@react-oauth/google";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ToastContainer } from "react-toastify";
import "react-toastify/dist/ReactToastify.css";
import { AuthGateProvider } from "./context/AuthGate";
import { UsersProvider } from "./context/UsersContext";
import { FollowProvider } from "./context/FollowContext";
import { FeedProvider } from "./context/FeedContext";
import { ChatProvider } from "./context/ChatContext";
import FeedbackProvider from "./context/FeedbackProvider";
import { AccountSwitcherProvider } from "./context/AccountSwitcherContext";
import { PostProvider } from "./context/PostContext";
import { NotificationProvider } from "./context/Notifications";
import { SocketProvider } from "./context/SocketContext";
import { UIProvider } from "./context/UIContext";
import { useUser } from "./context/user";
import { SearchProvider } from "./components/Home/SearchContext";
import VoiceCallOverlay from "./components/Voice/VoiceCallOverlay";
import { VoiceCallProvider } from "./context/VoiceCallContext";
import { RouterProvider } from "react-router-dom";
import { router } from "./router";

import ComingSoon from "./Pages/ErrorHandling/ComingSoon";
import { isMobileOrTablet } from "./utils/device";

// import AppRoutes from "./AppRoutes";
const queryClient = new QueryClient();
function App() {
  const { user } = useUser();

  // Block phones and tablets
  if (isMobileOrTablet()) {
    return <ComingSoon />;
  }

  return (
    <QueryClientProvider client={queryClient}>
      <UIProvider>
        <SocketProvider userId={user?._id}>
          <VoiceCallProvider>
            <AccountSwitcherProvider>
              <PostProvider>
                <FollowProvider>
                  <ChatProvider>
                    <AuthGateProvider>
                      <UsersProvider>
                        <NotificationProvider>
                          <SearchProvider>
                            <GoogleOAuthProvider clientId="970893892840-8ecshtmle4kip6ps0bl7vbkg3nogl5od.apps.googleusercontent.com">
                              <FeedProvider>
                                <FeedbackProvider>
                                  <>
                                    <ToastContainer />
                                    <RouterProvider router={router} />
                                    <VoiceCallOverlay />
                                  </>
                                </FeedbackProvider>
                              </FeedProvider>
                            </GoogleOAuthProvider>
                          </SearchProvider>
                        </NotificationProvider>
                      </UsersProvider>
                    </AuthGateProvider>
                  </ChatProvider>
                </FollowProvider>
              </PostProvider>
            </AccountSwitcherProvider>
          </VoiceCallProvider>
        </SocketProvider>
      </UIProvider>
    </QueryClientProvider>
  );
}

export default App;

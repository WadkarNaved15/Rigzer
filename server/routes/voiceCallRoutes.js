
import express from "express";
import { 
    startVoiceCall,
    acceptIncomingVoiceCall,
    rejectIncomingVoiceCall,
    cancelOutgoingVoiceCall,
    endVoiceCall,
    getVoiceCallToken
} from "../controllers/voiceCallController.js";

// Copy the authentication middleware import from chatRoutes.js
import authMiddleware from "../middlewares/authMiddleware.js";

const router = express.Router();

// Start a voice call
router.post("/start", authMiddleware, startVoiceCall);
router.post("/accept", authMiddleware, acceptIncomingVoiceCall);
router.post("/reject", authMiddleware, rejectIncomingVoiceCall);
router.post("/cancel", authMiddleware, cancelOutgoingVoiceCall);
router.post("/end", authMiddleware, endVoiceCall);
router.post("/token", authMiddleware, getVoiceCallToken);

export default router;

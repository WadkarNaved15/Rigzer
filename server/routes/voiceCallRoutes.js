import express from "express";
import {
    startVoiceCall,
    acceptIncomingVoiceCall,
    rejectIncomingVoiceCall,
    cancelOutgoingVoiceCall,
    endVoiceCall,
    heartbeatVoiceCall,
    getVoiceCallToken,
} from "../controllers/voiceCallController.js";

import authMiddleware from "../middlewares/authMiddleware.js";

const router = express.Router();

router.post("/start", authMiddleware, startVoiceCall);
router.post("/accept", authMiddleware, acceptIncomingVoiceCall);
router.post("/reject", authMiddleware, rejectIncomingVoiceCall);
router.post("/cancel", authMiddleware, cancelOutgoingVoiceCall);
router.post("/end", authMiddleware, endVoiceCall);
router.post("/heartbeat", authMiddleware, heartbeatVoiceCall);
router.post("/token", authMiddleware, getVoiceCallToken);

export default router;
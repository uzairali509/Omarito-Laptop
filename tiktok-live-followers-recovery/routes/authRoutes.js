const express = require("express");
const router = express.Router();
const upload = require("../middlewares/uploadMiddleware");
const {
    homePage,
    signupUser,
    loginUser,
    getUser,
    deleteAccount,
    updateUser,
    sendResetCode,
    resetPassword,
    saveMessage
} = require("../controllers/authController");

// Home
router.get("/", homePage);

// Auth
router.post("/signup", upload.single("image"), signupUser);
// FIX: upload.none() multipart/form-data ke TEXT fields (email/password) ko
// req.body mein parse karta hai (koi file expect nahi karta). JSON/urlencoded
// requests par multer skip karta hai — dono cases login kaam karega.
router.post("/login", upload.none(), loginUser);
router.get("/get-user", getUser);
router.get("/user", getUser); // Alias for frontend compatibility
router.delete("/delete-account", deleteAccount);
router.put("/update-user", upload.single("image"), updateUser);
router.post("/send-reset-code", sendResetCode);
router.post("/reset-password", resetPassword);
router.post("/save-message", saveMessage);

module.exports = router;

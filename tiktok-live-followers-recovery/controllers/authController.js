const path = require("path");
const fs = require("fs");
const User = require("../models/User");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const { Resend } = require("resend");
let _resend = null;
function getResend() {
    if (!_resend) _resend = new Resend(process.env.RESEND_API_KEY || "missing_key");
    return _resend;
}
const Message = require("../models/Message");



// ================= HOME =================
const homePage = (req, res) => {
    res.sendFile(path.join(__dirname, "../../index.html"));
};


// ================= SIGNUP =================
const signupUser = async (req, res) => {

    try {

        const {
            firstname,
            lastname,
            age,
            date,
            email,
            password
        } = req.body;


        const exist = await User.findOne({
            email: email.toLowerCase()
        });

        if (exist) {
            return res.status(400).json({
                success: false,
                error: ["User already exists"]
            });
        }


        const hash = await bcrypt.hash(password, 10);


        const newUser = new User({
            firstname,
            lastname,
            username: "@" + firstname + lastname,
            age,
            date,
            email: email.toLowerCase(),
            password: hash,
            image: req.file ? req.file.filename : "default-user.png"
        });


        await newUser.save();

        // VISITOR TRACKING (INSERT): har SUCCESSFUL signup bhi LoginLog mein
        // reason:"signup" ke saath save hota hai — visitors.html admin page ke
        // Signups card + Recent panel mein naya user turant dikhta hai.
        // FAIL-SAFE: tracking mein koi masla ho to signup KABHI nahi rokte.
        try {
            const { recordLoginLog } = require("../routes/trackingRoutes");
            await recordLoginLog(req, newUser, "signup");
        } catch (trackErr) {
            console.log("[tracking] signup log insert failed:", trackErr.message);
        }


        res.status(201).json({
            success: true,
            message: "Signup successful"
        });

    }
    catch (err) {

        console.log(err);

        res.status(500).json({
            success: false,
            error: ["Signup error"]
        });
    }
};


// ================= LOGIN =================
const loginUser = async (req, res) => {

    try {

        // FIX (Express 5): req.body kabhi undefined aa sakta hai (agar request
        // ka Content-Type kisi parser se match na ho). Pehle yahan direct
        // destructure crash karta tha — ab safe destructure + validation.
        const { email, password } = req.body || {};

        if (!email || !password) {
            return res.status(400).json({
                success: false,
                error: ["Email aur password dono likhna zaroori hai"]
            });
        }

        const user = await User.findOne({
            email: email.toLowerCase()
        });

        if (!user) {
            return res.status(400).json({
                success: false,
                error: ["Invalid Email"]
            });
        }


        const match = await bcrypt.compare(password, user.password);

        if (!match) {
            return res.status(400).json({
                success: false,
                error: ["Wrong Password"]
            });
        }


        const token = jwt.sign(
            { id: user._id },
            process.env.JWT_SECRET,
            { expiresIn: "7d" }
        );


        res.clearCookie("token"); // old cookie remove first

        res.cookie("token", token, {
            httpOnly: true,
            sameSite: "lax",
            secure: false,
            maxAge: 7 * 24 * 60 * 60 * 1000
        });

        // VISITOR TRACKING (INSERT): har successful login ka log LoginLog
        // mein save hota hai (reason:"login") — visitors.html admin page par
        // user ka naam/email, IP, city/country, device sab dikh jata hai.
        // FAIL-SAFE: tracking mein koi masla ho to login KABHI nahi rokte.
        try {
            const { recordLoginLog } = require("../routes/trackingRoutes");
            await recordLoginLog(req, user, "login");
        } catch (trackErr) {
            console.log("[tracking] login log insert failed:", trackErr.message);
        }

        res.json({
            success: true,
            user: {
                firstname: user.firstname,
                lastname: user.lastname,
                email: user.email,
                image: user.image
            }
        });

    }
    catch (err) {

        console.log(err);

        res.status(500).json({
            success: false,
            error: ["Login error"]
        });
    }
};


// ================= GET USER =================
// ================= GET USER =================
const getUser = async (req, res) => {
    try {
        const token = req.cookies.token;
        if (!token) {
            return res.status(401).json({ success: false, message: "No token" });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const user = await User.findById(decoded.id);

        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        // 🔥 BIRTHDAY STATUS LOGIC (FIXED & ROBUST)
        let birthdayStatus = "normal"; // Default

        if (user.date) {
            const today = new Date();
            today.setHours(0, 0, 0, 0); // Time hata ke sirf date check karo

            const birthDate = new Date(user.date);
            const birthMonth = birthDate.getMonth(); // 0-11 (May = 4)
            const birthDay = birthDate.getDate();   // 1-31 (21 = 21)

            // Is saal ki birthday date banao (Year current year rakho)
            const nextBirthday = new Date(today.getFullYear(), birthMonth, birthDay);
            nextBirthday.setHours(0, 0, 0, 0);

            // Agar is saal ki birthday guzar chuki hai, toh agle saal ki date lo
            if (nextBirthday.getTime() < today.getTime()) {
                nextBirthday.setFullYear(today.getFullYear() + 1);
            }

            const diffTime = nextBirthday.getTime() - today.getTime();
            const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24)); // Accurate calculation

            if (diffDays === 0) {
                birthdayStatus = "today"; // ✅ Aaj birthday hai
            } else if (diffDays <= 7) {
                birthdayStatus = "near"; // ✅ 1 week ke andar hai
            }
        }

        res.json({
            success: true,
            user: {
                firstname: user.firstname,
                lastname: user.lastname,
                username: user.username,
                email: user.email,
                age: user.age,
                date: user.date,
                image: user.image
            },
            birthdayStatus: birthdayStatus // ✅ Frontend ko bhej diya
        });

    } catch (err) {
        console.log(err);
        res.status(500).json({ success: false, message: "User fetch failed" });
    }
};


// ================= DELETE ACCOUNT =================
const deleteAccount = async (req, res) => {

    try {

        const token = req.cookies.token;

        if (!token) {
            return res.status(401).json({
                success: false,
                message: "No token"
            });
        }


        const decoded = jwt.verify(token, process.env.JWT_SECRET);


        await User.findByIdAndDelete(decoded.id);


        res.clearCookie("token");


        res.json({
            success: true,
            message: "Account deleted"
        });

    }
    catch (err) {

        console.log(err);

        res.status(500).json({
            success: false,
            message: "Delete failed"
        });
    }
};

const updateUser = async (req, res) => {
    try {

        const token = req.cookies.token;

        if (!token) {
            return res.status(401).json({
                success: false,
                message: "No token"
            });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        const user = await User.findById(decoded.id);

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found"
            });
        }

        // 🔥 update fields (only if provided)
        user.firstname = req.body.firstname || user.firstname;
        user.lastname = req.body.lastname || user.lastname;
        user.age = req.body.age || user.age;
        user.date = req.body.date || user.date;

        if (req.file) {
            user.image = req.file.filename;
        }

        await user.save();

        res.json({
            success: true,
            message: "Profile updated successfully",
            user: {
                firstname: user.firstname,
                lastname: user.lastname,
                age: user.age,
                date: user.date,
                image: user.image,
                email: user.email
            }
        });

    } catch (err) {
        console.log(err);
        res.status(500).json({
            success: false,
            message: "Update failed"
        });
    }
};

// ================= RESET CODE EMAIL — Omari.to branded (TikTok style) =================

const EMAIL_BRAND = {
    gold: "#d4bf86",
    goldLight: "#dcc78e",
    goldDeep: "#b39b5e",
    goldPill: "#f6efdc",
    goldBorder: "#ddcea4",
    goldText: "#8a7637",
    dark: "#0f0f0f",
    pageBg: "#ece5d8",
    cardBorder: "#e8e0cf",
    textMain: "#161616",
    textBody: "#5c5c5c",
    textMuted: "#9d9d9d"
};

const EMAIL_FONT = "'Poppins','Segoe UI',Helvetica,Arial,sans-serif";

function omariWordmark(fontSize) {
    return `<span style="font-size:${fontSize}px;font-weight:700;letter-spacing:0.5px;color:#ffffff;font-family:${EMAIL_FONT};">omari<span style="color:${EMAIL_BRAND.gold};">.</span>to</span>`;
}

// Logo ko email ke andar embed karta hai (CID inline attachment — Gmail/Outlook sab jagah render hota hai)
function getOmariLogoAttachment() {
    try {
        const logoPath = path.join(__dirname, "..", "..", "Public", "Images", "Logo.png");
        if (fs.existsSync(logoPath)) {
            return {
                filename: "omarito-logo.png",
                content: fs.readFileSync(logoPath),
                contentId: "omarito-logo"
            };
        }
    } catch (err) {
        console.log("Logo attachment skipped:", err.message);
    }
    return null;
}

function buildResetCodeEmail(code, firstname, email, logoEmbedded = true) {

    const digits = String(code).split("");

    const digitRow = digits
        .map((d, i) =>
            `<td class="om-code-td" width="42" height="54" align="center" valign="middle" style="width:42px;height:54px;background-color:#fbf8f0;border:1px solid ${EMAIL_BRAND.goldBorder};border-radius:12px;font-size:24px;font-weight:800;color:#121212;font-family:${EMAIL_FONT};">${d}</td>` +
            (i < digits.length - 1
                ? `<td class="om-code-gap" width="6" style="width:6px;font-size:0;line-height:0;">&nbsp;</td>`
                : "")
        )
        .join("");

    const logoHtml = logoEmbedded
        ? `<img src="cid:omarito-logo" width="78" height="78" alt="Omari.to" style="width:78px;height:78px;border-radius:50%;border:3px solid ${EMAIL_BRAND.gold};display:block;" />`
        : `<div style="width:78px;height:78px;margin:0 auto;border-radius:50%;background-color:${EMAIL_BRAND.gold};color:#0f0f0f;font-size:30px;font-weight:800;line-height:78px;text-align:center;font-family:${EMAIL_FONT};">O</div>`;

    const year = new Date().getFullYear();

    return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>Omari.to Password Reset Code</title>
<style>
    @media only screen and (max-width: 420px) {
        .om-code-td { width: 34px !important; height: 46px !important; font-size: 20px !important; }
        .om-code-gap { width: 4px !important; }
        .om-pad { padding-left: 20px !important; padding-right: 20px !important; }
    }
</style>
</head>
<body style="margin:0;padding:0;background-color:${EMAIL_BRAND.pageBg};">

<div style="display:none;max-height:0;overflow:hidden;opacity:0;">Use this 6-digit code to reset your Omari.to password. It expires in 10 minutes.</div>

<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:${EMAIL_BRAND.pageBg};">
    <tr>
        <td align="center" style="padding:30px 10px;">

            <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="width:600px;max-width:600px;background-color:#ffffff;border:1px solid ${EMAIL_BRAND.cardBorder};border-radius:20px;overflow:hidden;">

                <!-- HEADER -->
                <tr>
                    <td align="center" style="background-color:${EMAIL_BRAND.dark};padding:34px 30px 26px 30px;">
                        ${logoHtml}
                        <div style="margin-top:14px;">${omariWordmark(25)}</div>
                        <div style="margin-top:7px;font-size:9px;letter-spacing:3px;font-weight:600;color:#b7a877;font-family:${EMAIL_FONT};">OFFICIAL PASSWORD ASSISTANCE</div>
                    </td>
                </tr>

                <!-- GOLD BAR -->
                <tr>
                    <td style="font-size:0;line-height:0;padding:0;">
                        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%">
                            <tr>
                                <td width="20%" height="4" style="height:4px;background-color:${EMAIL_BRAND.goldDeep};font-size:0;line-height:0;">&nbsp;</td>
                                <td width="45%" height="4" style="height:4px;background-color:${EMAIL_BRAND.gold};font-size:0;line-height:0;">&nbsp;</td>
                                <td width="35%" height="4" style="height:4px;background-color:${EMAIL_BRAND.goldLight};font-size:0;line-height:0;">&nbsp;</td>
                            </tr>
                        </table>
                    </td>
                </tr>

                <!-- BODY -->
                <tr>
                    <td class="om-pad" style="padding:36px 40px 34px 40px;font-family:${EMAIL_FONT};">
                        <h1 style="margin:0 0 14px 0;font-size:25px;font-weight:700;color:${EMAIL_BRAND.textMain};font-family:${EMAIL_FONT};">Password Reset Code</h1>
                        <p style="margin:0 0 8px 0;font-size:15px;font-weight:600;color:#3d3d3d;font-family:${EMAIL_FONT};">Hi ${firstname},</p>
                        <p style="margin:0;font-size:14.5px;line-height:24px;color:${EMAIL_BRAND.textBody};font-family:${EMAIL_FONT};">We received a request to reset the password for your <b style="color:${EMAIL_BRAND.textMain};">Omari.to</b> account <b style="color:${EMAIL_BRAND.textMain};">(${email})</b>. Enter this 6-digit code to choose a new password:</p>

                        <p style="margin:26px 0 10px 0;text-align:center;font-size:10px;letter-spacing:2.5px;font-weight:700;color:${EMAIL_BRAND.goldText};font-family:${EMAIL_FONT};">6-DIGIT CODE</p>

                        <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:0 auto;">
                            <tr>
                                ${digitRow}
                            </tr>
                        </table>

                        <div style="text-align:center;margin-top:24px;">
                            <span style="display:inline-block;background-color:${EMAIL_BRAND.goldPill};border-radius:999px;padding:8px 18px;font-size:12.5px;font-weight:600;color:${EMAIL_BRAND.goldText};font-family:${EMAIL_FONT};">This code expires in 10 minutes</span>
                        </div>

                        <div style="margin-top:22px;background-color:#faf6ec;border-left:3px solid ${EMAIL_BRAND.gold};border-radius:8px;padding:13px 16px;font-size:13px;line-height:21px;color:#6b5d33;font-family:${EMAIL_FONT};">
                            <b>Security tip:</b> Never share this code with anyone &mdash; the Omari.to team will never ask for it.
                        </div>

                        <p style="margin:24px 0 0 0;font-size:12.5px;line-height:20px;color:${EMAIL_BRAND.textMuted};font-family:${EMAIL_FONT};">If you didn&rsquo;t request a password reset, you can safely ignore this email &mdash; your password will stay the same.</p>
                    </td>
                </tr>

                <!-- FOOTER -->
                <tr>
                    <td align="center" style="background-color:${EMAIL_BRAND.dark};padding:24px 20px;">
                        ${omariWordmark(15)}
                        <p style="margin:9px 0 0 0;font-size:11px;color:#8b8b8b;font-family:${EMAIL_FONT};">&copy; ${year} Omari.to &middot; All rights reserved</p>
                        <p style="margin:5px 0 0 0;font-size:11px;color:#8b8b8b;font-family:${EMAIL_FONT};">This is an automated message &mdash; please do not reply</p>
                    </td>
                </tr>

            </table>

            <p style="margin:18px 0 0 0;font-size:11px;line-height:18px;color:#a89f8d;font-family:${EMAIL_FONT};">You are receiving this email because a password reset was requested for this email address on Omari.to.</p>

        </td>
    </tr>
</table>

</body>
</html>`;
}

const sendResetCode = async (req, res) => {

    try {

        const { email } = req.body;

        const user = await User.findOne({
            email: email.toLowerCase()
        });

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "Email not found"
            });
        }

        // random 6 digit code
        const code = Math.floor(100000 + Math.random() * 900000).toString();

        user.resetCode = code;
        user.resetCodeExpire = Date.now() + 10 * 60 * 1000;

        await user.save();

        // SEND MAIL — Omari.to branded (TikTok style)
        const displayName = user.firstname || user.email.split("@")[0];

        const logoAttachment = getOmariLogoAttachment();

        const mailOptions = {
            from: "Omari.to <onboarding@resend.dev>",
            to: user.email,
            subject: `${code} is your Omari.to password reset code`,
            text: `Your Omari.to password reset code is ${code}. It expires in 10 minutes. If you did not request this, you can safely ignore this email.`,
            html: buildResetCodeEmail(code, displayName, user.email, Boolean(logoAttachment))
        };

        if (logoAttachment) {
            mailOptions.attachments = [logoAttachment];
        }

        await getResend().emails.send(mailOptions);

        res.json({
            success: true,
            message: "Reset code sent successfully"
        });

    }
    catch (err) {

        console.log(err);

        res.status(500).json({
            success: false,
            message: "Email send failed"
        });
    }
};


const resetPassword = async (req, res) => {

    try {

        const {
            email,
            code,
            newPassword
        } = req.body;

        const user = await User.findOne({
            email: email.toLowerCase()
        });

        if (!user) {
            return res.status(404).json({
                success: false,
                message: "User not found"
            });
        }

        if (user.resetCode !== code) {
            return res.status(400).json({
                success: false,
                message: "Invalid code"
            });
        }

        if (Date.now() > user.resetCodeExpire) {
            return res.status(400).json({
                success: false,
                message: "Code expired"
            });
        }

        const hash = await bcrypt.hash(newPassword, 10);

        user.password = hash;

        user.resetCode = null;
        user.resetCodeExpire = null;

        await user.save();

        res.json({
            success: true,
            message: "Password changed successfully"
        });

    } catch (err) {

        console.log(err);

        res.status(500).json({
            success: false,
            message: "Reset failed"
        });
    }
};



// ================= SAVE MESSAGE =================
const saveMessage = async (req, res) => {
    try {
        const token = req.cookies.token;
        if (!token) {
            return res.status(401).json({ success: false, message: "Login required" });
        }

        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const user = await User.findById(decoded.id);

        if (!user) {
            return res.status(404).json({ success: false, message: "User not found" });
        }

        const { country, city, message } = req.body;

        const newMessage = new Message({
            userId: user._id,
            firstname: user.firstname,
            email: user.email,
            country,
            city,
            message
        });

        await newMessage.save();

        res.json({ success: true, message: "Message saved successfully" });

    } catch (err) {
        console.log(err);
        res.status(500).json({ success: false, message: "Message save failed" });
    }
};

module.exports = {
    homePage,
    signupUser,
    loginUser,
    getUser,
    deleteAccount,
    updateUser,
    sendResetCode,
    resetPassword,
    saveMessage
};

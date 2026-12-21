const fs = require('fs');

const newHead = `<!DOCTYPE html>
<html lang="en">
<head>
    <meta http-equiv="Content-Security-Policy" content="
        default-src 'self' https:;
        script-src 'self' 'unsafe-inline' https://www.youtube.com https://www.youtube-nocookie.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com;
        style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com;
        font-src 'self' data: https://fonts.gstatic.com https://fonts.googleapis.com https://cdnjs.cloudflare.com;
        img-src 'self' data: https:;
        media-src 'self' https://www.tiktok.com https://www.tiktokcdn.com https://v16.tiktokcdn.com https://v19.tiktokcdn.com;
        frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com;
        connect-src 'self' https://www.tiktok.com https://api.tiktok.com;
        frame-ancestors 'none';
        base-uri 'self';
        form-action 'self';
    ">
    <meta http-equiv="X-Content-Type-Options" content="nosniff">
    <meta http-equiv="X-Frame-Options" content="SAMEORIGIN">
    <meta http-equiv="Referrer-Policy" content="strict-origin-when-cross-origin">
    <meta http-equiv="Permissions-Policy" content="accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()">
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <link rel="stylesheet" href="/Codes/style.css">
    <link rel="icon" href="/Public/Images/Logo.png">
    <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600&family=Poppins:wght@300;400;500&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.0/css/all.min.css">
    <link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/toastify-js/src/toastify.min.css">
    <script src="https://cdn.jsdelivr.net/npm/toastify-js"></script>
    <style>`;

const fs = require('fs');
const fileContent = fs.readFileSync('F:\\TikTok Web\\Codes\\player.html', 'utf8');
const headEnd = fileContent.indexOf('</head>');
const oldHead = fileContent.substring(0, headEnd + 7);

if (fileContent.includes(oldHead)) {
    const newContent = fileContent.replace(oldHead, newHead);
    fs.writeFileSync('F:\\TikTok Web\\Codes\\player.html', fileContent.replace(oldHead, newHead), 'utf8');
    console.log('CSP headers added successfully');
} else {
    console.log('Old head not found');
}
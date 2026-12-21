const fs = require('fs');

const newHead = '<!DOCTYPE html>\n<html lang="en">\n<head>\n    <meta http-equiv="Content-Security-Policy" content="\n        default-src \'self\' https:;\n        script-src \'self\' \'unsafe-inline\' https://www.youtube.com https://www.youtube-nocookie.com https://cdn.jsdelivr.net https://cdnjs.cloudflare.com https://unpkg.com;\n        style-src \'self\' \'unsafe-inline\' https://fonts.googleapis.com https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://unpkg.com;\n        font-src \'self\' data: https://fonts.gstatic.com https://fonts.googleapis.com https://cdnjs.cloudflare.com;\n        img-src \'self\' data: https:;\n        media-src \'self\' https://www.tiktok.com https://www.tiktokcdn.com https://v16.tiktokcdn.com https://v19.tiktokcdn.com;\n        frame-src \'self\' https://www.youtube.com https://www.youtube-nocookie.com;\n        connect-src \'self\' https://www.tiktok.com https://api.tiktok.com;\n        frame-ancestors \'none\';\n        base-uri \'self\';\n        form-action \'self\';\n    ">\n    <meta http-equiv=\"X-Content-Type-Options\" content=\"nosniff\">\n    <meta http-equiv=\"X-Frame-Options\" content=\"SAMEORIGIN\">\n    <meta http-equiv=\"Referrer-Policy\" content=\"strict-origin-when-cross-origin\">\n    <meta http-equiv=\"Permissions-Policy\" content=\"accelerometer=(), camera=(), geolocation=(), gyroscope=(), magnetometer=(), microphone=(), payment=(), usb=()\">\n    <meta charset=\"UTF-8\">\n    <meta name=\"viewport\" content=\"width=device-width, initial-scale=1.0\">\n    <link rel=\"stylesheet\" href=\"/Codes/style.css\">\n    <link rel=\"icon\" href=\"/Public/Images/Logo.png\">\n    <link href=\"https://fonts.googleapis.com/css2?family=Playfair+Display:wght@600&family=Poppins:wght@300;400;500&display=swap\" rel=\"stylesheet\">\n    <link rel=\"stylesheet\" href=\"https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.0/css/all.min.css\">\n    <link rel=\"stylesheet\" href=\"https://cdn.jsdelivr.net/npm/toastify-js/src/toastify.min.css\">\n    <script src=\"https://cdn.jsdelivr.net/npm/toastify-js\"></script>\n    <style>';

const fs = require('fs');
const fileContent = fs.readFileSync('F:\\TikTok Web\\Codes\\player.html', 'utf8');
const headEnd = fileContent.indexOf('</head>');
const oldHead = fileContent.substring(0, headEnd + 7);

if (fileContent.includes(oldHead)) {
    const newContent = fileContent.replace(oldHead, newHead);
    fs.writeFileSync('F:\\TikTok Web\\Codes\\player.html', newContent, 'utf8');
    console.log('CSP headers added successfully');
} else {
    console.log('Old head not found');
}
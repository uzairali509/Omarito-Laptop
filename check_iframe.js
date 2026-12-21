const fs = require('fs');
const content = fs.readFileSync('F:\\TikTok Web\\Codes\\player.html', 'utf8');
const idx = content.indexOf('<iframe id="youtubeIframe"');
if (idx !== -1) {
    console.log('Found iframe at:', idx);
    console.log(content.substring(idx, idx + 200));
}
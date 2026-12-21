const http = require('http');

http.get({ hostname: 'localhost', port: 3000, path: '/Codes/About.html' }, (res) => {
  let d = '';
  res.on('data', c => d += c);
  res.on('end', () => {
    const hasAsia = d.includes('id="asiaRank"');
    const hasWorld = d.includes('id="worldRank"');
    const hasKz = d.includes('id="kzRank"');
    console.log('About page loaded');
    console.log('Has asiaRank:', hasAsia);
    console.log('Has worldRank:', hasWorld);
    console.log('Has kzRank:', hasKz);
    const idx = d.indexOf('asiaRank');
    if (idx !== -1) console.log('asiaRank context:', d.substring(idx, idx + 200));
  });
}).on('error', console.error);
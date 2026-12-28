// Draws the icon for the home screen in three sizes: node export/make-icons.mjs (run inside viewer/)
import sharp from "sharp";
const svg = (s) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${s}" height="${s}" viewBox="0 0 100 100"><rect width="100" height="100" fill="#1d211c"/><path d="M36 76V44a14 14 0 0 1 28 0v32z" fill="#d9b36c"/><path d="M50 30v46" stroke="#1d211c" stroke-width="1.6"/><circle cx="58" cy="56" r="1.9" fill="#1d211c"/><path d="M26 76h48" stroke="#eeece2" stroke-width="3.4" stroke-linecap="round"/></svg>`);
for (const s of [180, 192, 512]) await sharp(svg(s)).png().toFile(`public/icon-${s}.png`);

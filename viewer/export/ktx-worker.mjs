// Turns one picture into KTX2, in a thread of its own: see textures.mjs
import { parentPort } from "node:worker_threads";
import { encodeToKTX2 } from "ktx2-encoder";
import sharp from "sharp";

const imageDecoder = async (buffer) => {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data: new Uint8Array(data), width: info.width, height: info.height };
};
parentPort.on("message", async ({ id, src, options }) => {
  try {
    const data = await encodeToKTX2(src, { ...options, imageDecoder });
    parentPort.postMessage({ id, data });
  } catch (e) { parentPort.postMessage({ id, error: String(e?.stack ?? e) }); }
});

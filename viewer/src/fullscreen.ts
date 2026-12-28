/** Full screen, including the older spelling that iPads still use. iPhones have no way to do this from a page. */
type Doc = Document & { webkitFullscreenEnabled?: boolean; webkitFullscreenElement?: Element | null; webkitExitFullscreen?: () => void };
type Root = HTMLElement & { webkitRequestFullscreen?: () => void };
const doc = document as Doc, root = document.documentElement as Root;

export const canFillScreen = (): boolean => Boolean(doc.fullscreenEnabled || doc.webkitFullscreenEnabled);
export const fillsScreen = (): boolean => Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
/** Started from the home screen: there is no browser bar to get rid of. */
export const opensAsApp = (): boolean => matchMedia("(display-mode: fullscreen), (display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

export async function toggleFullscreen(): Promise<void> {
  if (fillsScreen()) await (doc.exitFullscreen ? doc.exitFullscreen() : doc.webkitExitFullscreen?.());
  else await (root.requestFullscreen ? root.requestFullscreen({ navigationUI: "hide" }) : root.webkitRequestFullscreen?.());
}

export function onFullscreenChange(f: () => void): void {
  for (const e of ["fullscreenchange", "webkitfullscreenchange"]) document.addEventListener(e, f);
}

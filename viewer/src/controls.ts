/** Thumbs, mouse and keys. Knows nothing about three.js, only screen points and angles. */
const KEYS: Record<string, [number, number]> = {
  KeyW: [0, 1], ArrowUp: [0, 1], KeyS: [0, -1], ArrowDown: [0, -1],
  KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0],
};
const STICK = 56;                                     // px from the middle to full speed
const LIMIT = 1.45;                                   // rad up and down
const TAP = { ms: 350, px: 12 };                      // shorter and stiller than this is a tap, not a push of the thumb

export class Controls {
  /** Heading in radians, 0 looks along -z; positive turns left. */
  yaw = 0;
  pitch = 0;
  enabled = false;
  onFirstUse: (() => void) | null = null;
  /** A tap or click: screen point in pixels, or null for the middle of the view (mouse caught by the page, or the key E). */
  onTap: ((at: { x: number; y: number } | null) => void) | null = null;
  private readonly keys = new Set<string>();
  private move: { id: number; x: number; y: number; dx: number; dy: number } | null = null;
  private look: { id: number; x: number; y: number } | null = null;
  private readonly taps = new Map<number, { x: number; y: number; t: number; caught: boolean }>();

  constructor(private readonly area: HTMLElement, private readonly stick: HTMLElement) {
    area.addEventListener("pointerdown", this.down);
    area.addEventListener("pointermove", this.drag);
    for (const e of ["pointerup", "pointercancel", "lostpointercapture"] as const) area.addEventListener(e, this.up);
    addEventListener("keydown", (e) => {
      if (e.metaKey) this.keys.clear();               // a Mac does not report letters let go while Cmd is down
      if (document.activeElement instanceof HTMLSelectElement) return;      // choosing in the open list of places
      if (!this.enabled || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.code === "KeyE" && !e.repeat) this.onTap?.(null);
      if (!(e.code in KEYS)) return;
      if (e.target instanceof HTMLButtonElement && e.code.startsWith("Arrow")) e.target.blur();
      e.preventDefault();
      this.keys.add(e.code);
      this.onFirstUse?.();
    });
    addEventListener("keyup", (e) => this.keys.delete(e.code));
    addEventListener("blur", () => this.release());
    addEventListener("mousemove", (e) => {
      if (document.pointerLockElement === this.area) this.turn(e.movementX, e.movementY, 0.0022);
    });
    // no page zoom, no scrolling, no long-press menu
    for (const e of ["gesturestart", "gesturechange", "contextmenu"]) document.addEventListener(e, (x) => x.preventDefault());
    document.addEventListener("touchmove", (e) => { if (e.touches.length > 1 || this.enabled) e.preventDefault(); }, { passive: false });
  }

  /** Movement in the direction of view: x to the right, y forward, length 0..1. */
  get wish(): { x: number; y: number } {
    let x = 0, y = 0;
    for (const k of this.keys) { x += KEYS[k]![0]; y += KEYS[k]![1]; }
    if (this.move) { x += this.move.dx; y -= this.move.dy; }
    const l = Math.hypot(x, y);
    return l > 1 ? { x: x / l, y: y / l } : { x, y };
  }

  release(): void {
    this.keys.clear();
    this.move = this.look = null;
    this.taps.clear();
    this.stick.hidden = true;
  }

  private turn(dx: number, dy: number, k: number): void {
    this.yaw -= dx * k;
    this.pitch = Math.max(-LIMIT, Math.min(LIMIT, this.pitch - dy * k));
  }

  private readonly down = (e: PointerEvent): void => {
    if (!this.enabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    e.preventDefault();
    this.onFirstUse?.();
    this.taps.set(e.pointerId, { x: e.clientX, y: e.clientY, t: e.timeStamp, caught: document.pointerLockElement === this.area });
    try { this.area.setPointerCapture(e.pointerId); } catch { /* synthetic pointers cannot be captured */ }
    if (e.pointerType === "mouse") {
      this.look = { id: e.pointerId, x: e.clientX, y: e.clientY };
      void Promise.resolve(this.area.requestPointerLock?.()).catch(() => undefined);
    } else if (e.clientX < innerWidth / 2 && !this.move) {
      this.move = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0 };
      this.stick.style.transform = `translate(${e.clientX}px, ${e.clientY}px)`;
      this.knob(0, 0);
      this.stick.hidden = false;
    } else if (!this.look) this.look = { id: e.pointerId, x: e.clientX, y: e.clientY };
  };

  private readonly drag = (e: PointerEvent): void => {
    const tap = this.taps.get(e.pointerId);
    if (tap && !tap.caught && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > TAP.px) this.taps.delete(e.pointerId);
    if (this.move?.id === e.pointerId) {
      let dx = (e.clientX - this.move.x) / STICK, dy = (e.clientY - this.move.y) / STICK;
      const l = Math.hypot(dx, dy);
      if (l > 1) { dx /= l; dy /= l; }
      const dead = l < 0.12;
      this.move.dx = dead ? 0 : dx;
      this.move.dy = dead ? 0 : dy;
      this.knob(dx, dy);
    } else if (this.look?.id === e.pointerId && document.pointerLockElement !== this.area) {
      this.turn(e.clientX - this.look.x, e.clientY - this.look.y, e.pointerType === "mouse" ? 0.004 : 0.0052);
      this.look.x = e.clientX;
      this.look.y = e.clientY;
    }
  };

  private readonly up = (e: PointerEvent): void => {
    if (this.move?.id === e.pointerId) { this.move = null; this.stick.hidden = true; }
    if (this.look?.id === e.pointerId) this.look = null;
    if (e.type === "lostpointercapture") return;     // also comes when the page catches the mouse: the button is still down
    const tap = this.taps.get(e.pointerId);
    this.taps.delete(e.pointerId);
    if (tap && e.type === "pointerup" && this.enabled && e.timeStamp - tap.t < TAP.ms) this.onTap?.(tap.caught ? null : { x: tap.x, y: tap.y });
  };

  private knob(x: number, y: number): void {
    (this.stick.firstElementChild as HTMLElement).style.transform = `translate(${x * STICK}px, ${y * STICK}px)`;
  }
}

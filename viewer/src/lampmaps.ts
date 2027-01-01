import {
  AddEquation, BufferAttribute, BufferGeometry, Camera, CustomBlending, LinearFilter, LinearMipmapLinearFilter, Mesh, OneFactor, Scene, ShaderMaterial, SRGBColorSpace, Texture, WebGLRenderer, WebGLRenderTarget,
} from "three";
import { type Lamps, MOST } from "./lamps";

/**
 * The light of the lamps on walls, floors and other large faces. Every group of lamps comes as blocks cut out of a light map, in grey and without those that stay
 * dark. Whenever a lamp is switched, all blocks of the groups that are on are added up, each in its colour, into one light map: after that a lamp costs nothing.
 */
export class LampMaps {
  readonly targets: WebGLRenderTarget[];
  private readonly scenes: Scene[];
  private readonly eye = new Camera();

  constructor(lamps: Lamps, private readonly atlases: Texture[]) {
    const { maps, scale, blocks, block, atlas } = lamps.info, across = atlas / block, each = across * across * 3;
    for (const t of atlases) { t.generateMipmaps = false; t.minFilter = t.magFilter = LinearFilter; t.colorSpace = SRGBColorSpace; }
    this.targets = maps.map(([size]) => new WebGLRenderTarget(size, size, { colorSpace: SRGBColorSpace, generateMipmaps: true, minFilter: LinearMipmapLinearFilter, depthBuffer: false }));
    this.scenes = maps.map(([size, most], k) => {
      const scene = new Scene(), wide = size / block;
      for (const [a, picture] of atlases.entries()) {
        const at: number[] = [], from: number[] = [], what: number[] = [], index: number[] = [];
        for (let i = 0; i + 3 < blocks.length; i += 4) {
          const [map, lamp, to, place] = blocks.slice(i, i + 4) as [number, number, number, number];
          if (map !== k || Math.floor(place / each) !== a) continue;
          const n = at.length / 3, q = place % each, channel = Math.floor(q / (across * across)), s = q % (across * across), bright = scale.find((x) => x[0] === k && x[1] === lamp)![2] / most;
          for (const [x, y] of [[0, 0], [1, 0], [0, 1], [1, 1]] as const) {
            at.push((((to % wide) + x) / wide) * 2 - 1, ((Math.floor(to / wide) + y) / wide) * 2 - 1, 0);      // the first row of a picture is the lowest of a target
            from.push(((s % across) + x) * block, (Math.floor(s / across) + y) * block);
            what.push(lamp, channel, bright);
          }
          index.push(n, n + 1, n + 2, n + 2, n + 1, n + 3);
        }
        if (!index.length) continue;
        const g = new BufferGeometry().setIndex(index).setAttribute("position", new BufferAttribute(new Float32Array(at), 3)).setAttribute("from", new BufferAttribute(new Float32Array(from), 2)).setAttribute("what", new BufferAttribute(new Float32Array(what), 3));
        const mesh = new Mesh(g, new ShaderMaterial({
          uniforms: { lampTint: lamps.tint, atlas: { value: picture } }, depthTest: false, depthWrite: false, transparent: true, toneMapped: false,
          blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneFactor,
          vertexShader: `
            uniform vec3 lampTint[ ${MOST} ];
            attribute vec2 from; attribute vec3 what;
            varying vec2 place; varying vec3 tint, channel;
            void main() {
              tint = lampTint[ int( what.x + 0.5 ) ] * what.z;
              channel = vec3( what.y < 0.5, abs( what.y - 1.0 ) < 0.5, what.y > 1.5 );
              place = from;
              // what is off goes out of the picture
              gl_Position = tint.r + tint.g + tint.b > 0.0 ? vec4( position.xy, 0.0, 1.0 ) : vec4( 2.0, 2.0, 0.0, 1.0 );
            }`,
          fragmentShader: `
            uniform sampler2D atlas;
            varying vec2 place; varying vec3 tint, channel;
            void main() { gl_FragColor = vec4( tint * dot( texelFetch( atlas, ivec2( place ), 0 ).rgb, channel ), 1.0 ); }`,
        }));
        mesh.frustumCulled = false;
        scene.add(mesh);
      }
      return scene;
    });
  }

  /** Adds up the lamps that are on. */
  draw(renderer: WebGLRenderer): void {
    const before = renderer.getRenderTarget(), alpha = renderer.getClearAlpha(), auto = renderer.autoClear;
    renderer.setClearAlpha(0);
    renderer.autoClear = true;
    for (const [k, t] of this.targets.entries()) {
      renderer.setRenderTarget(t);
      renderer.render(this.scenes[k]!, this.eye);
    }
    renderer.setRenderTarget(before);
    renderer.setClearAlpha(alpha);
    renderer.autoClear = auto;
  }

  dispose(): void {
    for (const t of this.targets) t.dispose();
    for (const t of this.atlases) t.dispose();
    for (const s of this.scenes) s.traverse((o) => { if ((o as Mesh).isMesh) { (o as Mesh).geometry.dispose(); ((o as Mesh).material as ShaderMaterial).dispose(); } });
  }
}

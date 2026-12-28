import { AdditiveBlending, BufferAttribute, BufferGeometry, DoubleSide, Mesh, ShaderMaterial, Vector3 } from "three";

/** A long narrow thing that shines, such as a strip of LEDs, as the export lists it: both ends as in Blender, width, colour, and the layout it belongs to (-1 = all). */
export type Strip = [ax: number, ay: number, az: number, bx: number, by: number, bz: number, width: number, r: number, g: number, b: number, layout: number];

/** For each strip, whether its two ends are free. Where the next piece of the same line follows, a rounded end would show as a bright knot. */
export function freeEnds(list: Strip[]): [boolean, boolean][] {
  const p = list.map((s) => [new Vector3(s[0], s[1], s[2]), new Vector3(s[3], s[4], s[5])] as const), d = p.map(([a, b]) => b.clone().sub(a).normalize());
  return p.map((ends, i) => ends.map((e) => !p.some((o, j) => j !== i && list[i]![10] === list[j]![10] && Math.abs(d[i]!.dot(d[j]!)) > 0.99 && o.some((q) => q.distanceTo(e) < 0.01))) as [boolean, boolean]);
}

/**
 * The shine round light strips. A screen cannot show how bright they are, and from afar they are thinner than a pixel; an eye sees a line with a halo.
 * Each strip is a ribbon that turns towards the camera: a core that never gets much thinner than a pixel, and a soft edge that is added to what lies behind.
 */
export function halo(list: Strip[], reach = 0.13): Mesh {
  const position: number[] = [], other: number[] = [], side: number[] = [], tint: number[] = [], index: number[] = [], free = freeEnds(list);
  for (const [i, [ax, ay, az, bx, by, bz, width, r, g, b]] of list.entries()) {
    const k = position.length / 3, A = [ax, az, -ay], B = [bx, bz, -by];      // Blender's x, y, z are three's x, -z, y
    for (const end of [0, 1]) for (const w of [-1, 1]) {
      position.push(...(end ? B : A));
      other.push(...(end ? A : B));
      side.push(w, end ? 1 : -1, width / 2, free[i]![end]! ? 1 : 0);
      tint.push(r, g, b);
    }
    index.push(k, k + 1, k + 2, k + 2, k + 1, k + 3);
  }
  const g = new BufferGeometry().setIndex(index);
  for (const [name, a, n] of [["position", position, 3], ["other", other, 3], ["side", side, 4], ["tint", tint, 3]] as const) g.setAttribute(name, new BufferAttribute(new Float32Array(a), n));
  const m = new ShaderMaterial({
    transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide, uniforms: { reach: { value: reach } },
    vertexShader: `
      attribute vec3 other, tint;
      attribute vec4 side;                                                       // left or right, first or last end, half width, free end
      uniform float reach;
      varying float across, along, size, wide, core, soft; varying vec3 shade;
      void main() {
        vec3 p = ( modelViewMatrix * vec4( position, 1.0 ) ).xyz, q = ( modelViewMatrix * vec4( other, 1.0 ) ).xyz;
        vec3 d = normalize( p - q ) * side.y;                                    // from the first end to the last
        float near = max( 0.05, - p.z ), pixel = near * 0.0011;                  // about one pixel at this distance
        wide = max( reach, 7.0 * pixel );
        size = distance( p, q );
        across = side.x;
        along = ( side.y > 0.0 ? size : 0.0 ) + side.y * side.w * wide;
        core = max( side.z, 0.9 * pixel ); soft = pixel; shade = tint;
        p += normalize( cross( d, normalize( p ) ) ) * side.x * wide + d * side.y * side.w * wide;
        gl_Position = projectionMatrix * vec4( p * ( 1.0 - 0.025 / near ), 1.0 );  // a little in front of the strip itself
      }`,
    fragmentShader: `
      varying float across, along, size, wide, core, soft; varying vec3 shade;
      #ifdef TONE_MAPPING
        #define EYES toneMappingExposure
      #else
        #define EYES 1.0                                                       // while a reflection is taken
      #endif
      void main() {
        float past = max( 0.0, max( - along, along - size ) ), x = abs( across ) * wide;
        float line = ( 1.0 - smoothstep( core, core + 1.2 * soft, x ) ) * ( 1.0 - smoothstep( 0.0, soft, past ) );
        float near = 1.0 - min( 1.0, length( vec2( x, past ) ) / wide );
        // the halo looks the same however bright the picture is, or it would swallow the room as soon as the eyes get used to the dark
        vec3 hue = shade / max( 1e-3, max( shade.r, max( shade.g, shade.b ) ) );
        gl_FragColor = vec4( shade * line + hue * 0.11 * near * near * near / max( 0.05, EYES ), 1.0 );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const o = new Mesh(g, m);
  o.frustumCulled = false;                            // it is wider than its geometry says
  o.renderOrder = 3;
  return o;
}

/// <reference types="vite/client" />
declare module "*.glb?url" { const url: string; export default url; }
declare module "*.wasm?url" { const url: string; export default url; }
declare module "virtual:places" {
  import type { ModelEntry } from "./models";
  export const models: ModelEntry[];
  /** Old names of places and the address they have now. */
  export const moved: Record<string, string>;
  export const title: string;
}

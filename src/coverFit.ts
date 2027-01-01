/** Never zoom a banner or square into a portrait card: use the whole image.
 * Until the source reports dimensions, contain rather than cropping a possibly landscape asset. */
export function shouldCropPortrait(emulation: boolean, tileAspect: number, sourceAspect?: number): boolean {
  return !emulation && tileAspect < 1 && sourceAspect != null && Number.isFinite(sourceAspect)
    && sourceAspect > 0 && sourceAspect < 1;
}

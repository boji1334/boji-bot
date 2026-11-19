/** Pixel checks for the actual rendered rail, rather than just its CSS declarations. */
import assert from 'node:assert/strict';
import {PNG} from 'pngjs';

export async function checkEffortTrack(slider, index, {freeze = true} = {}) {
  const box = await slider.boundingBox();
  const knob = await slider.locator('.stops-knob').boundingBox();
  assert.ok(box && knob, 'Slider and knob must be visible');
  const center = knob.x + knob.width / 2 - box.x;
  const expected = box.height / 2 + (box.width - box.height) * index / 5;
  assert.ok(Math.abs(center - expected) < 1.5, 'Knob follows the selected stop');
  const image = PNG.sync.read(await slider.screenshot(freeze ? {animations: 'disabled'} : {}));
  const sx = image.width / box.width;
  const sy = image.height / box.height;
  const sample = (from, to) => {
    let count = 0, colored = 0, maxChroma = 0;
    for (let y = Math.ceil(5 * sy); y < Math.floor((box.height - 5) * sy); y++) {
      for (let x = Math.ceil(from * sx); x < Math.floor(to * sx); x++) {
        const offset = (y * image.width + x) * 4;
        const rgb = Array.from(image.data.subarray(offset, offset + 3));
        const chroma = Math.max(...rgb) - Math.min(...rgb);
        count++; if (chroma > 12) colored++; maxChroma = Math.max(maxChroma, chroma);
      }
    }
    return {pixels: count, colored, maxChroma};
  };
  const right = sample(center + knob.width / 2 + 5, box.width - 5);
  const left = sample(5, center - knob.width / 2 - 5);
  if (right.pixels) assert.equal(right.colored, 0, `Unselected right rail must be neutral at stop ${index}: ${JSON.stringify(right)}`);
  if (left.pixels) assert.ok(left.colored / left.pixels > .8, `Selected left rail must be colored at stop ${index}: ${JSON.stringify(left)}`);
  assert.equal(await slider.getAttribute('aria-valuenow'), String(index));
  return {index, width: box.width, knobCenter: Math.round(center), left, right};
}

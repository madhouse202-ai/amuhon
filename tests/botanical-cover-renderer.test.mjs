import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import sharp from "sharp";

import {
  BOTANICAL_COVER_ARTWORK_URL,
  BOTANICAL_PANEL_RESOLUTION_DPI,
  BOTANICAL_SAFE_INSET_MM,
  recolorBotanicalArtworkPixels,
} from "../lib/cover-renderer.ts";

test("the botanical art asset has matched A6 panels and records its source detail honestly", async () => {
  const bytes = await readFile(new URL("../public/covers/botanical-letterpress.png", import.meta.url));
  const metadata = await sharp(bytes).metadata();

  assert.equal(BOTANICAL_COVER_ARTWORK_URL, "/covers/botanical-letterpress.png");
  assert.equal(metadata.width, 1506);
  assert.equal(metadata.height, 1045);
  assert.equal(BOTANICAL_PANEL_RESOLUTION_DPI, 191);
  assert.equal(BOTANICAL_SAFE_INSET_MM, 3);
});

test("blue and green recolor the red ink while preserving paper pixels and alpha", () => {
  const source = new Uint8ClampedArray([
    253, 219, 175, 255, // unprinted paper
    192, 41, 17, 255,   // solid red ink
    218, 127, 90, 128,  // antialiased ink
  ]);
  const red = recolorBotanicalArtworkPixels(source.slice(), "red");
  const blue = recolorBotanicalArtworkPixels(source.slice(), "blue");
  const green = recolorBotanicalArtworkPixels(source.slice(), "green");

  assert.deepEqual([...red], [...source]);
  assert.deepEqual([...blue.slice(0, 4)], [...source.slice(0, 4)]);
  assert.deepEqual([...green.slice(0, 4)], [...source.slice(0, 4)]);
  assert.deepEqual([...blue.slice(4, 8)], [49, 95, 143, 255]);
  assert.deepEqual([...green.slice(4, 8)], [71, 112, 78, 255]);
  assert.ok(blue[8] < blue[9] && blue[10] > blue[8], "antialiased lines should retain a blue hue");
  assert.ok(green[9] > green[8] && green[9] > green[10], "antialiased lines should retain a green hue");
  assert.equal(blue[11], 128);
  assert.equal(green[11], 128);
});

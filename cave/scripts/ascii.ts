// Prints a generated map as text: . floor, , dirt, # rock, @ bedrock, o ore, * crystal, H hall.
import { H, W, cellAt, createGame } from "../src/shared/sim";

const game = createGame(Number(process.argv[2] ?? 1));
const glyph = [".", ",", "#", "@", "o", "*"];
for (let y = 0; y < H; y++) {
  let row = "";
  for (let x = 0; x < W; x++) {
    const c = cellAt(x, y);
    row += game.blocked[c] ? "H" : glyph[game.cells[c]];
  }
  console.log(row);
}

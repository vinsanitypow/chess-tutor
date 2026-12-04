# Chess Tutor

A chess coach that talks to you **during** the game, not after it.

**Play it:** https://vinsanitypow.github.io/chess-tutor/

After each of your moves it asks two quick questions:

- **Why did you play it?** Tap a reason: develop, king safety, win material, trade, attack,
  defend, escape, check, or gut feeling.
- **What will your opponent play?** Make their move on the board as your guess.

Then it checks both against Stockfish and tells you what your move actually did: whether your
reason holds up, what you missed, the better move and why, and whether you read your opponent
right. When a move is a mistake, the card leads with *why*, and you can play the line on the
board to see it.

## Features

- **In-game coaching** with reason tags and reply predictions, graded by Stockfish.
- **Every claim comes from the position.** Hanging pieces, forks, attacks and material are
  computed from the board and confirmed by the engine before you see them.
- **Openings:** the opening's name as you play, book moves, where your move leads, and a note
  when either side leaves the known lines.
- **Practice mode:** pick an opening (search by name or ECO code) and a colour, and drill it.
  The opponent follows the line, and the tutor tells you when you leave it.
- **Undo and Try again**, a line player for the engine's lines, and a "critical moments only"
  mode that asks only when the position calls for care.
- **Works on a phone and offline.** Install it from your browser ("Add to Home Screen"); after
  the first visit it plays without a connection. Your game, settings and practice opening are
  saved on your device.
- **Free, no account, no server.** Everything, including the engine, runs in your browser.

## Run it locally

You need Node.js 22 or newer.

```sh
npm ci           # also copies the Stockfish files and builds the opening tree
npm run dev      # http://localhost:5173
```

To build the static site:

```sh
npm run build    # output in dist/
npm run preview  # serve the build (the offline service worker runs only in builds)
```

## Credits

- [Stockfish](https://stockfishchess.org/), via the
  [stockfish](https://github.com/nmrugg/stockfish.js) npm package (lite, single-threaded
  WebAssembly build). GPL-3.0.
- [chessops](https://github.com/niklasf/chessops): chess rules and move generation. GPL-3.0.
- [chessground](https://github.com/lichess-org/chessground): the board, from Lichess. GPL-3.0.
- [lichess-org/chess-openings](https://github.com/lichess-org/chess-openings): opening names
  and lines, CC0 1.0 (see `data/openings/`).

## License

GPL-3.0. See [LICENSE](LICENSE).

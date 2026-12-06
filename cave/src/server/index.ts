import { existsSync } from "node:fs";
import { join } from "node:path";
import { defineRoom, defineServer } from "colyseus";
import express from "express";
import { CaveRoom } from "./CaveRoom";

const port = Number(process.env.PORT ?? 2571);
const host = process.env.HOST ?? "0.0.0.0";
const clientDir = process.env.CLIENT_DIR ?? join(import.meta.dirname, "client");

const server = defineServer({
  rooms: {
    cave: defineRoom(CaveRoom),
  },
  express: (app) => {
    app.get("/health", (_req, res) => {
      res.json({ ok: true });
    });
    if (existsSync(clientDir)) {
      app.use(express.static(clientDir, { index: "index.html", maxAge: "1h" }));
    }
  },
});

await server.listen(port, host);
console.log(`cave listening on http://${host}:${port}`);

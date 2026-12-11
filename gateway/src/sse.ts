// Flux SSE vers le front. Retour visible immédiat (`start`), battement toutes les 15 s pour que
// nginx et les proxys ne coupent pas la connexion (voir `X-Accel-Buffering: no`).

import type { Response } from "express";

export class SseStream {
  private readonly res: Response;
  private readonly ping: NodeJS.Timeout;
  private ended = false;

  constructor(res: Response, pingIntervalMs = 15_000) {
    this.res = res;
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();
    this.ping = setInterval(() => this.comment("ping"), pingIntervalMs);
    this.ping.unref();
    res.on("close", () => this.stop());
  }

  get closed(): boolean {
    return this.ended || this.res.writableEnded || this.res.destroyed;
  }

  send(event: string, data: unknown): void {
    if (this.closed) return;
    this.res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  }

  private comment(text: string): void {
    if (!this.closed) this.res.write(`: ${text}\n\n`);
  }

  private stop(): void {
    this.ended = true;
    clearInterval(this.ping);
  }

  end(): void {
    const wasOpen = !this.closed;
    this.stop();
    if (wasOpen) this.res.end();
  }
}

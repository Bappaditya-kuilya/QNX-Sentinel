#!/usr/bin/env python3
"""QNX Sentinel — Host One-Way TCP-to-WebSocket Relay (PRD §10.2, Security S6).

Connects to the QNX target's read-only TCP JSONL telemetry server (`sentinel-bridge`, port 9100),
and fans out live JSON lines over WebSocket to local browser dashboards on 127.0.0.1:8080.
Inbound browser messages are ignored so no UI client can inject commands into QNX.
"""

from __future__ import annotations

import argparse
import asyncio
from typing import Set

import uvicorn
from fastapi import FastAPI, WebSocket, WebSocketDisconnect

app = FastAPI(title="QNX Sentinel Telemetry Relay")
CLIENTS: Set[WebSocket] = set()
TARGET_HOST = "127.0.0.1"
TARGET_PORT = 9100


async def tcp_reader_task() -> None:
    while True:
        try:
            reader, writer = await asyncio.open_connection(TARGET_HOST, TARGET_PORT)
            print(f"[bridge_ws] connected to QNX sentinel-bridge at {TARGET_HOST}:{TARGET_PORT}")
            while True:
                line = await reader.readline()
                if not line:
                    break
                text = line.decode("utf-8", errors="replace").strip()
                if not text:
                    continue
                dead = []
                for ws in list(CLIENTS):
                    try:
                        await ws.send_text(text)
                    except Exception:
                        dead.append(ws)
                for ws in dead:
                    CLIENTS.discard(ws)
            writer.close()
            await writer.wait_closed()
        except Exception as exc:
            print(f"[bridge_ws] reconnect in 1s ({exc})")
            await asyncio.sleep(1.0)


@app.on_event("startup")
async def on_startup() -> None:
    asyncio.create_task(tcp_reader_task())


@app.get("/health")
async def health() -> dict:
    return {"status": "ok", "target": f"{TARGET_HOST}:{TARGET_PORT}", "clients": len(CLIENTS)}


@app.websocket("/ws/telemetry")
async def ws_telemetry(ws: WebSocket) -> None:
    await ws.accept()
    CLIENTS.add(ws)
    try:
        while True:
            # Drain and discard inbound frames (strictly one-way telemetry per Security S6).
            await ws.receive_text()
    except WebSocketDisconnect:
        CLIENTS.discard(ws)


def main() -> None:
    global TARGET_HOST, TARGET_PORT
    parser = argparse.ArgumentParser(description="Relay QNX sentinel-bridge TCP JSONL to local WebSockets.")
    parser.add_argument("--qnx-host", default="127.0.0.1", help="QNX target IP/hostname")
    parser.add_argument("--qnx-port", type=int, default=9100, help="QNX sentinel-bridge TCP port")
    parser.add_argument("--listen-host", default="127.0.0.1", help="Local bind address (localhost only)")
    parser.add_argument("--listen-port", type=int, default=8080, help="Local HTTP/WS port")
    args = parser.parse_args()

    TARGET_HOST = args.qnx_host
    TARGET_PORT = args.qnx_port
    uvicorn.run(app, host=args.listen_host, port=args.listen_port, log_level="info")


if __name__ == "__main__":
    main()

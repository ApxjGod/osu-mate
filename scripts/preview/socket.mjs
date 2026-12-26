// A small websocket server for the stand-ins beside this file. A message is one JSON text.
import { createHash } from "node:crypto";
import { createServer } from "node:http";

const TEXT = 1;
const CLOSE = 8;

/** One frame, whatever its length. */
function pack(kind, body) {
  const length = Buffer.alloc(body.length < 126 ? 1 : body.length < 65_536 ? 3 : 9);
  if (length.length === 1) length[0] = body.length;
  else if (length.length === 3) {
    length[0] = 126;
    length.writeUInt16BE(body.length, 1);
  } else {
    length[0] = 127;
    length.writeBigUInt64BE(BigInt(body.length), 1);
  }
  return Buffer.concat([Buffer.from([0x80 | kind]), length, body]);
}

/** The first frame of what came in (from a browser they're always masked), and what's after it. */
function unpack(bytes) {
  if (bytes.length < 6) return null;
  const short = bytes[1] & 127;
  const at = short === 126 ? 4 : short === 127 ? 10 : 2;
  if (bytes.length < at + 4) return null;
  const size = short === 126 ? bytes.readUInt16BE(2) : short === 127 ? Number(bytes.readBigUInt64BE(2)) : short;
  const end = at + 4 + size;
  if (bytes.length < end) return null;
  const mask = bytes.subarray(at, at + 4);
  return { kind: bytes[0] & 15, body: Buffer.from(bytes.subarray(at + 4, end).map((byte, i) => byte ^ mask[i % 4])), rest: bytes.subarray(end) };
}

/** `joined(client)` gives what to do with that client's messages; `client.send(message)`, `client.close(code, why)`. */
export function serve(port, path, joined = () => () => {}) {
  const clients = new Set();
  const server = createServer((_, response) => response.end("A stand-in for osu!mate's preview."));
  server.on("upgrade", (request, socket) => {
    const key = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(["HTTP/1.1 101 Switching Protocols", "Upgrade: websocket", "Connection: Upgrade", `Sec-WebSocket-Accept: ${key}`, "", ""].join("\r\n"));
    const client = {
      send: (message) => socket.write(pack(TEXT, Buffer.from(JSON.stringify(message)))),
      close: (code, why = "") => socket.end(pack(CLOSE, Buffer.concat([Buffer.from([code >> 8, code & 255]), Buffer.from(why)]))),
    };
    clients.add(client);
    for (const over of ["close", "error"]) socket.on(over, () => clients.delete(client));
    const heard = joined(client);
    let bytes = Buffer.alloc(0);
    socket.on("data", (more) => {
      bytes = Buffer.concat([bytes, more]);
      for (let frame = unpack(bytes); frame; frame = unpack(bytes)) {
        bytes = frame.rest;
        if (frame.kind === CLOSE) client.close(1000);
        else if (frame.kind === TEXT) heard(JSON.parse(frame.body.toString()));
      }
    });
  });
  server.listen(port, "127.0.0.1", () => console.log(`ws://127.0.0.1:${port}${path}`));
  return { all: (message) => clients.forEach((client) => client.send(message)) };
}

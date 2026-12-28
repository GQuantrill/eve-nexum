// supertest starts a server for each request with app.listen(0), which binds
// every interface, and then sends the request to 127.0.0.1:<port>. On macOS
// another program (an editor, Docker, a chat app) can hold that same port on
// 127.0.0.1 alone, and the kernel lets both binds stand: the request then
// goes to that program, and the test fails at random with "socket hang up"
// or a 404 that isn't ours (about one full run in three on a busy Mac).
// Binding to 127.0.0.1 itself rules that out. That bind is asynchronous, so
// the request waits for 'listening' and the URL takes the port then.
import type { Server } from 'node:http';
import { createRequire } from 'node:module';

type TestProto = {
  serverAddress(app: Server, path: string): string;
  end(fn?: unknown): unknown;
  _server?: Server;
  _loopbackPath?: string;
  url: string;
};

const PATCHED = Symbol.for('nexum.supertestLoopback');

export function bindSupertestToLoopback(): void {
  const require = createRequire(__filename);
  const Test = require('supertest/lib/test.js') as { prototype: TestProto & { [PATCHED]?: true } };
  const proto = Test.prototype;
  if (proto[PATCHED]) return;
  proto[PATCHED] = true;

  const serverAddress = proto.serverAddress;
  proto.serverAddress = function (this: TestProto, app: Server, path: string) {
    // A server the test already started: as before.
    if (app.address() || app.listening) return serverAddress.call(this, app, path);
    this._server = app.listen(0, '127.0.0.1');
    this._loopbackPath = path;
    return `http://127.0.0.1:0${path}`; // replaced once listening
  };

  const end = proto.end;
  proto.end = function (this: TestProto, fn?: unknown) {
    const server = this._server;
    if (!server || this._loopbackPath === undefined) return end.call(this, fn);
    const go = () => {
      server.off('listening', go);
      server.off('error', go); // end() then reports the connection error
      const addr = server.address();
      if (addr && typeof addr === 'object') this.url = `http://127.0.0.1:${addr.port}${this._loopbackPath}`;
      end.call(this, fn);
    };
    // Already listening when the test sends (it awaited something first).
    if (server.listening) {
      go();
    } else {
      server.once('listening', go);
      server.once('error', go);
    }
    return this;
  };
}

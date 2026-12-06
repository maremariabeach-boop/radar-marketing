import net from 'node:net';

const guardKey = Symbol.for('plunk.test.noExternalNetwork');
const globalState = globalThis as unknown as {[key: symbol]: boolean};

function isLoopbackHost(value: string): boolean {
  const host = value.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return (
    host === 'localhost' ||
    host === '::1' ||
    host === '::ffff:127.0.0.1' ||
    host === '::ffff:7f00:1' ||
    host === '0.0.0.0' ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  );
}

if (!globalState[guardKey]) {
  const originalConnect = net.Socket.prototype.connect;

  const guardedConnect = function (this: net.Socket, ...args: any[]) {
    const options = args[0];
    let host: string | undefined;

    if (typeof options === 'number') {
      host = typeof args[1] === 'string' ? args[1] : 'localhost';
    } else if (options && typeof options === 'object') {
      if (typeof options.path === 'string') {
        return originalConnect.apply(this, args as never);
      }

      const candidate = options.host ?? options.hostname ?? options.address;
      host = typeof candidate === 'string' ? candidate : undefined;
    }

    if (!host || isLoopbackHost(host)) {
      return originalConnect.apply(this, args as never);
    }

    const error = new Error(`Outbound network access is blocked in tests: ${host}`);
    (error as NodeJS.ErrnoException).code = 'ENETUNREACH';
    throw error;
  } as typeof net.Socket.prototype.connect;

  net.Socket.prototype.connect = guardedConnect;
  globalState[guardKey] = true;
}

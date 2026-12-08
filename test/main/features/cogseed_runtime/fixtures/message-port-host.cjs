const assert = require('node:assert/strict');
const { on } = require('node:events');
const { join } = require('node:path');
const { app, MessageChannelMain, utilityProcess } = require('electron');

const root = process.argv[2];
const version = Number(process.argv[3]);
const deadline = AbortSignal.timeout(5500);

app.whenReady().then(async () => {
  const worker = utilityProcess.fork(join(root, 'bin', 'cogseed-runtime-worker.cjs'), [], {
    env: { ...process.env, COGSEED_PC_DIR: root, COGSEED_COGSEED_RUNTIME_TEST_ECHO: '1' },
    stdio: 'pipe',
    serviceName: 'Runtime transport fixture',
  });
  worker.stderr?.on('data', chunk => process.stderr.write(chunk));
  const { port1: host, port2: child } = new MessageChannelMain();
  const replies = on(host, 'message', { signal: deadline, close: ['close'] });
  host.start();
  worker.postMessage({ type: 'connect-runtime' }, [child]);

  async function receive() {
    const frame = await replies.next();
    assert.equal(frame.done, false, 'Runtime port closed before delivering a result');
    return frame.value[0].data;
  }

  try {
    host.postMessage({ type: 'hello', protocol_version: version });
    assert.equal((await receive()).protocol_version, version);
    host.postMessage({
      type: 'run', protocol_version: version, user_id: 'fixture-user',
      request_id: 'req-utility-port', runtime_session_id: 'mruntime-utility-port',
      task: 'utility transport fixture', context: [], attachments: [],
    });
    assert.equal((await receive()).status, 'started');
    const completed = await receive();
    assert.equal(completed.request_id, 'req-utility-port');
    assert.equal(completed.runtime_session_id, 'mruntime-utility-port');
    assert.equal(completed.status, 'completed');
    assert.equal(completed.text, 'utility transport fixture');
    host.postMessage({ type: 'shutdown' });
    assert.equal((await replies.next()).done, true);
  } finally {
    host.close();
    worker.kill();
  }
}).then(() => app.exit(0), error => {
  process.stderr.write(String(error.stack || error) + '\n');
  app.exit(1);
});

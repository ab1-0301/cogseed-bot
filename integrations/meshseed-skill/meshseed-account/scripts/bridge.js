/** Bundled OpenCLI daemon, invoked only via CogSeed's standard skill runner.
 * It retains upstream localhost/origin/header checks. No OS startup entry. */
module.exports = async function bridge({ args = [] }) {
  if (args.length) throw new Error('Bridge does not accept arguments.');
  process.env.WS_NO_BUFFER_UTIL = '1';
  process.env.WS_NO_UTF_8_VALIDATE = '1';
  require('./lib/opencli-daemon.js');
  // The runner exits when a JS entry resolves. The daemon owns its lifecycle
  // and its upstream shutdown handlers, so keep this entry pending.
  await new Promise(() => {});
};

// Claude Code's SDK handshake as `claude -p --input-format stream-json` answers it: the model
// list, then set_model / get_settings. Any other input is a model call, which a list never makes.
import readline from 'node:readline';
const set = JSON.parse(process.argv[process.argv.indexOf('--settings') + 1]);
const all = ['low', 'medium', 'high', 'xhigh', 'max'];
const models = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', supportsEffort: true, supportedEffortLevels: all },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', description: 'For complex work', supportsEffort: true, supportedEffortLevels: all },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5', supportsEffort: true, supportedEffortLevels: all },
  { value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5', overflow: true },
];
let model = null;
const reply = (id, response) => console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: id, response } }));
console.log(JSON.stringify({ type: 'system', subtype: 'other' }));
readline.createInterface({ input: process.stdin }).on('line', l => {
  const j = JSON.parse(l);
  if (j.type !== 'control_request') process.exit(3);
  const r = j.request;
  if (r.subtype === 'initialize') reply(j.request_id, { models });
  else if (r.subtype === 'set_model') { model = models.find(m => m.value === r.model).resolvedModel; reply(j.request_id, {}); }
  else reply(j.request_id, { applied: { model, effort: set.modelSettings?.[model]?.effortLevel || set.effortLevel || 'medium' } });
});

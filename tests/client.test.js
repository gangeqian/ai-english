import {test} from "node:test";
import assert from "node:assert/strict";
import {RealtimeClient} from "../static/realtime-client.js";
import {cost, tokens, distribution} from "../static/metrics.js";

test("usage totals preserve missing fields and cost requires configured rates", () => {
  const value = {input_tokens_details: {audio_tokens: 100, text_tokens: 10},
    output_tokens_details: {audio_tokens: 200, text_tokens: 20}, total_tokens: 330};
  const result = tokens([value, value]);
  assert.equal(result.total, 660);
  assert.equal(result.cached, null);
  assert.equal(tokens([value, null]).total, null);
  assert.equal(cost(result, {inputAudio: 6, outputAudio: 12, inputText: 1, outputText: 2}), 0.0061);
  assert.equal(cost(result, {inputAudio: 6}), null);
  assert.deepEqual(distribution([30, 10, 20]), {n: 3, mean: 20, p50: 20, p95: 30, max: 30});
});

test("close aborts negotiation and releases tracks, channel and player once", () => {
  const actions = [];
  const audio = {pause: () => actions.push("pause"), srcObject: {}};
  const client = new RealtimeClient(audio, {});
  client.local = {getTracks: () => [{stop: () => actions.push("mic")}]};
  client.remote = {getTracks: () => [{stop: () => actions.push("audio")}]};
  client.pc = {close: () => actions.push("peer")};
  client.channels.add({close: () => actions.push("channel")});
  client.close();
  client.close();
  assert.equal(client.abort.signal.aborted, true);
  assert.equal(audio.srcObject, null);
  assert.deepEqual(actions, ["mic", "audio", "channel", "peer", "pause"]);
});

test("session.updated attaches the microphone without requesting an empty response", async () => {
  const actions = [];
  const client = new RealtimeClient({}, {mark() {}, event() {}, ready: () => actions.push("ready")});
  const channel = {readyState: "open", send: data => actions.push(JSON.parse(data).type)};
  client.pc = {connectionState: "connected"};
  client.local = {getAudioTracks: () => ["mic"]};
  client.sender = {replaceTrack: async track => actions.push(track)};
  client.bind(channel, {});
  await channel.onmessage({data: JSON.stringify({type: "session.created"})});
  assert.deepEqual(actions, ["session.update"]);
  await channel.onmessage({data: JSON.stringify({type: "session.updated"})});
  await channel.onmessage({data: JSON.stringify({type: "session.updated"})});
  assert.deepEqual(actions, ["session.update", "mic", "ready"]);
});
